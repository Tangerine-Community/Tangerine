/**
 * The audited trust/scope backfill (ADR-125 D1). It moves what the legacy profile fallbacks still read into
 * the server-only store, so the fallbacks can be deleted. Dry run by default.
 *
 * Rules pinned here:
 *   - the store always wins: nothing is written for a user whose store already decides trust or scope;
 *   - any profile trust (trusted, blocked, locked, unconfirmed) is copied once when the store has none
 *     (owner ruling 2026-12-02); after the rc-5 upgrade no runtime path reads profile trust;
 *   - a profile scope is copied only for a user whose trust is `trusted` in the store; a self-registrant's
 *     own choice of schools is skipped.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))

const { planUserBackfill, backfillGroup } = require('./backfill-user-trust.js')

const SCOPE = [{ locationListId: 'location-list', path: [{ level: 'School', value: 's1' }], direction: 'both', subtree: true }]

describe('planUserBackfill', () => {
  test('admit: a profile scope of a user trusted in the store is copied', () => {
    expect(planUserBackfill({ userProfileId: 'u1', storeTrust: 'trusted', storeSync: null, legacyTrust: null, legacyScope: { syncScope: SCOPE, syncCreatedByMe: true } }))
      .toEqual([{ userProfileId: 'u1', kind: 'scope', action: 'write', value: { syncScope: SCOPE, syncCreatedByMe: true }, reason: 'scope-from-profile' }])
  })

  test('admit: any profile trust is copied when the store has none', () => {
    for (const state of ['trusted', 'blocked', 'locked', 'unconfirmed']) {
      expect(planUserBackfill({ userProfileId: 'u1', storeTrust: null, storeSync: null, legacyTrust: state, legacyScope: null }))
        .toEqual([{ userProfileId: 'u1', kind: 'trust', action: 'write', value: state, reason: 'trust-from-profile' }])
    }
  })

  test('a profile `blocked` beside a store `trusted` writes nothing: the store wins', () => {
    expect(planUserBackfill({ userProfileId: 'u1', storeTrust: 'trusted', storeSync: { syncScope: [] }, legacyTrust: 'blocked', legacyScope: null }))
      .toEqual([])
  })

  test('the store wins: a decided store writes nothing', () => {
    expect(planUserBackfill({ userProfileId: 'u1', storeTrust: 'unconfirmed', storeSync: { syncScope: [] }, legacyTrust: 'unconfirmed', legacyScope: { syncScope: SCOPE } }))
      .toEqual([])
  })

  test('a self-registrant scope is skipped while she is not trusted in the store', () => {
    for (const storeTrust of [null, 'unconfirmed', 'locked']) {
      expect(planUserBackfill({ userProfileId: 'u1', storeTrust, storeSync: null, legacyTrust: null, legacyScope: { syncScope: SCOPE } }))
        .toEqual([{ userProfileId: 'u1', kind: 'scope', action: 'skip', value: { syncScope: SCOPE }, reason: 'scope-of-untrusted-user' }])
    }
  })

  test('a profile `trusted` does not unlock copying the profile scope', () => {
    const plan = planUserBackfill({ userProfileId: 'u1', storeTrust: null, storeSync: null, legacyTrust: 'trusted', legacyScope: { syncScope: SCOPE } })
    expect(plan.find(p => p.kind === 'scope').action).toBe('skip')
  })

  test('nothing on the profile plans nothing', () => {
    expect(planUserBackfill({ userProfileId: 'u1', storeTrust: null, storeSync: null, legacyTrust: null, legacyScope: null })).toEqual([])
  })
})

describe('backfillGroup', () => {
  const deps = (over = {}) => ({
    readUserProfiles: async () => [{ _id: 'u-write' }, { _id: 'u-trusted' }],
    readUserTrust: async () => null,
    readUserSync: async () => null,
    readLegacyProfileTrust: async (g, id) => (id === 'u-write' ? 'blocked' : 'trusted'),
    readLegacyProfileScope: async () => null,
    writeUserTrust: jest.fn(async () => {}),
    writeUserSync: jest.fn(async () => {}),
    ...over
  })

  test('dry run writes nothing and reports every planned entry', async () => {
    const d = deps()
    const report = await backfillGroup('group-x', false, d)
    expect(d.writeUserTrust).not.toHaveBeenCalled()
    expect(d.writeUserSync).not.toHaveBeenCalled()
    expect(report.entries.map(e => [e.userProfileId, e.action])).toEqual([['u-write', 'write'], ['u-trusted', 'write']])
    expect(report).toMatchObject({ groupId: 'group-x', profiles: 2, write: 2, skip: 0, written: 0 })
  })

  test('--write applies only the `write` entries', async () => {
    const d = deps({ readUserTrust: async (g, id) => (id === 'u-scope' ? 'trusted' : null), readUserProfiles: async () => [{ _id: 'u-write' }, { _id: 'u-trusted' }, { _id: 'u-scope' }], readLegacyProfileScope: async (g, id) => (id === 'u-scope' ? { syncScope: SCOPE, syncCreatedByMe: undefined } : null), readLegacyProfileTrust: async (g, id) => ({ 'u-write': 'blocked', 'u-trusted': 'trusted' })[id] || null })
    const report = await backfillGroup('group-x', true, d)
    expect(d.writeUserTrust.mock.calls).toEqual([['group-x', 'u-write', 'blocked'], ['group-x', 'u-trusted', 'trusted']])
    expect(d.writeUserSync.mock.calls).toEqual([['group-x', 'u-scope', SCOPE, undefined]])
    expect(report.written).toBe(3)
  })
})
