/** Rewrites the roster write guard on every group. */
jest.mock('./v3.50.3.js', () => ({ installRosterGuardOnGroups: jest.fn() }))
const { installRosterGuardOnGroups } = require('./v3.50.3.js')
const { go } = require('./v3.50.3-rc5guard.js')

beforeEach(() => {
  process.exitCode = undefined
  installRosterGuardOnGroups.mockReset()
  installRosterGuardOnGroups.mockResolvedValue({ created: 0, updated: 31, unchanged: 1, failed: 0 })
})
afterAll(() => { process.exitCode = undefined })

it('rewrites the roster write guard on every group', async () => {
  await go()
  expect(installRosterGuardOnGroups).toHaveBeenCalledTimes(1)
  expect(process.exitCode).toBeUndefined()
})

it('a group whose guard could not be written exits non-zero, so the runner retries it', async () => {
  installRosterGuardOnGroups.mockResolvedValue({ created: 0, updated: 30, unchanged: 1, failed: 1 })
  await go()
  expect(process.exitCode).toBe(1)
})
