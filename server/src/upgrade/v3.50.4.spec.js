/** Gives the Admin role of every existing group the dashboard permission. */
const fs = require('fs')
const { listUpgrades } = require('./run-pending-upgrades.js')
const { grantDashboardOnGroups } = require('./v3.50.4.js')

const groupsDb = (groups, putFails = () => false) => ({
  allDocs: async () => ({ rows: groups.map(doc => ({ doc })) }),
  put: jest.fn(async doc => { if (putFails(doc)) { throw new Error('conflict') } return { ok: true } })
})

let log
beforeEach(() => { log = jest.spyOn(console, 'log').mockImplementation(() => {}) })
afterEach(() => log.mockRestore())

it('adds can_access_dashboard to Admin only, and keeps the rest of the group', async () => {
  const db = groupsDb([{ _id: 'group-a', _rev: '1-a', label: 'A', roles: [
    { role: 'Admin', permissions: ['can_access_data'] },
    { role: 'Member', permissions: ['can_access_forms'] },
    { role: 'Viewer', permissions: [] }
  ] }])
  expect(await grantDashboardOnGroups(db)).toEqual({ granted: 1, failed: 0 })
  expect(db.put.mock.calls[0][0]).toEqual({ _id: 'group-a', _rev: '1-a', label: 'A', roles: [
    { role: 'Admin', permissions: ['can_access_data', 'can_access_dashboard'] },
    { role: 'Member', permissions: ['can_access_forms'] },
    { role: 'Viewer', permissions: [] }
  ] })
})

it('does not write a group that already has it, or a doc without roles', async () => {
  const db = groupsDb([
    { _id: 'group-done', roles: [{ role: 'Admin', permissions: ['can_access_dashboard'] }] },
    { _id: '_design/x' }
  ])
  expect(await grantDashboardOnGroups(db)).toEqual({ granted: 0, failed: 0 })
  expect(db.put).not.toHaveBeenCalled()
})

it('counts a failed write and goes on with the other groups', async () => {
  const roles = [{ role: 'Admin', permissions: [] }]
  const db = groupsDb([{ _id: 'group-bad', roles }, { _id: 'group-ok', roles }], doc => doc._id === 'group-bad')
  expect(await grantDashboardOnGroups(db)).toEqual({ granted: 1, failed: 1 })
})

it('the server picks it up at start, after the v3.50.3 upgrades', () => {
  const files = listUpgrades(fs.readdirSync(__dirname))
  expect(files.indexOf('v3.50.4.js')).toBeGreaterThan(files.indexOf('v3.50.3-rc5picker.js'))
})

describe('go()', () => {
  const run = async (failing) => {
    jest.resetModules()
    const db = groupsDb([{ _id: 'group-a', roles: [{ role: 'Admin', permissions: [] }] }], () => failing)
    jest.doMock('../db.js', () => function () { return db })
    process.exitCode = undefined
    await require('./v3.50.4.js').go()
    const code = process.exitCode
    process.exitCode = undefined
    return code
  }
  afterAll(() => { jest.dontMock('../db.js') })

  it('exits zero when every group was written', async () => { expect(await run(false)).toBeUndefined() })
  it('exits non-zero when a group failed, so the runner tries again', async () => { expect(await run(true)).toBe(1) })
})
