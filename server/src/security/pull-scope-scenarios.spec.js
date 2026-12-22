/**
 * Delivery scenarios for server-side pull scoping, with the doc shapes each path really writes.
 * Axes: createdBy, own profile `_id`, accessUserIds (assignment), location (routing), collectedAt
 * (provenance). Clauses live in `shared/sync/pull-selector.js`.
 */
const { docInPullScope } = require('./pull-scope.js')

const ME = 'user-profile-teacher-a'
const CO_TEACHER = 'user-profile-teacher-b'
const STRANGER = 'user-profile-teacher-elsewhere'

const READING = { id: 'reading', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } }
const PROFILE_FORM = { id: 'user-profile', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } }
const NOT_PULLED = { id: 'admin-only', couchdbSyncSettings: { enabled: true, pull: false, filterByLocation: true } }

/** An "upload-only · +own records" user: trust-confirmed, empty pull scope. The common improved case. */
const ownOnly = () => ({
  createdByUserId: ME,
  pullOwnRecordsOnly: true,
  deviceSyncLocations: [],
  collectedAtLocations: [],
  syncCreatedByMe: true,
  formInfos: [READING, PROFILE_FORM, NOT_PULLED]
})

/** A teacher assigned to one school, pull-capable. */
const scopedToSchoolA = (overrides = {}) => ({
  createdByUserId: ME,
  pullOwnRecordsOnly: false,
  deviceSyncLocations: [{ value: [{ level: 'District', value: 'district-1' }, { level: 'School', value: 'school-a' }] }],
  collectedAtLocations: [],
  syncCreatedByMe: true,
  disableDeviceUserFilteringByAssignment: false,
  formInfos: [READING, PROFILE_FORM, NOT_PULLED],
  ...overrides
})

// Document shapes as the platform writes them.
const response = (over = {}) => ({ _id: 'response-1', collection: 'TangyFormResponse', form: { id: 'reading' }, ...over })
const student = (over = {}) => ({ _id: 'student-1', collection: 'TangyFormResponse', form: { id: 'student-registration' }, ...over })
const profileDoc = (id) => ({ _id: id, collection: 'TangyFormResponse', form: { id: 'user-profile' } })

/**
 * A profile as the ROSTER IMPORTER writes it - the shape measured in the rig group on 2026-09-22.
 * `createdBy` is the service account, NOT the teacher, and there is no `accessUserIds` field at all.
 * Those two facts are what make this document unreachable by every clause except `{_id: me}`.
 */
const rosterImportedProfile = (id) => ({
  _id: id,
  collection: 'TangyFormResponse',
  form: { id: 'user-profile' },
  createdBy: 'roster-import-service-account',
  rosterTeacher: true,
  importRunId: '0bf06c26b36868cc',
  location: { District: 'district-1', School: 'school-a' }
})

describe('a user always receives her OWN profile, on either branch', () => {

  /**
   * The fixture matters: `user-profile` must have no `couchdbSyncSettings`. With pull enabled the
   * default branch already delivers the profile and would make this test pass without the fix.
   */
  const noProfileForm = [READING, NOT_PULLED]
  const scopedNoProfileForm = (overrides = {}) => scopedToSchoolA({ formInfos: noProfileForm, ...overrides })
  const ownOnlyNoProfileForm = (overrides = {}) => ({ ...ownOnly(), formInfos: noProfileForm, ...overrides })

  /**
   * The default branch needs an `{_id: me}` clause, or a roster-imported teacher never receives
   * server-side edits to her own profile (no other clause matches it).
   */
  it('delivers a roster-imported profile to its owner on the DEFAULT branch', () => {
    expect(docInPullScope(rosterImportedProfile(ME), scopedNoProfileForm())).toBe(true)
  })

  /**
   * It must survive `syncCreatedByMe: false`: `{_id: me}` is deliberately not gated by that toggle
   * (stamping `createdBy` instead would put it back under it).
   */
  it('delivers it even when the own-records toggle is off', () => {
    expect(docInPullScope(rosterImportedProfile(ME), scopedNoProfileForm({ syncCreatedByMe: false }))).toBe(true)
  })

  it('delivers it on the own-records branch too, where the clause already existed', () => {
    expect(docInPullScope(rosterImportedProfile(ME), ownOnlyNoProfileForm())).toBe(true)
    expect(docInPullScope(rosterImportedProfile(ME), ownOnlyNoProfileForm({ syncCreatedByMe: false }))).toBe(true)
  })

  // --- THE REFUSALS. One document, not a profile firehose. ---

  /**
   * THE WHOLE POINT IS THAT IT IS ONE DOCUMENT. `{_id: me}` matches exactly the document whose id is
   * this user's id, so it can never hand over a colleague. Green before and after the clause was
   * added - it guards the fix rather than proving the defect.
   */
  it('does NOT deliver a colleague profile at the same school', () => {
    expect(docInPullScope(rosterImportedProfile(CO_TEACHER), scopedNoProfileForm())).toBe(false)
  })

  it('does NOT deliver a colleague profile on the own-records branch either', () => {
    expect(docInPullScope(rosterImportedProfile(CO_TEACHER), ownOnlyNoProfileForm())).toBe(false)
  })

  it('does NOT admit some other document just because it is a user-profile', () => {
    expect(docInPullScope(profileDoc(CO_TEACHER), scopedNoProfileForm())).toBe(false)
  })

  /**
   * Separate concern: a group that pull-enables `user-profile` with `filterByLocation` delivers every
   * colleague's profile at the school; that comes from the per-form clause, not `{_id: me}`.
   */
  it('still spreads colleague profiles where the GROUP pull-enables user-profile by location', () => {
    expect(docInPullScope(rosterImportedProfile(CO_TEACHER), scopedToSchoolA())).toBe(true)
  })
})

describe('a teacher with no pull scope — "upload-only, plus my own records"', () => {
  it('gets the records she collected herself, wherever she collected them', () => {
    expect(docInPullScope(response({ createdBy: ME, location: { School: 'school-z' } }), ownOnly())).toBe(true)
  })

  it('gets her own profile doc, so a trust or scope change still reaches the tablet', () => {
    expect(docInPullScope(profileDoc(ME), ownOnly())).toBe(true)
  })

  it('does NOT get a co-teacher\'s records at the same school', () => {
    expect(docInPullScope(response({ createdBy: CO_TEACHER, location: { School: 'school-a' } }), ownOnly())).toBe(false)
  })

  it('does NOT get another teacher\'s profile', () => {
    expect(docInPullScope(profileDoc(CO_TEACHER), ownOnly())).toBe(false)
  })

  it('STILL gets the students assigned to her — the assignment axis is independent of scope', () => {
    // This is the case that breaks a teacher's day if it regresses: roster students are written by an
    // import service account, so `createdBy` delivers them to nobody.
    expect(docInPullScope(student({ createdBy: 'import-service', accessUserIds: [ME, CO_TEACHER] }), ownOnly())).toBe(true)
  })

  it('does not get a student assigned only to somebody else', () => {
    expect(docInPullScope(student({ createdBy: 'import-service', accessUserIds: [CO_TEACHER] }), ownOnly())).toBe(false)
  })
})

describe('a teacher assigned to a school', () => {
  it('gets a pull-enabled form\'s records at her school, even ones a colleague collected', () => {
    // Shared-class work depends on this: co-teacher edits must propagate.
    expect(docInPullScope(response({ createdBy: CO_TEACHER, location: { School: 'school-a' } }), scopedToSchoolA())).toBe(true)
  })

  it('does NOT get the same form\'s records at another school', () => {
    expect(docInPullScope(response({ createdBy: CO_TEACHER, location: { School: 'school-b' } }), scopedToSchoolA())).toBe(false)
  })

  it('scopes on the LEAF of the assignment, not an ancestor', () => {
    // The selector keys on the deepest node (School), so a sibling school inside the same district
    // is out even though the district matches.
    const doc = response({ createdBy: CO_TEACHER, location: { District: 'district-1', School: 'school-b' } })
    expect(docInPullScope(doc, scopedToSchoolA())).toBe(false)
  })

  it('does NOT get a form that is not pull-enabled, even inside her school', () => {
    const doc = { _id: 'x', form: { id: 'admin-only' }, location: { School: 'school-a' } }
    expect(docInPullScope(doc, scopedToSchoolA())).toBe(false)
  })

  it('does NOT get a form absent from forms.json at all', () => {
    // A form the group does not publish has no clause, so nothing delivers it. This is also why
    // `formInfos` is read from the group\'s own forms.json and never from the request.
    const doc = { _id: 'x', form: { id: 'never-heard-of-it' }, location: { School: 'school-a' } }
    expect(docInPullScope(doc, scopedToSchoolA())).toBe(false)
  })

  it('still gets her own records outside her school when syncCreatedByMe is on', () => {
    expect(docInPullScope(response({ createdBy: ME, location: { School: 'school-z' } }), scopedToSchoolA())).toBe(true)
  })

  it('does NOT get her own out-of-scope records when an admin turned syncCreatedByMe off', () => {
    const details = scopedToSchoolA({ syncCreatedByMe: false })
    expect(docInPullScope(response({ createdBy: ME, location: { School: 'school-z' } }), details)).toBe(false)
    // In scope by location, so it still arrives — the toggle removes the own-records axis, not the user.
    expect(docInPullScope(response({ createdBy: ME, location: { School: 'school-a' } }), details)).toBe(true)
  })

  it('gets user profiles at her school, and not profiles elsewhere', () => {
    const mine = { _id: CO_TEACHER, form: { id: 'user-profile' }, location: { School: 'school-a' } }
    const theirs = { _id: STRANGER, form: { id: 'user-profile' }, location: { School: 'school-b' } }
    expect(docInPullScope(mine, scopedToSchoolA())).toBe(true)
    expect(docInPullScope(theirs, scopedToSchoolA())).toBe(false)
  })

  it('gets EVERY profile when the admin disabled profile filtering by assignment', () => {
    // A deliberate group-wide setting (shared tablets need every user's profile to sign in).
    const details = scopedToSchoolA({ disableDeviceUserFilteringByAssignment: true })
    const anywhere = { _id: STRANGER, form: { id: 'user-profile' }, location: { School: 'school-b' } }
    expect(docInPullScope(anywhere, details)).toBe(true)
    // It widens profiles only — a RESPONSE elsewhere is still out.
    expect(docInPullScope(response({ createdBy: STRANGER, location: { School: 'school-b' } }), details)).toBe(false)
  })
})

describe('the substitute-coach axis (collectedAt) — provenance, not routing', () => {
  const substitute = () => scopedToSchoolA({
    deviceSyncLocations: [{ value: [{ level: 'School', value: 'school-a' }] }],
    collectedAtLocations: [{ value: [{ level: 'School', value: 'school-a' }] }]
  })

  it('delivers a record COLLECTED at the flagged location even though it is routed elsewhere', () => {
    // `location` is the user\'s posting and gets overwritten; `collectedAt` is where the form was
    // actually taken and is set once. A coach covering school-a must see what was collected there.
    const doc = response({ createdBy: CO_TEACHER, location: { School: 'school-b' }, collectedAt: { School: 'school-a' } })
    expect(docInPullScope(doc, substitute())).toBe(true)
  })

  it('does not deliver a record collected somewhere else', () => {
    const doc = response({ createdBy: CO_TEACHER, location: { School: 'school-b' }, collectedAt: { School: 'school-c' } })
    expect(docInPullScope(doc, substitute())).toBe(false)
  })

  it('works for an own-records-only user too — the axis does not need a pull scope', () => {
    const details = { ...ownOnly(), collectedAtLocations: [{ value: [{ level: 'School', value: 'school-a' }] }] }
    const doc = response({ createdBy: CO_TEACHER, collectedAt: { School: 'school-a' } })
    expect(docInPullScope(doc, details)).toBe(true)
  })
})

describe('issue documents (the conflict/attention queue)', () => {
  it('delivers an issue broadcast to all devices at her location', () => {
    const doc = { _id: 'issue-1', type: 'issue', location: { School: 'school-a' }, sendToAllDevices: true }
    expect(docInPullScope(doc, scopedToSchoolA())).toBe(true)
  })

  it('does not deliver an issue at another location', () => {
    const doc = { _id: 'issue-2', type: 'issue', location: { School: 'school-b' }, sendToAllDevices: true }
    expect(docInPullScope(doc, scopedToSchoolA())).toBe(false)
  })

  it('delivers an issue addressed to THIS device', () => {
    const details = { ...scopedToSchoolA(), deviceId: 'device-1' }
    const mine = { _id: 'issue-3', type: 'issue', location: { School: 'school-a' }, sendToDeviceById: 'device-1' }
    const theirs = { _id: 'issue-4', type: 'issue', location: { School: 'school-a' }, sendToDeviceById: 'device-2' }
    expect(docInPullScope(mine, details)).toBe(true)
    expect(docInPullScope(theirs, details)).toBe(false)
  })
})

describe('things that must never be delivered on this route, whatever the axes say', () => {
  const wideOpen = () => scopedToSchoolA({ disableDeviceUserFilteringByAssignment: true })

  it('refuses design documents — map functions and the write validator, not user data', () => {
    expect(docInPullScope({ _id: '_design/roster-guard', createdBy: ME }, wideOpen())).toBe(false)
    expect(docInPullScope({ _id: '_design/tangy-class', location: { School: 'school-a' } }, wideOpen())).toBe(false)
  })

  it('refuses anything with no usable _id', () => {
    expect(docInPullScope(null, wideOpen())).toBe(false)
    expect(docInPullScope({}, wideOpen())).toBe(false)
    expect(docInPullScope({ _id: 42, createdBy: ME }, wideOpen())).toBe(false)
  })

  it('refuses an unstamped, unassigned, unlocated record', () => {
    // Matches no clause on any axis. The safe direction: nothing delivers it, rather than
    // everything delivering it.
    expect(docInPullScope({ _id: 'orphan', collection: 'TangyFormResponse' }, wideOpen())).toBe(false)
  })
})

describe('failing closed', () => {
  it('delivers nothing at all when the scope could not be resolved', () => {
    // `resolveSyncDetails` returns this shape on any read error. A device that gets an empty answer
    // retries; a device that gets everything is a breach.
    const failed = {
      createdByUserId: null,
      pullOwnRecordsOnly: true,
      deviceSyncLocations: [],
      collectedAtLocations: [],
      syncCreatedByMe: false,
      formInfos: []
    }
    expect(docInPullScope(response({ createdBy: ME }), failed)).toBe(false)
    expect(docInPullScope(student({ accessUserIds: [ME] }), failed)).toBe(false)
    expect(docInPullScope(profileDoc(ME), failed)).toBe(false)
  })
})
