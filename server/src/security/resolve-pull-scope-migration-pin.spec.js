/**
 * What the one-time `resolvePullScope` migration may pin: it must not invent a decision. `syncCreatedByMe` is
 * three-state (absent follows group posture), so only an explicit boolean is written, as `writeUserSync` does.
 * Pure: reads and the write are injected accessors, so no DB is needed.
 */
const { resolvePullScope } = require('../../../shared/sync/resolve-pull-scope.js')

const noTrustDoc = () => Promise.resolve(null)

/** Capture what the migration persists, and hand back the accessor the resolver expects. */
function recordingPut () {
  const written = []
  const putTrustDoc = doc => { written.push(JSON.parse(JSON.stringify(doc))); return Promise.resolve() }
  return { written, putTrustDoc }
}

describe('the legacy migration pins scope, but never invents an own-records decision', () => {
  test('profile carries NO own-records flag → the pinned doc carries none either', async () => {
    const { written, putTrustDoc } = recordingPut()

    const scope = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: noTrustDoc,
      getProfile: () => Promise.resolve({ _id: 'u1', syncScope: [] }),
      putTrustDoc,
      getGroupConfig: () => Promise.resolve({ syncLevel: '2-way' })
    })

    // The RESOLVED answer still follows the posture — this narrows what is stored, not what is served.
    expect(scope.syncCreatedByMe).toBe(true)

    expect(written).toHaveLength(1)
    expect(Object.prototype.hasOwnProperty.call(written[0], 'syncCreatedByMe')).toBe(false)
  })

  test('the scope IS pinned, so the client-writable profile is still read only once', async () => {
    const { written, putTrustDoc } = recordingPut()
    const entry = { locationListId: 'l1', path: [{ level: 'region', value: 'r1' }], direction: 'both', subtree: true }

    await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: noTrustDoc,
      getProfile: () => Promise.resolve({ _id: 'u1', syncScope: [entry] }),
      putTrustDoc,
      getGroupConfig: () => Promise.resolve({ syncLevel: '1-way' })
    })

    // An ARRAY on the doc is what `resolvePullScope` checks to decide a user is already migrated, so
    // the scope must be written even when it is empty, or the profile would be re-read forever.
    expect(Array.isArray(written[0].syncScope)).toBe(true)
    expect(written[0].syncScope).toHaveLength(1)
    expect(written[0].scopeMigratedAt).toEqual(expect.any(Number))
  })

  test('ADMIT CASE: a profile that DID decide the flag has that decision preserved', async () => {
    // The guard is about absence. A real per-user choice recorded on the legacy profile is exactly
    // what the migration exists to carry forward, and suppressing it would be the opposite defect.
    const { written, putTrustDoc } = recordingPut()

    const scope = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: noTrustDoc,
      getProfile: () => Promise.resolve({ _id: 'u1', syncScope: [], syncCreatedByMe: false }),
      putTrustDoc,
      getGroupConfig: () => Promise.resolve({ syncLevel: '2-way' })
    })

    expect(scope.syncCreatedByMe).toBe(false)
    expect(written[0].syncCreatedByMe).toBe(false)
  })

  test('ADMIT CASE: an explicit ON on the profile survives an upload-only group', async () => {
    const { written, putTrustDoc } = recordingPut()

    const scope = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: noTrustDoc,
      getProfile: () => Promise.resolve({ _id: 'u1', syncScope: [], syncCreatedByMe: true }),
      putTrustDoc,
      getGroupConfig: () => Promise.resolve({ syncLevel: '1-way' })
    })

    expect(scope.syncCreatedByMe).toBe(true)
    expect(written[0].syncCreatedByMe).toBe(true)
  })

  test('THE POINT: after migration a group posture change still reaches the user', async () => {
    // Migrate under two-way, then feed the PERSISTED doc back in under upload-only. This is the
    // sequence the pin broke: the second resolve used to read a decided `true` and ignore the group.
    const { written, putTrustDoc } = recordingPut()

    await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: noTrustDoc,
      getProfile: () => Promise.resolve({ _id: 'u1', syncScope: [] }),
      putTrustDoc,
      getGroupConfig: () => Promise.resolve({ syncLevel: '2-way' })
    })

    const migrated = written[0]
    const after = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: () => Promise.resolve(migrated),
      getProfile: () => { throw new Error('the profile must never be read a second time') },
      getGroupConfig: () => Promise.resolve({ syncLevel: '1-way' })
    })

    expect(after.syncCreatedByMe).toBe(false)
  })

  test('a user the admin later decides explicitly is still an override, and stays one', async () => {
    // The cascade only applies while nobody has decided. Once `setUserSync` writes a boolean, the
    // group posture must stop reaching her — that is the whole point of a per-user override.
    const decided = { _id: 'user-trust:u1', type: 'user-trust', userProfileId: 'u1', syncScope: [], syncCreatedByMe: true }

    const after = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: () => Promise.resolve(decided),
      getProfile: () => { throw new Error('a decided doc must not fall back to the profile') },
      getGroupConfig: () => Promise.resolve({ syncLevel: '1-way' })
    })

    expect(after.syncCreatedByMe).toBe(true)
  })
})
