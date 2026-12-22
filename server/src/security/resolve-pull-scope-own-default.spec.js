/**
 * The own-record pull default follows the group's posture (off for '1-way', on for two-way); an
 * explicit per-user boolean wins. The rule lives only in `defaultSyncCreatedByMe`. Pure, no DB.
 */
const { resolvePullScope, defaultSyncCreatedByMe } = require('../../../shared/sync/resolve-pull-scope.js')

const noProfile = () => Promise.resolve(null)

describe('own-record pull default follows group posture', () => {
  test('defaultSyncCreatedByMe: upload-only OFF, two-way ON, missing config ON', () => {
    expect(defaultSyncCreatedByMe({ syncLevel: '1-way' })).toBe(false)
    expect(defaultSyncCreatedByMe({ syncLevel: '2-way' })).toBe(true)
    expect(defaultSyncCreatedByMe(null)).toBe(true)
    expect(defaultSyncCreatedByMe(undefined)).toBe(true)
  })

  test('upload-only group, unconfigured user → own records OFF', async () => {
    const scope = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: () => Promise.resolve(null),
      getProfile: noProfile,
      getGroupConfig: () => Promise.resolve({ syncLevel: '1-way' })
    })
    expect(scope.syncCreatedByMe).toBe(false)
  })

  test('two-way group, unconfigured user → own records ON', async () => {
    const scope = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: () => Promise.resolve(null),
      getProfile: noProfile,
      getGroupConfig: () => Promise.resolve({ syncLevel: '2-way' })
    })
    expect(scope.syncCreatedByMe).toBe(true)
  })

  test('no getGroupConfig (e.g. SP2 caller) → ON, the prior behaviour', async () => {
    const scope = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: () => Promise.resolve(null),
      getProfile: noProfile
    })
    expect(scope.syncCreatedByMe).toBe(true)
  })

  test('explicit trust-doc value wins over posture (OFF beats two-way)', async () => {
    const scope = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: () => Promise.resolve({ syncScope: [], syncCreatedByMe: false }),
      getProfile: noProfile,
      getGroupConfig: () => Promise.resolve({ syncLevel: '2-way' })
    })
    expect(scope.syncCreatedByMe).toBe(false)
  })

  test('explicit trust-doc value wins over posture (ON beats upload-only)', async () => {
    const scope = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: () => Promise.resolve({ syncScope: [], syncCreatedByMe: true }),
      getProfile: noProfile,
      getGroupConfig: () => Promise.resolve({ syncLevel: '1-way' })
    })
    expect(scope.syncCreatedByMe).toBe(true)
  })

  test('trust doc with scope but NO own-records field → posture default, not stale ON', async () => {
    const scope = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: () => Promise.resolve({ syncScope: [] }),
      getProfile: noProfile,
      getGroupConfig: () => Promise.resolve({ syncLevel: '1-way' })
    })
    expect(scope.syncCreatedByMe).toBe(false)
  })

  // Posture drives ONLY the own-records default; it must never touch a location grant. A pull-capable
  // location entry ('down'/'both') is an explicit admin assignment and is delivered regardless of
  // posture — even in an upload-only group, where own-records defaults OFF.
  const downEntry = { locationListId: 'l1', path: [{ level: 'region', value: 'r1' }], direction: 'both', subtree: true }

  test('upload-only group + location assignment → location delivered, own-records OFF', async () => {
    const scope = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: () => Promise.resolve({ syncScope: [downEntry] }),
      getProfile: noProfile,
      getGroupConfig: () => Promise.resolve({ syncLevel: '1-way' })
    })
    expect(scope.deviceSyncLocations).toEqual([{ value: [{ level: 'region', value: 'r1' }] }])
    expect(scope.pullOwnRecordsOnly).toBe(false)
    expect(scope.syncCreatedByMe).toBe(false)
  })

  test('two-way group + location assignment → location delivered, own-records ON', async () => {
    const scope = await resolvePullScope({
      userProfileId: 'u1',
      getTrustDoc: () => Promise.resolve({ syncScope: [downEntry] }),
      getProfile: noProfile,
      getGroupConfig: () => Promise.resolve({ syncLevel: '2-way' })
    })
    expect(scope.deviceSyncLocations).toEqual([{ value: [{ level: 'region', value: 'r1' }] }])
    expect(scope.pullOwnRecordsOnly).toBe(false)
    expect(scope.syncCreatedByMe).toBe(true)
  })
})
