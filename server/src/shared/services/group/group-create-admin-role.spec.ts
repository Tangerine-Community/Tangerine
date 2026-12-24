/** The Admin role of a new group can open the dashboard, but does not manage the group's roles. */
jest.mock('../../../security/validate-doc-update.js', () => ({ installGuard: jest.fn(async () => 'created') }))
jest.mock('src/create-group-database', () => jest.fn(async () => {}))

import { GroupService } from './group.service'

describe('GroupService.create Admin role', () => {
  let roles: any[]

  beforeAll(async () => {
    process.env.T_MODULES = "['csv']"
    const s = Object.create(GroupService.prototype) as any
    s.configService = { config: async () => ({}) }
    // Stop once the group doc is handed to the database.
    s.groupsDb = { put: async (group: any) => { roles = group.roles; throw new Error('stop') } }
    await expect(s.create('A', undefined, 'user1')).rejects.toThrow('stop')
  })

  const permissionsOf = (name: string) => roles.find(role => role.role === name).permissions

  it('has can_access_dashboard', () => {
    expect(permissionsOf('Admin')).toContain('can_access_dashboard')
  })

  it('does not have can_manage_group_roles', () => {
    expect(permissionsOf('Admin')).not.toContain('can_manage_group_roles')
  })

  it('leaves the Member role without can_access_dashboard', () => {
    expect(permissionsOf('Member')).not.toContain('can_access_dashboard')
  })
})
