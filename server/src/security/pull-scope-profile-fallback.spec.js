/**
 * The pull scope must never be read per request from a document the device can write (the profile's `syncScope`).
 * Rule: read the server-only `user-trust:<id>` store; if it has no scope, adopt the profile's once into the store and never read the profile again.
 */
const { resolvePullScope } = require('../../../shared/sync/resolve-pull-scope.js')

const USER = 'user-profile-1'

const scopeOf = (result) => result.deviceSyncLocations.map(l => l.value)

describe('a client-writable profile cannot widen the pull scope', () => {
  it('adopts the profile scope only once, writing it to the server-only store', async () => {
    const written = []
    const result = await resolvePullScope({
      userProfileId: USER,
      getTrustDoc: async () => ({ _id: `user-trust:${USER}`, syncTrustState: 'trusted' }),
      getProfile: async () => ({ _id: USER, syncScope: [{ path: [{ level: 'School', value: 'school-1' }], direction: 'both' }] }),
      putTrustDoc: async (doc) => { written.push(doc) }
    })
    expect(scopeOf(result)).toEqual([[{ level: 'School', value: 'school-1' }]])
    expect(written).toHaveLength(1)
    expect(written[0]._id).toBe(`user-trust:${USER}`)
    expect(written[0].syncScope).toEqual([{ path: [{ level: 'School', value: 'school-1' }], direction: 'both' }])
    // The migration must not disturb the trust decision it is riding along with.
    expect(written[0].syncTrustState).toBe('trusted')
  })

  it('ignores a later profile push once the store has a scope', async () => {
    // The attack, after the migration has run: the device pushes a wider scope and it is not read.
    let profileReads = 0
    const result = await resolvePullScope({
      userProfileId: USER,
      getTrustDoc: async () => ({
        _id: `user-trust:${USER}`,
        syncTrustState: 'trusted',
        syncScope: [{ path: [{ level: 'School', value: 'school-1' }], direction: 'both' }]
      }),
      getProfile: async () => {
        profileReads++
        return { _id: USER, syncScope: [{ path: ['region-1'], direction: 'both' }] }
      },
      putTrustDoc: async () => {}
    })
    expect(scopeOf(result)).toEqual([[{ level: 'School', value: 'school-1' }]])
    expect(profileReads).toBe(0)
  })

  it('respects an admin decision of NO scope, and does not re-read the profile for it', async () => {
    // An empty stored scope is a deliberate "upload-only, own records" decision (Qwerty23). If that
    // fell back to the profile, a device could re-grant itself everything the admin removed.
    let profileReads = 0
    const result = await resolvePullScope({
      userProfileId: USER,
      getTrustDoc: async () => ({ _id: `user-trust:${USER}`, syncTrustState: 'trusted', syncScope: [] }),
      getProfile: async () => { profileReads++; return { _id: USER, syncScope: [{ path: ['region-1'], direction: 'both' }] } },
      putTrustDoc: async () => {}
    })
    expect(scopeOf(result)).toEqual([])
    expect(result.pullOwnRecordsOnly).toBe(true)
    expect(profileReads).toBe(0)
  })

  it('still resolves when the migration write fails, without trusting the profile again', async () => {
    // Best-effort persistence: a failed write must not fail the sync. It costs one more profile read
    // next time, which is the pre-existing behaviour, not a new exposure.
    const result = await resolvePullScope({
      userProfileId: USER,
      getTrustDoc: async () => ({ _id: `user-trust:${USER}`, syncTrustState: 'trusted' }),
      getProfile: async () => ({ _id: USER, syncScope: [{ path: [{ level: 'School', value: 'school-1' }], direction: 'both' }] }),
      putTrustDoc: async () => { throw new Error('conflict') }
    })
    expect(scopeOf(result)).toEqual([[{ level: 'School', value: 'school-1' }]])
  })

  it('creates the store document when there is none at all', async () => {
    const written = []
    const result = await resolvePullScope({
      userProfileId: USER,
      getTrustDoc: async () => null,
      getProfile: async () => ({ _id: USER, syncScope: [{ path: [{ level: 'School', value: 'school-1' }], direction: 'down' }] }),
      putTrustDoc: async (doc) => { written.push(doc) }
    })
    expect(scopeOf(result)).toEqual([[{ level: 'School', value: 'school-1' }]])
    expect(written[0]._id).toBe(`user-trust:${USER}`)
    expect(written[0].type).toBe('user-trust')
  })

  it('drops scope entries that are not well formed rather than passing them through', async () => {
    const written = []
    const result = await resolvePullScope({
      userProfileId: USER,
      getTrustDoc: async () => null,
      getProfile: async () => ({
        _id: USER,
        syncScope: [
          { path: [{ level: 'School', value: 'school-1' }], direction: 'both' },
          { path: 'not-an-array', direction: 'both' },
          { direction: 'both' },
          null,
          { path: [], direction: 'both' },
          // Finding 100: path elements that are not `{level, value}` non-empty strings — a bare string
          // id or an element missing `value` — collapse to a match-all clause downstream, so they must
          // be dropped here too, not just the array-level malformations above.
          { path: ['school-1'], direction: 'both' },
          { path: [{ level: 'School' }], direction: 'both' }
        ]
      }),
      putTrustDoc: async (doc) => { written.push(doc) }
    })
    expect(scopeOf(result)).toEqual([[{ level: 'School', value: 'school-1' }]])
    expect(written[0].syncScope).toEqual([{ path: [{ level: 'School', value: 'school-1' }], direction: 'both' }])
  })

  it('never treats an up-only entry as a download grant', async () => {
    const result = await resolvePullScope({
      userProfileId: USER,
      getTrustDoc: async () => ({ _id: `user-trust:${USER}`, syncScope: [{ path: [{ level: 'School', value: 'school-1' }], direction: 'up' }] }),
      getProfile: async () => ({ _id: USER }),
      putTrustDoc: async () => {}
    })
    expect(scopeOf(result)).toEqual([])
    expect(result.pullOwnRecordsOnly).toBe(true)
  })

  it('works without a putTrustDoc, for callers that only read', async () => {
    // The sync-session path resolves scope to HAND to a device; it must keep working unchanged.
    const result = await resolvePullScope({
      userProfileId: USER,
      getTrustDoc: async () => ({ _id: `user-trust:${USER}`, syncScope: [{ path: [{ level: 'School', value: 'school-1' }], direction: 'both' }] }),
      getProfile: async () => ({ _id: USER })
    })
    expect(scopeOf(result)).toEqual([[{ level: 'School', value: 'school-1' }]])
  })
})
