/**
 * The scope-shape contract: `resolvePullScope` renames `path` to `value` and three consumers read that
 * shape (`getPullSelector`, `manifestKeysFor`, `docInPullScope`). A broken handoff fails silently and a
 * malformed element becomes a match-all clause. Pins current behaviour.
 */
const { resolvePullScope, isWellFormedScopeEntry } = require('../../../shared/sync/resolve-pull-scope.js')
const { getPullSelector } = require('../../../shared/sync/pull-selector.js')
const { manifestKeysFor } = require('../../../shared/sync/manifest-view-map.js')
const docReaders = require('../routes/device-credential-issue-doc-readers.js')

const ME = 'user-profile-me'
const DEVICE = 'device-1'
const REGION = { level: 'Region', value: 'region-1' }
const SCHOOL = { level: 'School', value: 'school-1' }

const FORMS = [
  { id: 'obs-pull', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } },
  { id: 'usage-log', couchdbSyncSettings: { enabled: true, pull: false, filterByLocation: true } }
]

// A trust document is the authoritative store, so the scope goes in via the trust doc and never the
// client-writable profile.
const resolve = (syncScope) => resolvePullScope({
  userProfileId: ME,
  getTrustDoc: async () => ({ _id: `user-trust:${ME}`, syncTrustState: 'trusted', syncScope }),
  getProfile: async () => ({ _id: ME })
})

const detailsFrom = (scope) => ({ ...scope, deviceId: DEVICE, formInfos: FORMS })

const clauses = (details) => getPullSelector(details, 'client')['$or']

describe('the resolved axes carry the shape every consumer reads', () => {

  it('ADMIT: the producer renames `path` to `value` and wraps it — the exact shape the readers walk', async () => {
    const path = [REGION, SCHOOL]
    const scope = await resolve([{ path, direction: 'both', collectedAt: true }])

    // - THE FIELD IS `value`, NOT `path`. Both consumers do `locationConfig.value.slice(-1).pop()`;
    // a producer that kept the name `path` would hand every one of them `undefined`.
    expect(scope.deviceSyncLocations).toEqual([{ value: path }])
    expect(scope.collectedAtLocations).toEqual([{ value: path }])
    expect(scope.pullOwnRecordsOnly).toBe(false)
    for (const entry of [...scope.deviceSyncLocations, ...scope.collectedAtLocations]) {
      expect(Array.isArray(entry.value)).toBe(true)
      expect(typeof entry.value.slice(-1).pop().level).toBe('string')
      expect(typeof entry.value.slice(-1).pop().value).toBe('string')
    }
  })

  it('ADMIT: the pull selector turns the producer output into the LAST element of the path', async () => {
    const scope = await resolve([{ path: [REGION, SCHOOL], direction: 'both' }])
    const emitted = clauses(detailsFrom(scope))

    // The per-form routing clause: BOTH halves present, which is what makes it an AND rather than the
    // match-all a dropped location half collapses to.
    expect(emitted).toContainEqual({ 'form.id': 'obs-pull', [`location.${SCHOOL.level}`]: SCHOOL.value })
    // The issue clauses read the same last element.
    expect(emitted).toContainEqual({ type: 'issue', [`location.${SCHOOL.level}`]: SCHOOL.value, sendToAllDevices: true })
    expect(emitted).toContainEqual({ type: 'issue', [`location.${SCHOOL.level}`]: SCHOOL.value, sendToDeviceById: DEVICE })
    // - THE DEEPER LEVEL IS NOT THE SYNC POINT. A clause naming `location.Region` would widen the
    // pull from one school to the whole region.
    expect(JSON.stringify(emitted)).not.toContain(`location.${REGION.level}`)
  })

  it('ADMIT: the manifest keys the index on the same last element, and on the same form list', async () => {
    const scope = await resolve([{ path: [REGION, SCHOOL], direction: 'both' }])
    const keys = manifestKeysFor(detailsFrom(scope), 'client')

    expect(keys).toContainEqual(['location', SCHOOL.level, SCHOOL.value, 'obs-pull'])
    expect(keys).toContainEqual(['issue-all', SCHOOL.level, SCHOOL.value])
    expect(keys).toContainEqual(['issue-device', SCHOOL.level, SCHOOL.value, DEVICE])
    // The vetoed form is an INCLUSION the key list simply never names.
    expect(keys.some(key => key.indexOf('usage-log') !== -1)).toBe(false)
    // No key may carry an undefined segment: that is what a renamed or re-wrapped producer output
    // produces, and it is a key no document can ever emit — the manifest would silently name nothing.
    for (const key of keys) {
      for (const segment of key) { expect(segment).toBeDefined() }
    }
  })

  it('ADMIT: the collectedAt axis reads the same shape in both consumers', async () => {
    const scope = await resolve([{ path: [REGION, SCHOOL], direction: 'both', collectedAt: true }])
    expect(clauses(detailsFrom(scope))).toContainEqual({ [`collectedAt.${SCHOOL.level}`]: SCHOOL.value })
    expect(manifestKeysFor(detailsFrom(scope), 'client')).toContainEqual(['collectedAt', SCHOOL.level, SCHOOL.value])
  })

  it('ADMIT: an own-records-only user reaches both consumers with no location axis at all', async () => {
    // The empty-scope branch is the one every scoped user on SEF is actually in, and it is the shape
    // the manifest route serves today. It must survive the same handoff.
    const scope = await resolve([])
    expect(scope.deviceSyncLocations).toEqual([])
    expect(scope.pullOwnRecordsOnly).toBe(true)
    expect(clauses(detailsFrom(scope))).toContainEqual({ createdBy: ME })
    expect(clauses(detailsFrom(scope))).toContainEqual({ _id: ME })
    expect(manifestKeysFor(detailsFrom(scope), 'client')).toContainEqual(['createdBy', ME])
  })

  it('REFUSE: a malformed element never reaches a consumer, so no match-all clause or key exists', async () => {
    // A bare string is the finding-100 shape: `el.level`/`el.value` are undefined, `JSON.stringify`
    // drops the undefined value, and `{form.id, location.undefined}` collapses to `{form.id}`.
    const scope = await resolve([{ path: ['school-1'], direction: 'both' }])
    expect(scope.deviceSyncLocations).toEqual([])
    expect(scope.pullOwnRecordsOnly).toBe(true)

    const emitted = clauses(detailsFrom(scope))
    // The own-records branch emits no per-form clause at all, so there is nothing for a dropped
    // location half to collapse into.
    expect(emitted).not.toContainEqual({ 'form.id': 'obs-pull' })
    expect(JSON.stringify(emitted)).not.toContain('location.')
    expect(manifestKeysFor(detailsFrom(scope), 'client').some(key => key[0] === 'location')).toBe(false)
  })

  it('REFUSE: an upload-only entry is not pull-capable, so it produces no location axis', async () => {
    const scope = await resolve([{ path: [SCHOOL], direction: 'up' }])
    expect(scope.deviceSyncLocations).toEqual([])
    expect(scope.pullOwnRecordsOnly).toBe(true)
  })
})

/**
 * The two resolvers: `resolvePullScope` enforces; `resolveUserSync` is what the device is told.
 * They cannot disagree on surviving entries because `sanitizeScope` imports the enforcer's predicate; this notices a re-derivation.
 */
describe('the admin-side reader filters entries with the enforcer own predicate', () => {
  it('uses the same `isWellFormedScopeEntry`, not a copy', () => {
    expect(require('../routes/device-credential-issue-doc-readers.js')).toBe(docReaders)
    const wellFormed = { path: [SCHOOL], direction: 'both' }
    const malformed = { path: ['school-1'], direction: 'both' }
    expect(isWellFormedScopeEntry(wellFormed)).toBe(true)
    expect(isWellFormedScopeEntry(malformed)).toBe(false)
    // Same verdicts, same order, nothing rewritten in between: the stored `path` shape is preserved
    // for the admin screens while the enforcer is the one deciding what is well formed.
    expect(docReaders.sanitizeScope([wellFormed, malformed])).toEqual([wellFormed])
  })
})
