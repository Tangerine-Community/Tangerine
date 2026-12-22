/**
 * `pull: false` must make a form upload-only; the veto lives on the delivery gate `docInPullScope`
 * (the form-agnostic axes would deliver it). Admit cases matter most: profiles, digests.
 */
const { docInPullScope } = require('./pull-scope.js')

const TEACHER = 'user-profile-teacher-1'
const OTHER = 'user-profile-teacher-2'

const USAGE_LOG_FORM = { id: 'usage-log', couchdbSyncSettings: { enabled: true, push: true, pull: false, filterByLocation: true } }
const STUDENT_LOG_FORM = { id: 'student-log', couchdbSyncSettings: { enabled: true, push: true, pull: true, filterByLocation: true } }
const PROFILE_FORM = { id: 'user-profile', couchdbSyncSettings: null }
const DIGEST_PULLABLE = { id: 'integration-digest', couchdbSyncSettings: { enabled: true, push: false, pull: true, filterByLocation: true } }
const DIGEST_UPLOAD_ONLY = { id: 'integration-digest', couchdbSyncSettings: { enabled: true, push: true, pull: false, filterByLocation: true } }
// A form switched OFF entirely. `pull` is still true -- that is the whole point: the group turned the
// form off and never revisited a setting that only matters while it is on.
const DISABLED_FORM = { id: 'archived-survey', couchdbSyncSettings: { enabled: false, push: true, pull: true, filterByLocation: true } }
// Off, and silent about pull. The realistic shape of a retired form.
const DISABLED_NO_PULL_KEY = { id: 'retired-survey', couchdbSyncSettings: { enabled: false, push: true, filterByLocation: true } }
// `user-profile` with the form veto pointed AT IT. 2 of the 15 groups measured on the rig give
// `user-profile` explicit settings at all, so this is one admin toggle away in a live group.
const PROFILE_DISABLED = { id: 'user-profile', couchdbSyncSettings: { enabled: false, push: true, pull: true, filterByLocation: true } }
const PROFILE_NOT_PULLED = { id: 'user-profile', couchdbSyncSettings: { enabled: true, push: true, pull: false, filterByLocation: true } }

const FORMS = [USAGE_LOG_FORM, STUDENT_LOG_FORM, PROFILE_FORM]

/** SEF's real posture: direction 'up' only, so resolvePullScope yields an empty pull scope. */
const uploadOnlyTeacher = (formInfos = FORMS) => ({
  createdByUserId: TEACHER,
  pullOwnRecordsOnly: true,
  deviceSyncLocations: [],
  collectedAtLocations: [],
  syncCreatedByMe: true,
  formInfos
})

/** A teacher who DOES have a pull-capable scope entry, so the default branch runs. */
const scopedTeacher = (formInfos = FORMS) => ({
  createdByUserId: TEACHER,
  pullOwnRecordsOnly: false,
  deviceSyncLocations: [ { value: [ { level: 'School', value: 'NUNGWI' } ] } ],
  collectedAtLocations: [],
  syncCreatedByMe: true,
  formInfos
})

const usageRow = (over = {}) => ({
  _id: 'usage-log_session_abc_1758000000000_9f1c',
  collection: 'TangyFormResponse',
  type: 'usage-log',
  form: { id: 'usage-log', title: 'Usage Log' },
  createdBy: TEACHER,
  accessUserIds: [ TEACHER ],
  ...over
})

describe('a form marked pull:false is not delivered, whichever clause matched', () => {

  it('refuses a usage-log row the OWN-RECORDS axis would otherwise deliver', () => {
    // The upload-only branch never reads couchdbSyncSettings, so `{createdBy: TEACHER}` alone
    // delivered every telemetry row this teacher ever wrote.
    expect(docInPullScope(usageRow(), uploadOnlyTeacher())).toBe(false)
  })

  it('refuses a usage-log row the ASSIGNMENT axis would otherwise deliver', () => {
    // Second door, same room: written by someone else, but this teacher is on accessUserIds.
    const row = usageRow({ createdBy: OTHER, accessUserIds: [ OTHER, TEACHER ] })
    expect(docInPullScope(row, uploadOnlyTeacher())).toBe(false)
  })

  it('refuses it on the DEFAULT branch too, where the per-form clause was already absent', () => {
    // `pull: false` correctly kept usage-log out of the per-form clauses here -- and the
    // syncCreatedByMe clause at the end of the same selector handed it over anyway.
    expect(docInPullScope(usageRow(), scopedTeacher())).toBe(false)
  })

  it('reads the SETTING, not the form id: the same form is delivered where a group marks it pull:true', () => {
    // `integration-digest` is pull:true in a coach group and pull:false in the roster group. A veto
    // keyed on the name rather than the setting would break the integration pilot.
    const digest = { _id: 'digest-1', form: { id: 'integration-digest' }, createdBy: TEACHER }
    expect(docInPullScope(digest, uploadOnlyTeacher([DIGEST_PULLABLE]))).toBe(true)
    expect(docInPullScope(digest, uploadOnlyTeacher([DIGEST_UPLOAD_ONLY]))).toBe(false)
  })

  // --- ADMIT CASES. A control that refuses everything passes every refusal test above. ---

  it('still delivers a pull-enabled form to the same user', () => {
    const log = { _id: 'student-log_s1_c1_i1', form: { id: 'student-log' }, createdBy: TEACHER }
    expect(docInPullScope(log, uploadOnlyTeacher())).toBe(true)
  })

  it('still delivers a form that declares NO couchdbSyncSettings', () => {
    // `user-profile` and `about` carry null. Only an EXPLICIT pull:false refuses -- absent settings
    // must not be read as a refusal, or the device stops receiving trust and scope changes.
    const profile = { _id: TEACHER, form: { id: 'user-profile' }, createdBy: TEACHER }
    expect(docInPullScope(profile, uploadOnlyTeacher())).toBe(true)
  })

  it('still delivers a document that has no form at all', () => {
    // Issues and other non-response documents are matched by type, not by form.id.
    const doc = { _id: 'whatever', createdBy: TEACHER }
    expect(docInPullScope(doc, uploadOnlyTeacher())).toBe(true)
  })

  it('still refuses a document that was out of scope to begin with', () => {
    // The veto must not become the ONLY thing refusing: an ordinary out-of-scope row stays out.
    const other = { _id: 'student-log_s9', form: { id: 'student-log' }, createdBy: OTHER, accessUserIds: [ OTHER ] }
    expect(docInPullScope(other, uploadOnlyTeacher())).toBe(false)
  })
})

/**
 * The same veto for `enabled: false`: `pull` is usually left true on a disabled form, so the
 * form-agnostic axes would still deliver it. The assignment axis is called out below (it reaches
 * users who never touched the form).
 */
describe('a form switched off with enabled:false is not delivered either', () => {

  it('refuses a disabled form the OWN-RECORDS axis would otherwise deliver', () => {
    const row = { _id: 'archived-survey_r1', form: { id: 'archived-survey' }, createdBy: TEACHER }
    expect(docInPullScope(row, uploadOnlyTeacher([DISABLED_FORM]))).toBe(false)
  })

  it('refuses a disabled form the ASSIGNMENT axis would otherwise deliver', () => {
    // The row this teacher never wrote, reaching her only because she is on accessUserIds.
    const row = {
      _id: 'archived-survey_r2',
      form: { id: 'archived-survey' },
      createdBy: OTHER,
      accessUserIds: [ OTHER, TEACHER ]
    }
    expect(docInPullScope(row, uploadOnlyTeacher([DISABLED_FORM]))).toBe(false)
    expect(docInPullScope(row, scopedTeacher([DISABLED_FORM]))).toBe(false)
  })

  it('refuses a disabled form the PROVENANCE axis would otherwise deliver', () => {
    const atMySchool = {
      createdByUserId: TEACHER,
      pullOwnRecordsOnly: true,
      deviceSyncLocations: [],
      collectedAtLocations: [ { value: [ { level: 'School', value: 'NUNGWI' } ] } ],
      syncCreatedByMe: false,
      formInfos: [DISABLED_FORM]
    }
    const row = {
      _id: 'archived-survey_r3',
      form: { id: 'archived-survey' },
      createdBy: OTHER,
      accessUserIds: [],
      collectedAt: { School: 'NUNGWI' }
    }
    expect(docInPullScope(row, atMySchool)).toBe(false)
  })

  it('refuses a disabled form that says nothing about pull at all', () => {
    // `{ enabled: false, push: true }` with no `pull` key. Reading only `pull === false` lets this
    // through, and this is the shape a retired form actually has.
    const row = { _id: 'retired-survey_r1', form: { id: 'retired-survey' }, createdBy: TEACHER }
    expect(docInPullScope(row, uploadOnlyTeacher([DISABLED_NO_PULL_KEY]))).toBe(false)
  })

  // --- ADMIT CASES for this axis too. ---

  it('still delivers a form that is enabled and pullable', () => {
    const log = { _id: 'student-log_s1_c1_i1', form: { id: 'student-log' }, createdBy: TEACHER }
    expect(docInPullScope(log, uploadOnlyTeacher())).toBe(true)
  })

  it('does not read an ABSENT enabled key as disabled', () => {
    // Only an explicit `false` refuses, the same rule `pull` follows. A form listing `pull: true`
    // and omitting `enabled` is delivered -- absence is not a decision.
    const enabledOmitted = { id: 'quiet-form', couchdbSyncSettings: { push: true, pull: true } }
    const row = { _id: 'quiet-form_r1', form: { id: 'quiet-form' }, createdBy: TEACHER }
    expect(docInPullScope(row, uploadOnlyTeacher([enabledOmitted]))).toBe(true)
  })

  it('still delivers a form carrying no couchdbSyncSettings at all', () => {
    const profile = { _id: TEACHER, form: { id: 'user-profile' }, createdBy: TEACHER }
    expect(docInPullScope(profile, uploadOnlyTeacher())).toBe(true)
  })
})

/**
 * The form veto must not swallow a user's own profile: it runs before the selector, so it would
 * outrank the ungated `{_id: createdByUserId}` clause and silently stop trust and scope updates.
 * The exemption is keyed on `_id`, exactly one document per caller; refusals below hold that line.
 */
describe('the form veto never refuses the caller her OWN profile', () => {

  const ownProfile = { _id: TEACHER, collection: 'TangyFormResponse', form: { id: 'user-profile' }, createdBy: 'roster-import-service-account' }

  it('delivers her own profile though user-profile is switched off, on the own-records branch', () => {
    expect(docInPullScope(ownProfile, uploadOnlyTeacher([PROFILE_DISABLED]))).toBe(true)
  })

  it('delivers her own profile though user-profile is switched off, on the DEFAULT branch', () => {
    expect(docInPullScope(ownProfile, scopedTeacher([PROFILE_DISABLED]))).toBe(true)
  })

  it('delivers her own profile though user-profile is marked pull:false', () => {
    // The older half of the veto, same rule. A group that marks profiles upload-only is saying
    // something about OTHER people's profiles; it cannot be saying the device may not know itself.
    expect(docInPullScope(ownProfile, uploadOnlyTeacher([PROFILE_NOT_PULLED]))).toBe(true)
    expect(docInPullScope(ownProfile, scopedTeacher([PROFILE_NOT_PULLED]))).toBe(true)
  })

  it('delivers her own profile even with the own-records toggle off', () => {
    // `{_id: me}` is ungated by `syncCreatedByMe` on both branches. An admin may legitimately stop a
    // user pulling everything she authored; her identity is not one of those things.
    const noOwnRecords = { ...scopedTeacher([PROFILE_DISABLED]), syncCreatedByMe: false }
    expect(docInPullScope(ownProfile, noOwnRecords)).toBe(true)
  })

  // --- THE REFUSALS. The exemption is one document, not a hole in the veto. ---

  it('still refuses a COLLEAGUE profile when user-profile is switched off', () => {
    const colleague = { _id: OTHER, collection: 'TangyFormResponse', form: { id: 'user-profile' }, createdBy: 'roster-import-service-account', accessUserIds: [ TEACHER ] }
    expect(docInPullScope(colleague, uploadOnlyTeacher([PROFILE_DISABLED]))).toBe(false)
    expect(docInPullScope(colleague, scopedTeacher([PROFILE_DISABLED]))).toBe(false)
  })

  it('still refuses a colleague profile the caller herself authored', () => {
    // `createdBy` is the broad clause and it stays vetoed. Only `_id` is exempt.
    const authored = { _id: OTHER, collection: 'TangyFormResponse', form: { id: 'user-profile' }, createdBy: TEACHER }
    expect(docInPullScope(authored, uploadOnlyTeacher([PROFILE_DISABLED]))).toBe(false)
  })

  it('still refuses a disabled NON-profile form to its own author', () => {
    // The veto must keep biting everywhere else, or the exemption has quietly removed it.
    const row = { _id: 'archived-survey_r9', form: { id: 'archived-survey' }, createdBy: TEACHER }
    expect(docInPullScope(row, uploadOnlyTeacher([DISABLED_FORM, PROFILE_DISABLED]))).toBe(false)
  })

  it('does not admit a disabled document merely because its id matches nothing', () => {
    // A document whose `_id` is not this caller is judged by the ordinary rules, veto included.
    const row = { _id: 'archived-survey_r10', form: { id: 'archived-survey' }, createdBy: OTHER, accessUserIds: [ TEACHER ] }
    expect(docInPullScope(row, scopedTeacher([DISABLED_FORM]))).toBe(false)
  })
})
