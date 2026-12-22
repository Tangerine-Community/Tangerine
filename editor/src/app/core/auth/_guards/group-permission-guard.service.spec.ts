import { GroupPermissionGuard } from './group-permission-guard.service'

/**
 * The screen gate for a group route: does the caller hold the permission in this group.
 * The guard must re-fetch the group-scoped token first (localStorage holds the last group entered) and refuse if that fails.
 * Constructed directly, not through TestBed.
 */

function makeGuard (options: any = {}): any {
  const navigated: any[] = []
  const errors: string[] = []
  const refreshed: string[] = []
  // What the server would answer for the group asked about, keyed by group id.
  const grants: any = options.grants || {}
  let current: string = null

  const authenticationService: any = {
    async getUserGroupPermissionsByGroupName (groupName: string) {
      refreshed.push(groupName)
      if (options.refreshFails) { return false }
      current = groupName
      return true
    },
    doesUserHaveAPermission (groupId: string, permission: string) {
      // Mirrors the real one: it answers out of the LAST token fetched, not the group asked about.
      return ((grants[current] || []).indexOf(permission) !== -1)
    }
  }
  const router: any = { navigate: (commands: any[]) => { navigated.push(commands) } }
  const errorHandler: any = { handleError: (message: string) => { errors.push(message) } }

  const guard: any = new GroupPermissionGuard(router, authenticationService, errorHandler)
  guard.navigated = navigated
  guard.errors = errors
  guard.refreshed = refreshed
  // Seed the stale state a deep link would arrive with.
  if (options.staleGroup) { current = options.staleGroup }
  return guard
}

function route (params: any, data: any = { groupPermission: 'can_manage_group_users' }): any {
  return { params, data }
}

describe('GroupPermissionGuard — a group screen needs the permission in THAT group', () => {

  // THE ADMIT CASE FIRST. A guard that refuses everyone passes every refusal test ever written.
  it('admits a user who holds the permission in this group', async () => {
    const guard = makeGuard({ grants: { 'group-a': ['can_manage_group_users'] } })
    const allowed = await guard.canActivate(route({ groupId: 'group-a' }), { url: '/x' })
    expect(allowed).toBe(true)
    expect(guard.navigated.length).toBe(0)
    expect(guard.errors.length).toBe(0)
  })

  it('refuses a user who holds no permission in this group', async () => {
    const guard = makeGuard({ grants: { 'group-a': [] } })
    const allowed = await guard.canActivate(route({ groupId: 'group-a' }), { url: '/x' })
    expect(allowed).toBe(false)
    expect(guard.navigated.length).toBe(1)
    expect(guard.errors.length).toBe(1)
  })

  it('refuses a user who holds the permission in ANOTHER group', async () => {
    const guard = makeGuard({ grants: { 'group-b': ['can_manage_group_users'], 'group-a': [] } })
    const allowed = await guard.canActivate(route({ groupId: 'group-a' }), { url: '/x' })
    expect(allowed).toBe(false)
  })

  // The deep-link trap: arriving with another group's permissions already in localStorage.
  it('does not admit on a STALE grant left by the previous group', async () => {
    const guard = makeGuard({
      staleGroup: 'group-b',
      grants: { 'group-b': ['can_manage_group_users'], 'group-a': [] }
    })
    const allowed = await guard.canActivate(route({ groupId: 'group-a' }), { url: '/x' })
    expect(allowed).toBe(false)
    expect(guard.refreshed).toEqual(['group-a'])
  })

  it('refreshes the group-scoped token before asking, for the group in the route', async () => {
    const guard = makeGuard({ grants: { 'group-a': ['can_manage_group_users'] } })
    await guard.canActivate(route({ groupId: 'group-a' }), { url: '/x' })
    expect(guard.refreshed).toEqual(['group-a'])
  })

  it('fails closed when the permission fetch fails, even on a stale grant', async () => {
    const guard = makeGuard({
      refreshFails: true,
      staleGroup: 'group-a',
      grants: { 'group-a': ['can_manage_group_users'] }
    })
    const allowed = await guard.canActivate(route({ groupId: 'group-a' }), { url: '/x' })
    expect(allowed).toBe(false)
  })

  it('reads the group from :groupName when the route spells it that way', async () => {
    const guard = makeGuard({ grants: { 'group-a': ['can_manage_group_users'] } })
    const allowed = await guard.canActivate(route({ groupName: 'group-a' }), { url: '/x' })
    expect(allowed).toBe(true)
  })

  it('refuses when the route names no group', async () => {
    const guard = makeGuard({ grants: { 'group-a': ['can_manage_group_users'] } })
    const allowed = await guard.canActivate(route({}), { url: '/x' })
    expect(allowed).toBe(false)
    expect(guard.refreshed.length).toBe(0)
  })

  // A route that forgets `data.groupPermission` must not become an open door.
  it('refuses when the route declares no permission', async () => {
    const guard = makeGuard({ grants: { 'group-a': ['can_manage_group_users'] } })
    const allowed = await guard.canActivate(route({ groupId: 'group-a' }, {}), { url: '/x' })
    expect(allowed).toBe(false)
    expect(guard.refreshed.length).toBe(0)
  })

})
