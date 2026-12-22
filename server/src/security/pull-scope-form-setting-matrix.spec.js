/**
 * The full matrix: every posture (upload-only, own-records, location, as `resolvePullScope` emits them)
 * crossed with every form-setting shape from the SEF roster group's forms.json. Every cell is asserted.
 * The `pullOwnRecordsOnly` branch never reads `syncCreatedByMe`; only the location branch reads `couchdbSyncSettings`.
 */
const { docInPullScope } = require('./pull-scope.js')

const ME = 'user-profile-teacher-a'
const OTHER = 'user-profile-teacher-b'
const MY_SCHOOL = 'NUNGWI'
const OTHER_SCHOOL = 'PAJE'

// ---------------------------------------------------------------------------------------------
// Forms, verbatim from data/groups/group-a3a2a054-.../client/forms.json
// ---------------------------------------------------------------------------------------------
const STUDENT_LOG = { id: 'student-log', couchdbSyncSettings: { enabled: true, filterByLocation: true, push: true, pull: true } }
const USAGE_LOG = { id: 'usage-log', couchdbSyncSettings: { enabled: true, filterByLocation: true, push: true, pull: false } }
const USER_PROFILE = { id: 'user-profile' }
const ABOUT = { id: 'about' }
const UPLOAD_ONLY_UNLOCATED = { id: 'form-aa156dac-70eb-44cc-94da-b61b80098c4b', couchdbSyncSettings: { enabled: true, push: true, pull: false, filterByLocation: false } }
const DISABLED_AND_UNPULLED = { id: 'form-1c04b279-fbe3-4645-8023-ba0d658845cf', couchdbSyncSettings: { enabled: false, push: true, pull: false, filterByLocation: false } }

const FORMS = [ STUDENT_LOG, USAGE_LOG, USER_PROFILE, ABOUT, UPLOAD_ONLY_UNLOCATED, DISABLED_AND_UNPULLED ]

// ---------------------------------------------------------------------------------------------
// Postures
// ---------------------------------------------------------------------------------------------
const uploadOnly = {
  createdByUserId: ME,
  pullOwnRecordsOnly: true,
  syncCreatedByMe: false,
  deviceSyncLocations: [],
  collectedAtLocations: [],
  formInfos: FORMS
}

const ownRecords = { ...uploadOnly, syncCreatedByMe: true }

const locationScoped = {
  createdByUserId: ME,
  pullOwnRecordsOnly: false,
  syncCreatedByMe: true,
  deviceSyncLocations: [ { value: [ { level: 'School', value: MY_SCHOOL } ] } ],
  collectedAtLocations: [],
  formInfos: FORMS
}

const POSTURES = [
  [ 'upload-only', uploadOnly ],
  [ 'own-records', ownRecords ],
  [ 'location-scoped', locationScoped ]
]

// ---------------------------------------------------------------------------------------------
// Documents. One per way a record can relate to this teacher.
// ---------------------------------------------------------------------------------------------
const doc = (formId, kind) => {
  const base = { _id: formId + '-' + kind, collection: 'TangyFormResponse', form: { id: formId } }
  if (kind === 'mine') { return { ...base, createdBy: ME, accessUserIds: [ ME ], location: { School: MY_SCHOOL } } }
  // Isolates the OWN-RECORDS axis: written by me, assigned to nobody, so no other clause can carry it.
  // Without this relationship the assignment axis masks the own-records toggle completely.
  if (kind === 'mineUnassigned') { return { ...base, createdBy: ME, accessUserIds: [], location: { School: MY_SCHOOL } } }
  if (kind === 'assigned') { return { ...base, createdBy: OTHER, accessUserIds: [ ME ], location: { School: MY_SCHOOL } } }
  if (kind === 'colleague') { return { ...base, createdBy: OTHER, accessUserIds: [ OTHER ], location: { School: MY_SCHOOL } } }
  if (kind === 'stranger') { return { ...base, createdBy: OTHER, accessUserIds: [ OTHER ], location: { School: OTHER_SCHOOL } } }
  throw new Error('unknown doc kind ' + kind)
}

/**
 * Expected delivery, derived from the selector: `pull: false` is refused everywhere (the veto runs first);
 * `pull: true` delivers own and assigned always, a colleague's only in the location posture; no settings means form-agnostic axes only.
 */
const NOTHING = { mine: false, mineUnassigned: false, assigned: false, colleague: false, stranger: false }

const EXPECT = {
  'upload-only': {
    // - Upload-only: no own records come down. `mine` still arrives via the assignment axis; `mineUnassigned` must be refused.
    'student-log': { mine: true, mineUnassigned: false, assigned: true, colleague: false, stranger: false },
    'usage-log': NOTHING,
    'user-profile': { mine: true, mineUnassigned: false, assigned: true, colleague: false, stranger: false },
    'about': { mine: true, mineUnassigned: false, assigned: true, colleague: false, stranger: false },
    'upload-only-unlocated': NOTHING,
    'disabled-and-unpulled': NOTHING
  },
  'own-records': {
    'student-log': { mine: true, mineUnassigned: true, assigned: true, colleague: false, stranger: false },
    'usage-log': NOTHING,
    'user-profile': { mine: true, mineUnassigned: true, assigned: true, colleague: false, stranger: false },
    'about': { mine: true, mineUnassigned: true, assigned: true, colleague: false, stranger: false },
    'upload-only-unlocated': NOTHING,
    'disabled-and-unpulled': NOTHING
  },
  'location-scoped': {
    // The per-form clause is `{form.id, location.School}`, so a colleague's record at MY school is
    // delivered -- that is the location posture working as designed, not a leak.
    'student-log': { mine: true, mineUnassigned: true, assigned: true, colleague: true, stranger: false },
    'usage-log': NOTHING,
    // No couchdbSyncSettings means no per-form clause even here; the setting decides, not the form id.
    'user-profile': { mine: true, mineUnassigned: true, assigned: true, colleague: false, stranger: false },
    'about': { mine: true, mineUnassigned: true, assigned: true, colleague: false, stranger: false },
    'upload-only-unlocated': NOTHING,
    'disabled-and-unpulled': NOTHING
  }
}

const FORM_CASES = [
  [ 'student-log', STUDENT_LOG.id ],
  [ 'usage-log', USAGE_LOG.id ],
  [ 'user-profile', USER_PROFILE.id ],
  [ 'about', ABOUT.id ],
  [ 'upload-only-unlocated', UPLOAD_ONLY_UNLOCATED.id ],
  [ 'disabled-and-unpulled', DISABLED_AND_UNPULLED.id ]
]

const RELATIONSHIPS = [ 'mine', 'mineUnassigned', 'assigned', 'colleague', 'stranger' ]

describe.each(POSTURES)('posture: %s', (postureName, syncDetails) => {
  describe.each(FORM_CASES)('form: %s', (formLabel, formId) => {
    it.each(RELATIONSHIPS)('%s', (kind) => {
      const expected = EXPECT[postureName][formLabel][kind]
      expect(docInPullScope(doc(formId, kind), syncDetails)).toBe(expected)
    })
  })
})

// ---------------------------------------------------------------------------------------------
// The edge cases the matrix above cannot express, because they are about a SPECIFIC document.
// ---------------------------------------------------------------------------------------------
describe('the user-profile document itself', () => {
  // A roster-imported profile has the import account as `createdBy`; only the `{_id: createdByUserId}` clause delivers it.
  const myImportedProfile = { _id: ME, collection: 'TangyFormResponse', form: { id: 'user-profile' }, createdBy: 'roster-import-service-account', accessUserIds: [] }
  const theirImportedProfile = { _id: OTHER, collection: 'TangyFormResponse', form: { id: 'user-profile' }, createdBy: 'roster-import-service-account', accessUserIds: [], location: { School: MY_SCHOOL } }

  it('reaches its own user on upload-only, so trust and scope changes still land', () => {
    expect(docInPullScope(myImportedProfile, uploadOnly)).toBe(true)
  })

  it('reaches its own user on own-records too', () => {
    expect(docInPullScope(myImportedProfile, ownRecords)).toBe(true)
  })

  it('reaches its own user on the location posture as well', () => {
    // - The `{_id}` clause exists on both branches, ungated by `syncCreatedByMe`, so server-side edits
    // to her profile reach her in every posture. The refusal below keeps it to one document.
    expect(docInPullScope(myImportedProfile, locationScoped)).toBe(true)
  })

  it('never delivers another teachers profile, in any posture', () => {
    expect(docInPullScope(theirImportedProfile, uploadOnly)).toBe(false)
    expect(docInPullScope(theirImportedProfile, ownRecords)).toBe(false)
    expect(docInPullScope(theirImportedProfile, locationScoped)).toBe(false)
  })
})

describe('upload-only and own-records must NOT be the same selector', () => {
  // Both branches must gate the `{createdBy}` clause on `syncCreatedByMe`.
  it('differs precisely on the own-records axis', () => {
    const d = doc(STUDENT_LOG.id, 'mineUnassigned')
    expect(docInPullScope(d, ownRecords)).toBe(true)
    expect(docInPullScope(d, uploadOnly)).toBe(false)
  })

  it('agrees everywhere the own-records axis is not the only thing delivering', () => {
    for (const [ , formId ] of FORM_CASES) {
      for (const kind of [ 'mine', 'assigned', 'colleague', 'stranger' ]) {
        const d = doc(formId, kind)
        expect(docInPullScope(d, uploadOnly)).toBe(docInPullScope(d, ownRecords))
      }
    }
  })

  it('suppresses own records ONLY on an explicit false, never on an absent toggle', () => {
    // SP2's sync session and any other caller that omits the field must keep the prior behaviour.
    // Same discipline as the pull:false veto: absence is not a refusal.
    const absent = { ...uploadOnly }
    delete absent.syncCreatedByMe
    expect(docInPullScope(doc(STUDENT_LOG.id, 'mineUnassigned'), absent)).toBe(true)
  })
})

describe('a form absent from forms.json altogether', () => {
  // Not the same as pull:false. An unknown form has no settings to read, so the veto must not fire and
  // the form-agnostic axes decide -- otherwise a form added to a group before its forms.json is
  // republished would stop syncing silently.
  const unknown = { _id: 'x1', collection: 'TangyFormResponse', form: { id: 'form-never-registered' }, createdBy: ME, accessUserIds: [ ME ] }

  it('is delivered to its own author', () => {
    expect(docInPullScope(unknown, uploadOnly)).toBe(true)
    expect(docInPullScope(unknown, locationScoped)).toBe(true)
  })

  it('is not delivered to anyone else', () => {
    const theirs = { ...unknown, _id: 'x2', createdBy: OTHER, accessUserIds: [ OTHER ], location: { School: MY_SCHOOL } }
    expect(docInPullScope(theirs, uploadOnly)).toBe(false)
    expect(docInPullScope(theirs, locationScoped)).toBe(false)
  })
})
