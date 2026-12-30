/**
 * Run-5 #6 (owner 12-01): servers that already ran v3.50.3 keep a dashboard calling the old response URL.
 * v3.50.3-rc5 re-runs step 0 (copyEchartsReport), which copies the shipped /group-dashboard page over it.
 */
jest.mock('./v3.50.3.js', () => ({ copyEchartsReport: jest.fn(), installRosterGuardOnGroups: jest.fn() }))
jest.mock('../scripts/backfill-user-trust.js', () => ({ backfillGroup: jest.fn() }))
jest.mock('../groups-list.js', () => jest.fn(async () => ['group-a', 'group-b']))
const mockGroupsGet = jest.fn()
jest.mock('../db.js', () => function DB (name) { return name === 'groups' ? { get: mockGroupsGet } : {} })
const { copyEchartsReport, installRosterGuardOnGroups } = require('./v3.50.3.js')
const { backfillGroup } = require('../scripts/backfill-user-trust.js')
const { go } = require('./v3.50.3-rc5.js')

beforeEach(() => {
  copyEchartsReport.mockReset(); backfillGroup.mockReset(); process.exitCode = undefined
  copyEchartsReport.mockResolvedValue({ copied: 1, failed: 0 })
  backfillGroup.mockResolvedValue({ written: 0 })
  installRosterGuardOnGroups.mockReset()
  installRosterGuardOnGroups.mockResolvedValue({ created: 0, updated: 2, unchanged: 0, failed: 0 })
})
afterAll(() => { process.exitCode = undefined })

it('re-copies the shipped dashboard into every group', async () => {
  copyEchartsReport.mockResolvedValue({ copied: 27, failed: 0 })
  await go()
  expect(copyEchartsReport).toHaveBeenCalledWith()
  expect(process.exitCode).toBeUndefined()
})

it('a failed copy exits non-zero, so the runner retries it at the next start', async () => {
  copyEchartsReport.mockResolvedValue({ copied: 1, failed: 1 })
  await go()
  expect(process.exitCode).toBe(1)
})

// Owner 2026-12-02: profile trust is copied into the store once, here; no runtime path reads it afterwards.
it('copies profile trust into the trust store for every group, writing', async () => {
  await go()
  expect(backfillGroup.mock.calls).toEqual([['group-a', true], ['group-b', true]])
  expect(process.exitCode).toBeUndefined()
})

it('a group whose backfill fails exits non-zero and the other groups still run', async () => {
  backfillGroup.mockImplementation(async (g) => { if (g === 'group-a') throw new Error('down'); return { written: 1 } })
  await go()
  expect(backfillGroup).toHaveBeenCalledTimes(2)
  expect(process.exitCode).toBe(1)
})

it('a folder whose group was deleted is skipped; a registered group without views still fails', async () => {
  const missing = Object.assign(new Error('missing'), { status: 404 })
  backfillGroup.mockImplementation(async (g) => { if (g === 'group-a') throw missing; return { written: 1 } })
  mockGroupsGet.mockRejectedValue(missing)
  await go()
  expect(backfillGroup).toHaveBeenCalledTimes(2)
  expect(process.exitCode).toBeUndefined()
  mockGroupsGet.mockResolvedValue({ _id: 'group-a' })
  await go()
  expect(process.exitCode).toBe(1)
})

it('rewrites the roster write guard on every group, so a guard change takes effect', async () => {
  await go()
  expect(installRosterGuardOnGroups).toHaveBeenCalledTimes(1)
  expect(process.exitCode).toBeUndefined()
})

it('a group whose guard could not be written exits non-zero', async () => {
  installRosterGuardOnGroups.mockResolvedValue({ created: 0, updated: 1, unchanged: 0, failed: 1 })
  await go()
  expect(process.exitCode).toBe(1)
})

it('a group whose backfill times out is tried again after the others, and the script succeeds', async () => {
  backfillGroup.mockRejectedValueOnce(Object.assign(new Error('slow'), { name: 'timeout', status: 500 }))
  jest.useFakeTimers()
  try {
    const running = go()
    await jest.advanceTimersByTimeAsync(60000)
    expect(backfillGroup.mock.calls).toEqual([['group-a', true], ['group-b', true], ['group-a', true]])
    await running
    expect(process.exitCode).toBeUndefined()
  } finally {
    jest.useRealTimers()
  }
})
