/**
 * v3.50.3 upgrade (finding 124): every existing group has its profile-only registration tokens moved
 * into the server-only trust store, so the claim path (which no longer reads the profile field) still
 * resolves genuine legacy codes. Idempotent per group; one failing group is counted, the rest proceed.
 */
jest.mock('../routes/device-credential-issue.js', () => ({
  backfillLegacyTokens: jest.fn(async (groupId) => {
    if (groupId === 'group-broken') { throw new Error('couch down') }
    if (groupId.startsWith('group-empty')) { throw Object.assign(new Error('missing'), { status: 404 }) }
    if (groupId === 'group-a') { return { migrated: 2, failed: 0 } }
    return { migrated: 0, failed: 0 }
  })
}))

const mockGroupsGet = jest.fn()
jest.mock('../db.js', () => function DB (name) { return name === 'groups' ? { get: mockGroupsGet } : {} })

const { backfillLegacyTokensOnGroups } = require('./v3.50.3.js')

test('aggregates migrated counts across groups', async () => {
  const result = await backfillLegacyTokensOnGroups({ groupIds: ['group-a', 'group-b'] })
  expect(result).toEqual({ groups: 2, migrated: 2, failed: 0 })
})

test('a failing group is counted and the rest still run', async () => {
  const result = await backfillLegacyTokensOnGroups({ groupIds: ['group-broken', 'group-a'] })
  expect(result).toEqual({ groups: 2, migrated: 2, failed: 1 })
})

describe('a folder whose group was deleted (its database holds no views)', () => {
  const missing = () => Object.assign(new Error('missing'), { status: 404 })
  beforeEach(() => mockGroupsGet.mockReset())

  test('is skipped, not failed, when the groups database has no such group', async () => {
    mockGroupsGet.mockRejectedValue(missing())
    const result = await backfillLegacyTokensOnGroups({ groupIds: ['group-empty', 'group-a'] })
    expect(result).toEqual({ groups: 2, migrated: 2, failed: 0 })
    expect(mockGroupsGet).toHaveBeenCalledWith('group-empty')
  })

  test('still fails when the group is registered', async () => {
    mockGroupsGet.mockResolvedValue({ _id: 'group-empty' })
    expect((await backfillLegacyTokensOnGroups({ groupIds: ['group-empty'] })).failed).toBe(1)
  })

  test('still fails when the groups database cannot be read', async () => {
    mockGroupsGet.mockRejectedValue(new Error('couch down'))
    expect((await backfillLegacyTokensOnGroups({ groupIds: ['group-empty'] })).failed).toBe(1)
  })

  test('any other failure of an unregistered group still fails', async () => {
    mockGroupsGet.mockRejectedValue(missing())
    expect((await backfillLegacyTokensOnGroups({ groupIds: ['group-broken'] })).failed).toBe(1)
  })
})

test('a group that times out is tried again after the others, and counted once', async () => {
  const { backfillLegacyTokens } = require('../routes/device-credential-issue.js')
  backfillLegacyTokens.mockClear()
  backfillLegacyTokens.mockRejectedValueOnce(Object.assign(new Error('slow'), { name: 'timeout', status: 500 }))
  jest.useFakeTimers()
  try {
    const running = backfillLegacyTokensOnGroups({ groupIds: ['group-a', 'group-b'] })
    await jest.advanceTimersByTimeAsync(60000)
    expect(backfillLegacyTokens.mock.calls).toEqual([['group-a'], ['group-b'], ['group-a']])
    expect(await running).toEqual({ groups: 2, migrated: 2, failed: 0 })
  } finally {
    jest.useRealTimers()
  }
})
