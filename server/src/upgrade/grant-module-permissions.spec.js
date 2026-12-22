/**
 * The v3.50.3 upgrade gives each existing group's Admin role the module permissions it lacks
 * (new groups get them at creation; no module enable adds role permissions).
 */
const { grantModulePermissions, grantModulePermissionsOnGroups } = require('./v3.50.3.js')

const MODULE_PERMS = ['can_view_shared_forms', 'can_copy_shared_forms', 'can_manage_form_sharing']

describe('grantModulePermissions', () => {
  it('adds the module permissions an Admin role lacks, and leaves every other role alone', () => {
    const group = { _id: 'g', roles: [
      { role: 'Admin', permissions: ['can_access_data', 'can_view_shared_forms'] },
      { role: 'Member', permissions: [] },
      { role: 'Library editor', permissions: [] }
    ] }
    expect(grantModulePermissions(group, MODULE_PERMS).roles).toEqual([
      { role: 'Admin', permissions: ['can_access_data', 'can_view_shared_forms', 'can_copy_shared_forms', 'can_manage_form_sharing'] },
      { role: 'Member', permissions: [] },
      { role: 'Library editor', permissions: [] }
    ])
  })

  it('returns null when the Admin role already holds them all, or there is no role list', () => {
    expect(grantModulePermissions({ _id: 'g', roles: [{ role: 'admin', permissions: MODULE_PERMS }] }, MODULE_PERMS)).toBeNull()
    expect(grantModulePermissions({ _id: 'g' }, MODULE_PERMS)).toBeNull()
  })

})

// Owner 2026-11-24: Admin gets a module's permissions only in a group that runs the module.
describe('grantModulePermissionsOnGroups', () => {
  const groups = [
    { _id: 'group-old', roles: [{ role: 'Admin', permissions: [] }] },
    { _id: 'group-done', roles: [{ role: 'Admin', permissions: MODULE_PERMS }] },
    { _id: 'group-conflict', roles: [{ role: 'Admin', permissions: [] }] },
    { _id: 'group-without', roles: [{ role: 'Admin', permissions: [] }] },
    { _id: '_design/x', views: {} }
  ]
  const groupsDb = (putFails) => ({
    allDocs: async () => ({ rows: groups.map(doc => ({ doc })) }),
    put: jest.fn(async (doc) => { if (putFails(doc)) { throw Object.assign(new Error('conflict'), { status: 409 }) } return { ok: true } })
  })
  // form-sharing everywhere but group-without, which runs no module.
  const modulesFor = jest.fn(async (groupId) => groupId === 'group-without' ? [] : ['form-sharing'])
  const quiet = (fn) => async () => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    try { await fn() } finally { log.mockRestore() }
  }

  it('ADMIT: writes every group whose Admin lacks its modules permissions, none that has them', quiet(async () => {
    const db = groupsDb(() => false)
    expect(await grantModulePermissionsOnGroups(db, modulesFor)).toEqual({ granted: 2, failed: 0 })
    expect(db.put.mock.calls.map(c => c[0]._id)).toEqual(['group-old', 'group-conflict'])
    expect(db.put.mock.calls[0][0].roles[0].permissions).toEqual(MODULE_PERMS)
  }))

  it('grants nothing in a group that does not run the module, and never reads a design doc as a group', quiet(async () => {
    const db = groupsDb(() => false)
    await grantModulePermissionsOnGroups(db, modulesFor)
    expect(db.put.mock.calls.map(c => c[0]._id)).not.toContain('group-without')
    expect(modulesFor.mock.calls.map(c => c[0])).not.toContain('_design/x')
  }))

  it('counts a failed write, so the upgrade exits non-zero and runs again', quiet(async () => {
    expect(await grantModulePermissionsOnGroups(groupsDb(doc => doc._id === 'group-conflict'), modulesFor))
      .toEqual({ granted: 1, failed: 1 })
  }))

  it('counts a group whose module list cannot be read as failed, and carries on', quiet(async () => {
    const flaky = async (groupId) => { if (groupId === 'group-old') { throw new Error('registry read') } return ['form-sharing'] }
    expect(await grantModulePermissionsOnGroups(groupsDb(() => false), flaky)).toEqual({ granted: 2, failed: 1 })
  }))

  it('go() runs the grant, fails the upgrade when it failed, and has no xlsform-only step', () => {
    const source = require('fs').readFileSync(require('path').join(__dirname, 'v3.50.3.js'), 'utf8')
    const body = source.slice(source.indexOf('async function go ()'))
    expect(body).toMatch(/grantModulePermissionsOnGroups\(/)
    expect(body).toMatch(/if \(modulePerms\.failed\) \{ process\.exitCode = 1 \}/)
    expect(source).not.toMatch(/grantXlsformAdmin/)
  })
})
