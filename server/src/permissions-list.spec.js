/**
 * Owner 2026-11-24: a module's permissions belong to the groups that run it. groupPermissionsFor is the
 * one list for a group -- the platform's own permissions plus what the named modules declare -- used by
 * the new-group Admin role and by the role editor.
 */
const fs = require('fs')
const path = require('path')
const { groupPermissionsFor, permissionsList } = require('./permissions-list.js')

describe('groupPermissionsFor', () => {
  it('holds the platform permissions and only the named modules ones', () => {
    const list = groupPermissionsFor(['xlsform'])
    expect(list).toEqual(expect.arrayContaining(['can_access_data', 'can_manage_group_roles', 'can_import_export_forms']))
    expect(list).not.toContain('can_view_shared_forms')
    expect(list).not.toContain('can_view_roster')
  })

  it('with no modules is the platform list alone', () => {
    const none = groupPermissionsFor([])
    expect(none).not.toContain('can_import_export_forms')
    expect(none).toContain('can_access_data')
  })

  it('the unfiltered list still names every module permission (sitewide admin screens, auth defaults)', () => {
    expect(permissionsList.groupPermissions).toEqual(expect.arrayContaining(['can_import_export_forms', 'can_view_shared_forms']))
  })
})

describe('new group Admin role', () => {
  it('takes the permissions of the site-enabled modules only, not every installed module', () => {
    const source = fs.readFileSync(path.join(__dirname, 'shared/services/group/group.service.ts'), 'utf8')
    const line = source.split(/\r?\n/).find(l => l.includes("role: 'Admin', permissions:"))
    expect(line).toMatch(/groupPermissionsFor\(siteModuleIds\(\)\)/)
    expect(line).not.toMatch(/permissionsList\.groupPermissions/)
  })
})
