import { AddRoleToGroupComponent } from './add-role-to-group/add-role-to-group.component'
import { UpdateGroupRolesComponent } from './update-group-roles/update-group-roles.component'
import { UpdateUserRoleComponent } from './update-user-role/update-user-role.component'

/**
 * The three role screens: add a role, change what a role grants, give a user roles.
 * Role writes need can_manage_group_roles; giving a user roles needs can_manage_group_users.
 * A refused or failed save must leave the admin on the screen with no success message.
 */
const GROUP = 'group-sunrise'

function harness () {
  const said: string[] = []
  const went: string[] = []
  return {
    said, went,
    errorHandler: <any>{ handleError: (m: string) => said.push(m) },
    router: <any>{ navigate: (path: string[]) => went.push(path[0]) },
    route: (params: any) => <any>{ snapshot: { paramMap: { get: (k: string) => params[k] } } },
    monitor: <any>{ start: () => ({ id: 1 }), stop () {} },
  }
}

describe('Add role screen', () => {
  function make (addNewRoleToGroup: () => Promise<any>) {
    const h = harness()
    const auth: any = { addNewRoleToGroup }
    const component = new AddRoleToGroupComponent(h.route({ groupId: GROUP }), auth, h.router, h.monitor, h.errorHandler)
    component.groupId = GROUP
    component.newRole = 'Enumerator'
    return { component, ...h }
  }

  it('ADMIT: a saved role is announced and the screen returns to Security', async () => {
    const { component, said, went } = make(async () => ({ data: 'Role Added Successfully' }))
    await component.submit()
    expect(said).toEqual(['Role Added to Group Successfully'])
    expect(went).toEqual([`groups/${GROUP}/configure/security`])
  })

  it('a refused save (403) announces no success and stays on the screen', async () => {
    const { component, said, went } = make(async () => { throw { status: 403 } })
    await component.submit()
    expect(said).toEqual([])
    expect(went).toEqual([])
  })
})

describe('Edit role screen', () => {
  function make (updateRoleInGroup: (groupId: string, role: any) => Promise<any>) {
    const h = harness()
    const sent: any[] = []
    const auth: any = { updateRoleInGroup: async (g: string, r: any) => { sent.push([g, r]); return updateRoleInGroup(g, r) } }
    const component = new UpdateGroupRolesComponent(h.route({ groupId: GROUP }), auth, h.router, h.errorHandler)
    component.groupId = GROUP
    component.role = { role: 'Enumerator', permissions: ['can_access_forms'] }
    return { component, sent, ...h }
  }

  it('ADMIT: sends the role with its new permissions, then announces and leaves', async () => {
    const { component, sent, said, went } = make(async () => ({}))
    component.onSelectChange('can_access_data', true)
    await component.submit()
    expect(sent).toEqual([[GROUP, { role: 'Enumerator', permissions: ['can_access_forms', 'can_access_data'] }]])
    expect(said).toEqual(['Role Updated Successfully'])
    expect(went).toEqual([`groups/${GROUP}/configure/security`])
  })

  it('waits for the save: no success while it is still in flight', async () => {
    let finish: () => void
    const { component, said } = make(() => new Promise<void>(resolve => { finish = resolve }))
    const saving = component.submit()
    await Promise.resolve()
    expect(said).toEqual([])
    finish()
    await saving
    expect(said).toEqual(['Role Updated Successfully'])
  })

  it('a refused save (403 for a user manager) announces no success and stays', async () => {
    const { component, said, went } = make(async () => { throw { status: 403 } })
    await component.submit()
    expect(said).toEqual([])
    expect(went).toEqual([])
  })
})

describe('Assign roles to a user screen', () => {
  function make (addUserToGroup: () => Promise<any>) {
    const h = harness()
    const auth: any = { getAllRoles: async () => [{ role: 'Admin' }, { role: 'Member' }] }
    const users: any = { getAUserByUsername: async () => ({ username: 'kim', groups: [{ groupName: GROUP, roles: ['Member'] }] }) }
    const groups: any = { addUserToGroup }
    const component = new UpdateUserRoleComponent(h.route({ groupId: GROUP, username: 'kim' }), groups, users, h.errorHandler, h.router, auth)
    return { component, ...h }
  }

  it('ADMIT: offers every role of the group, with the user\'s current roles ticked', async () => {
    const { component } = make(async () => ({}))
    await component.ngOnInit()
    expect(component.allRoles.map((r: any) => r.role)).toEqual(['Admin', 'Member'])
    expect(component.doesUserHaveRole('Member')).toBe(true)
    expect(component.doesUserHaveRole('Admin')).toBe(false)
  })

  it('ADMIT: a saved assignment is announced and the screen returns to Security', async () => {
    const { component, said, went } = make(async () => ({}))
    await component.ngOnInit()
    await component.addUserToGroup()
    expect(said).toEqual(['User Added to Group Successfully'])
    expect(went).toEqual([`groups/${GROUP}/configure/security`])
  })

  it('a refused assignment announces no success and stays', async () => {
    const { component, said, went } = make(async () => { throw { status: 403 } })
    await component.ngOnInit()
    await component.addUserToGroup()
    expect(said).toEqual(['Could not add user to group.'])
    expect(went).toEqual([])
  })
})
