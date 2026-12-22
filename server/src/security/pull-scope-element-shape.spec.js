/**
 * A malformed pull-scope path element (not `{level, value}`) must not widen the pull: `JSON.stringify` drops the undefined value,
 * leaving a match-all clause. `resolvePullScope`'s `pullCapable` filter validates each element, so a bad entry collapses to own-records-only.
 */
const { resolvePullScope } = require('../../../shared/sync/resolve-pull-scope.js')

const USER = 'user-profile-1'
const trust = (syncScope) => async () => ({ _id: `user-trust:${USER}`, syncTrustState: 'trusted', syncScope })
const noProfile = async () => ({ _id: USER })

const resolve = (syncScope) => resolvePullScope({ userProfileId: USER, getTrustDoc: trust(syncScope), getProfile: noProfile })

describe('a malformed path element collapses to own-records-only, never match-all', () => {

  it('drops a bare-string element (path: ["school-1"]) — own-records-only', async () => {
    const result = await resolve([{ path: ['school-1'], direction: 'both' }])
    expect(result.deviceSyncLocations).toEqual([])
    expect(result.pullOwnRecordsOnly).toBe(true)
  })

  it('drops an element missing `value` ({level} only) — own-records-only', async () => {
    const result = await resolve([{ path: [{ level: 'School' }], direction: 'both' }])
    expect(result.deviceSyncLocations).toEqual([])
    expect(result.pullOwnRecordsOnly).toBe(true)
  })

  it('drops an element with empty-string level/value — own-records-only', async () => {
    const result = await resolve([{ path: [{ level: '', value: '' }], direction: 'both' }])
    expect(result.deviceSyncLocations).toEqual([])
    expect(result.pullOwnRecordsOnly).toBe(true)
  })

  it('drops an entry whose LAST element is malformed even if an earlier one is fine', async () => {
    // pull-selector reads the LAST element, so a good prefix does not rescue a bad tail.
    const result = await resolve([{ path: [{ level: 'Region', value: 'r1' }, 'school-1'], direction: 'both' }])
    expect(result.deviceSyncLocations).toEqual([])
    expect(result.pullOwnRecordsOnly).toBe(true)
  })

  it('ADMIT: a canonical {level, value} element is pull-capable and delivered unchanged', async () => {
    const scope = [{ path: [{ level: 'School', value: 'school-1' }], direction: 'both' }]
    const result = await resolve(scope)
    expect(result.deviceSyncLocations).toEqual([{ value: [{ level: 'School', value: 'school-1' }] }])
    expect(result.pullOwnRecordsOnly).toBe(false)
  })

  it('ADMIT: a deeper canonical path (Region -> School) is delivered unchanged', async () => {
    const scope = [{ path: [{ level: 'Region', value: 'r1' }, { level: 'School', value: 'school-1' }], direction: 'both' }]
    const result = await resolve(scope)
    expect(result.deviceSyncLocations).toEqual([{ value: scope[0].path }])
    expect(result.pullOwnRecordsOnly).toBe(false)
  })
})
