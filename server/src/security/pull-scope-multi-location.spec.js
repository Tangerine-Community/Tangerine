/**
 * A user assigned to several locations gets all of them, pinned on both routes (a pin, not a fix).
 * `getPullSelector` (changes feed) and `manifestKeysFor` (index) must agree, else a second school arrives once or never.
 * Uses the real form fixture: `user-profile` with no `couchdbSyncSettings` (absence is not a veto), and the explicit shape.
 */
const { resolvePullScope } = require('../../../shared/sync/resolve-pull-scope.js')
const { getPullSelector } = require('../../../shared/sync/pull-selector.js')
const { manifestKeysFor, viewEmits } = require('../../../shared/sync/manifest-view-map.js')
const { docInPullScope } = require('./pull-scope.js')

const ME = 'profile-me'
const COLLEAGUE = 'profile-colleague'
const DEVICE = 'device-1'

const REGION = { level: 'Region', value: 'region-1' }
const X = { level: 'School', value: 'school-X' }
const Y = { level: 'School', value: 'school-Y' }
const Z = { level: 'School', value: 'school-Z' }
const W = { level: 'School', value: 'school-W' }   // never assigned

/**
 * The group's forms.json as 13 of 15 rig groups actually carry it: `user-profile` with no settings
 * object, one pull-enabled form, one `pull: false`, one `enabled: false`, and one form the list does
 * not mention at all (absence is not a veto either).
 */
const REAL_FORMS = [
  { id: 'observation', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } },
  { id: 'usage-log', couchdbSyncSettings: { enabled: true, pull: false, filterByLocation: true } },
  { id: 'retired', couchdbSyncSettings: { enabled: false, pull: true, filterByLocation: true } },
  { id: 'user-profile', couchdbSyncSettings: null }
]

/** The other 2 of 15: `user-profile` explicitly pull-enabled and location-filtered. */
const PROFILE_PULLED_FORMS = REAL_FORMS.map(form => form.id === 'user-profile'
  ? { id: 'user-profile', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } }
  : form)

const scopeEntry = (leaf) => ({ path: [REGION, leaf], direction: 'both' })

const resolve = (leaves) => resolvePullScope({
  userProfileId: ME,
  getTrustDoc: async () => ({
    _id: `user-trust:${ME}`,
    syncTrustState: 'trusted',
    syncScope: leaves.map(scopeEntry)
  }),
  getProfile: async () => ({ _id: ME })
})

const detailsFor = async (leaves, formInfos = REAL_FORMS) => ({
  ...(await resolve(leaves)),
  deviceId: DEVICE,
  formInfos
})

const doc = (id, formId, leaf, overrides = {}) => ({
  _id: id,
  form: { id: formId },
  location: { [REGION.level]: REGION.value, [leaf.level]: leaf.value },
  createdBy: COLLEAGUE,
  ...overrides
})

/** The two routes must agree about every document, always. That agreement IS the contract. */
function verdicts (document, syncDetails) {
  return {
    selector: docInPullScope(document, syncDetails, 'client'),
    manifest: viewEmits(document, syncDetails, 'client')
  }
}

describe('a user assigned three locations receives all three', () => {

  it('ADMIT: the resolver produces one scope entry per assigned location, in order', async () => {
    const syncDetails = await detailsFor([X, Y, Z])
    expect(syncDetails.deviceSyncLocations).toHaveLength(3)
    expect(syncDetails.deviceSyncLocations.map(entry => entry.value.slice(-1).pop().value))
      .toEqual([X.value, Y.value, Z.value])
    // Three pull-capable entries means this is NOT the own-records branch.
    expect(syncDetails.pullOwnRecordsOnly).toBe(false)
  })

  it('ADMIT: the selector emits one clause per location for each pull-enabled form', async () => {
    const syncDetails = await detailsFor([X, Y, Z])
    const clauses = getPullSelector(syncDetails, 'client').$or

    for (const leaf of [X, Y, Z]) {
      expect(clauses).toContainEqual({ 'form.id': 'observation', [`location.${leaf.level}`]: leaf.value })
    }
    // - NEVER THE BARE FORM CLAUSE. `{form.id}` alone matches that form at EVERY location, which is
    // what a dropped location half collapses to — finding 100. Having three locations must not be a
    // route to it.
    expect(clauses).not.toContainEqual({ 'form.id': 'observation' })
    // And no clause for a form the group does not pull, at any of the three.
    expect(JSON.stringify(clauses)).not.toContain('usage-log')
    expect(JSON.stringify(clauses)).not.toContain('retired')
  })

  it('ADMIT: the manifest asks the index for the same three, per form and per issue family', async () => {
    const syncDetails = await detailsFor([X, Y, Z])
    const keys = manifestKeysFor(syncDetails, 'client')

    for (const leaf of [X, Y, Z]) {
      expect(keys).toContainEqual(['location', leaf.level, leaf.value, 'observation'])
      expect(keys).toContainEqual(['issue-all', leaf.level, leaf.value])
      expect(keys).toContainEqual(['issue-device', leaf.level, leaf.value, DEVICE])
    }
    expect(keys).not.toContainEqual(['form', 'observation'])
    expect(keys.some(key => key.indexOf('usage-log') !== -1)).toBe(false)
    // A key carrying an undefined segment can never be emitted by any document, so the manifest
    // would name nothing and the device would bank a checkpoint having received nothing.
    for (const key of keys) {
      for (const segment of key) { expect(segment).toBeDefined() }
    }
  })

  it('ADMIT: a colleague\'s record at EACH of the three schools reaches her, on both routes', async () => {
    const syncDetails = await detailsFor([X, Y, Z])
    for (const leaf of [X, Y, Z]) {
      expect(verdicts(doc(`obs-at-${leaf.value}`, 'observation', leaf), syncDetails))
        .toEqual({ selector: true, manifest: true })
    }
  })

  it('REFUSE: the same record at a school she is NOT assigned to, on both routes', async () => {
    const syncDetails = await detailsFor([X, Y, Z])
    expect(verdicts(doc('obs-at-W', 'observation', W), syncDetails))
      .toEqual({ selector: false, manifest: false })
  })

  it('REFUSE: a vetoed or switched-off form, even at an assigned school', async () => {
    const syncDetails = await detailsFor([X, Y, Z])
    // `pull: false` and `enabled: false` both refuse — the selector's per-form clause requires BOTH,
    // so the manifest's post-filter has to refuse on both too.
    expect(verdicts(doc('log-at-X', 'usage-log', X), syncDetails)).toEqual({ selector: false, manifest: false })
    expect(verdicts(doc('old-at-X', 'retired', X), syncDetails)).toEqual({ selector: false, manifest: false })
  })

  it('ADMIT: a form absent from forms.json is not vetoed, at every assigned school', async () => {
    const syncDetails = await detailsFor([X, Y, Z])
    for (const leaf of [X, Y, Z]) {
      // Absence is not a decision: the manifest cannot key it, so it arrives by the authorship/assignment axes.
      // Assert what each route actually says rather than assuming they agree.
      const mine = doc(`mystery-mine-${leaf.value}`, 'unlisted', leaf, { createdBy: ME })
      expect(verdicts(mine, syncDetails)).toEqual({ selector: true, manifest: true })
    }
  })

  it('adding a location is purely additive — one and two locations agree about the first', async () => {
    // Nothing in the selector narrows another clause: every clause is a member of one `$or`. So a
    // second assignment must never change what the first one delivered.
    const one = await detailsFor([X])
    const three = await detailsFor([X, Y, Z])
    const atX = doc('obs-at-X', 'observation', X)
    expect(verdicts(atX, one)).toEqual({ selector: true, manifest: true })
    expect(verdicts(atX, three)).toEqual({ selector: true, manifest: true })
    // And the one-location user is refused the schools she was not given.
    expect(verdicts(doc('obs-at-Y', 'observation', Y), one)).toEqual({ selector: false, manifest: false })
  })

  it('scales to more locations without collapsing to a match-all', async () => {
    const many = [X, Y, Z, { level: 'School', value: 'school-D' }, { level: 'School', value: 'school-E' }]
    const syncDetails = await detailsFor(many)
    const clauses = getPullSelector(syncDetails, 'client').$or
      .filter(clause => clause['form.id'] === 'observation')
    expect(clauses).toHaveLength(many.length)
    // Every one of them still names a location. Not one is the bare form clause.
    for (const clause of clauses) {
      expect(Object.keys(clause)).toEqual(['form.id', `location.${X.level}`])
    }
    expect(verdicts(doc('obs-at-W', 'observation', W), syncDetails))
      .toEqual({ selector: false, manifest: false })
  })
})

/**
 * The profile fixture. With no `couchdbSyncSettings`, `user-profile` has no per-form clause and only
 * `{_id: createdByUserId}` delivers her own profile; with explicit `{enabled, pull, filterByLocation}` every
 * colleague profile at each assigned school arrives too. Pinned, not fixed: that is group configuration.
 */
describe('which profiles a multi-location user receives depends on the group forms.json', () => {

  it('ADMIT: her OWN profile arrives with no user-profile settings at all (13 of 15 groups)', async () => {
    const syncDetails = await detailsFor([X, Y, Z])
    const ownProfile = doc(ME, 'user-profile', X, { createdBy: 'roster-import-service-account' })
    // `{_id}` is on the selector and is ungated; the manifest adds it outside the view, by id, which
    // is why `viewEmits` is legitimately false for this one document.
    expect(docInPullScope(ownProfile, syncDetails, 'client')).toBe(true)
    expect(getPullSelector(syncDetails, 'client').$or).toContainEqual({ _id: ME })
  })

  it('REFUSE: a COLLEAGUE\'s profile at an assigned school, with the same 13-of-15 settings', async () => {
    const syncDetails = await detailsFor([X, Y, Z])
    for (const leaf of [X, Y, Z]) {
      const theirs = doc(`${COLLEAGUE}-${leaf.value}`, 'user-profile', leaf, { createdBy: 'roster-import-service-account' })
      expect(verdicts(theirs, syncDetails)).toEqual({ selector: false, manifest: false })
    }
  })

  it('PINNED: with user-profile explicitly pull-enabled, colleague profiles DO arrive — at all three', async () => {
    const syncDetails = await detailsFor([X, Y, Z], PROFILE_PULLED_FORMS)
    for (const leaf of [X, Y, Z]) {
      const theirs = doc(`${COLLEAGUE}-${leaf.value}`, 'user-profile', leaf, { createdBy: 'roster-import-service-account' })
      expect(verdicts(theirs, syncDetails)).toEqual({ selector: true, manifest: true })
    }
    // - And it is the FORM clause doing it, not the `{_id}` one — which is the distinction a spec
    // using the unrealistic fixture cannot make.
    expect(getPullSelector(syncDetails, 'client').$or)
      .toContainEqual({ 'form.id': 'user-profile', [`location.${X.level}`]: X.value })
  })
})
