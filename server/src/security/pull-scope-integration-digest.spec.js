/**
 * Does the location axis deliver a cross-group digest? Three things must hold: the digest is a registered pull-enabled form in the
 * destination forms.json, that entry sets filterByLocation: true (or every coach pulls every digest), and each digest carries its full location ancestry.
 */
const { docInPullScope } = require('./pull-scope.js')

const COACH_SCHOOL = 'user-profile-coach-school'
const COACH_DISTRICT = 'user-profile-coach-district'

const REGION = 'TZ52'
const DISTRICT_1 = 'TZ520211'
const DISTRICT_2 = 'TZ520112'
const SCHOOL_A = '12210175'     // in DISTRICT_1
const SCHOOL_B = '12210342'     // in DISTRICT_2

/** The digest form entry the module's groupNew hook appends to the destination group's forms.json. */
const DIGEST_FORM = {
  id: 'integration-digest',
  couchdbSyncSettings: { enabled: true, pull: true, push: false, filterByLocation: true }
}

/** The same entry with the one setting that would leak it group-wide. */
const DIGEST_FORM_UNFILTERED = {
  id: 'integration-digest',
  couchdbSyncSettings: { enabled: true, pull: true, push: false, filterByLocation: false }
}

/** A coach with a pull-capable scope focused on one node, at whatever depth. */
const coachScopedTo = (profileId, path, formInfos = [DIGEST_FORM]) => ({
  createdByUserId: profileId,
  pullOwnRecordsOnly: false,
  deviceSyncLocations: [ { value: path } ],
  collectedAtLocations: [],
  formInfos
})

const atSchool = (district, school) => [
  { level: 'Region', value: REGION },
  { level: 'District', value: district },
  { level: 'School', value: school }
]
const atDistrict = (district) => [
  { level: 'Region', value: REGION },
  { level: 'District', value: district }
]

/**
 * The state EVERY scoped user on the rig is actually in today: direction 'up' only, so
 * resolvePullScope yields an empty pull scope and getPullSelector short-circuits past every per-form
 * clause. A coach group has to be configured pull-capable or nothing below arrives.
 */
const uploadOnlyCoach = (profileId) => ({
  createdByUserId: profileId,
  pullOwnRecordsOnly: true,
  deviceSyncLocations: [],
  collectedAtLocations: [],
  formInfos: [DIGEST_FORM]
})

/** A digest exactly as the worker writes it: full ancestry, no classId anywhere. */
const digest = (level, nodeId, location) => ({
  _id: 'digest:' + level + ':' + nodeId,
  collection: 'TangyFormResponse',
  form: { id: 'integration-digest' },
  type: 'integration-digest',
  schemaVersion: 1,
  level,
  location,
  rosterOwned: true,
  createdBy: 'integration-service-profile',
  contributions: {},
  rollup: {}
})

const schoolDigest = (district, school) =>
  digest('School', school, { Region: REGION, District: district, School: school })
const districtDigest = (district) =>
  digest('District', district, { Region: REGION, District: district })

describe('integration digest delivery over the location pull axis', () => {

  // ADMIT first. A control that only ever refuses passes every isolation test ever written.
  it('reaches a coach whose pull scope is focused on that school', () => {
    expect(docInPullScope(
      schoolDigest(DISTRICT_1, SCHOOL_A),
      coachScopedTo(COACH_SCHOOL, atSchool(DISTRICT_1, SCHOOL_A))
    )).toBe(true)
  })

  it('does NOT reach a coach scoped to a different school', () => {
    expect(docInPullScope(
      schoolDigest(DISTRICT_1, SCHOOL_A),
      coachScopedTo(COACH_SCHOOL, atSchool(DISTRICT_2, SCHOOL_B))
    )).toBe(false)
  })

  // Full ancestry is what buys drill-down: the district coach needs no extra scope entry.
  it('reaches a DISTRICT-scoped coach for a school digest inside their district', () => {
    expect(docInPullScope(
      schoolDigest(DISTRICT_1, SCHOOL_A),
      coachScopedTo(COACH_DISTRICT, atDistrict(DISTRICT_1))
    )).toBe(true)
  })

  it('does NOT reach a district-scoped coach for a school in another district', () => {
    expect(docInPullScope(
      schoolDigest(DISTRICT_1, SCHOOL_A),
      coachScopedTo(COACH_DISTRICT, atDistrict(DISTRICT_2))
    )).toBe(false)
  })

  it('reaches a district-scoped coach for the district rollup itself', () => {
    expect(docInPullScope(
      districtDigest(DISTRICT_1),
      coachScopedTo(COACH_DISTRICT, atDistrict(DISTRICT_1))
    )).toBe(true)
  })

  // The asymmetry is deliberate: a district digest carries no location.School, so the clause a
  // school-scoped coach contributes cannot match it. Coarser rollups do not leak downward.
  it('does NOT reach a school-scoped coach with the district rollup', () => {
    expect(docInPullScope(
      districtDigest(DISTRICT_1),
      coachScopedTo(COACH_SCHOOL, atSchool(DISTRICT_1, SCHOOL_A))
    )).toBe(false)
  })

  // The rig's real state today: 358 of 358 user-trust docs are direction 'up'.
  it('does NOT reach an upload-only coach, whatever the node', () => {
    expect(docInPullScope(
      schoolDigest(DISTRICT_1, SCHOOL_A),
      uploadOnlyCoach(COACH_SCHOOL)
    )).toBe(false)
  })

  // The clause is built per form, so an unregistered digest matches nothing at all.
  it('reaches nobody when the digest is not a registered form in the group', () => {
    expect(docInPullScope(
      schoolDigest(DISTRICT_1, SCHOOL_A),
      coachScopedTo(COACH_SCHOOL, atSchool(DISTRICT_1, SCHOOL_A), [])
    )).toBe(false)
  })

  // THE HAZARD. filterByLocation:false degrades the clause to a bare form.id, so every coach pulls
  // every node's digest. Asserted so the requirement is a tested fact, not a line in a plan.
  it('leaks every node to every coach when filterByLocation is false', () => {
    expect(docInPullScope(
      schoolDigest(DISTRICT_1, SCHOOL_A),
      coachScopedTo(COACH_SCHOOL, atSchool(DISTRICT_2, SCHOOL_B), [DIGEST_FORM_UNFILTERED])
    )).toBe(true)
  })
})
