/**
 * The group-scoping gates. isAuthenticated only proves the JWT is valid; these are what actually bind a
 * request to the group in its URL. belongsToGroup = membership (any role); permitOnGroupIf = membership
 * AND a specific permission. A user carrying a token for group A must be refused on group B.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
const {
  belongsToGroup, permitOnGroupIf, permitOnGroupIfAll, holdsGroupPermission, isGroupMember
} = require('./permitted.js')

// Minimal req/res doubles. res records the status; next() records that the gate let the request through.
function run (middleware, req) {
  return new Promise((resolve) => {
    let nexted = false
    const res = {
      statusCode: null,
      status (code) { this.statusCode = code; return this },
      send () { resolve({ passed: false, status: this.statusCode }) },
    }
    middleware(req, res, () => { nexted = true; resolve({ passed: true, status: 200 }) })
    if (nexted) return
  })
}

const memberOfA = { name: 'alice', groupPermissions: [{ groupName: 'group-A', permissions: ['can_access_media'] }] }
const adminOfA = { name: 'boss', groupPermissions: [{ groupName: 'group-A', permissions: ['can_access_media', 'can_manage_media'] }] }

describe('belongsToGroup', () => {
  it('passes a member of the target group', async () => {
    const r = await run(belongsToGroup, { url: '/x', user: memberOfA, params: { groupId: 'group-A' }, body: {}, query: {} })
    expect(r.passed).toBe(true)
  })
  it('403s a user whose token is for a DIFFERENT group (the cross-group hole)', async () => {
    const r = await run(belongsToGroup, { url: '/x', user: memberOfA, params: { groupId: 'group-B' }, body: {}, query: {} })
    expect(r).toEqual({ passed: false, status: 403 })
  })
  it('403s when no group can be resolved from the request', async () => {
    const r = await run(belongsToGroup, { url: '/x', user: memberOfA, params: {}, body: {}, query: {} })
    expect(r).toEqual({ passed: false, status: 403 })
  })
  it('passes the site super-admin (isSuperAdmin) on any group despite empty groupPermissions', async () => {
    const superAdmin = { name: 'user1', isSuperAdmin: true, groupPermissions: [] }
    const r = await run(belongsToGroup, { url: '/x', user: superAdmin, params: { groupId: 'group-B' }, body: {}, query: {} })
    expect(r.passed).toBe(true)
  })
  it('resolves the group from params, body or query', async () => {
    expect((await run(belongsToGroup, { url: '/x', user: memberOfA, params: {}, body: { groupId: 'group-A' }, query: {} })).passed).toBe(true)
    expect((await run(belongsToGroup, { url: '/x', user: memberOfA, params: {}, body: {}, query: { groupId: 'group-A' } })).passed).toBe(true)
  })
})

describe('permitOnGroupIf', () => {
  it('passes a member of the target group who HAS the permission', async () => {
    const r = await run(permitOnGroupIf('can_manage_media'), { url: '/x', user: adminOfA, params: { groupId: 'group-A' }, body: {}, query: {} })
    expect(r.passed).toBe(true)
  })
  it('403s a member of the group who LACKS the permission', async () => {
    const r = await run(permitOnGroupIf('can_manage_media'), { url: '/x', user: memberOfA, params: { groupId: 'group-A' }, body: {}, query: {} })
    expect(r).toEqual({ passed: false, status: 403 })
  })
  it('403s a user who has the permission but only in a DIFFERENT group', async () => {
    const r = await run(permitOnGroupIf('can_manage_media'), { url: '/x', user: adminOfA, params: { groupId: 'group-B' }, body: {}, query: {} })
    expect(r).toEqual({ passed: false, status: 403 })
  })
  it('passes the site super-admin (isSuperAdmin) without any group permission', async () => {
    const superAdmin = { name: 'user1', isSuperAdmin: true, groupPermissions: [] }
    const r = await run(permitOnGroupIf('can_manage_media'), { url: '/x', user: superAdmin, params: { groupId: 'group-B' }, body: {}, query: {} })
    expect(r.passed).toBe(true)
  })
})

/**
 * The one authorization test every gate above is expressed in terms of; a second, looser spelling
 * would be an unnoticed bypass, since only the refusals differ.
 */
describe('holdsGroupPermission', () => {
  it('true for a member of the group who holds the permission', () => {
    expect(holdsGroupPermission(adminOfA, 'group-A', 'can_manage_media')).toBe(true)
  })
  it('false for a member of the group who does NOT hold it', () => {
    expect(holdsGroupPermission(memberOfA, 'group-A', 'can_manage_media')).toBe(false)
  })
  it('false when the permission is held in a DIFFERENT group', () => {
    expect(holdsGroupPermission(adminOfA, 'group-B', 'can_manage_media')).toBe(false)
  })
  it('matches the group name EXACTLY -- no prefix, no case folding', () => {
    // A loose match here would hand group-A's rights to group-A2.
    expect(holdsGroupPermission(adminOfA, 'group-A2', 'can_manage_media')).toBe(false)
    expect(holdsGroupPermission(adminOfA, 'GROUP-A', 'can_manage_media')).toBe(false)
    expect(holdsGroupPermission(adminOfA, 'group-', 'can_manage_media')).toBe(false)
  })
  it('true for the site super-admin, who carries no group permissions at all', () => {
    expect(holdsGroupPermission({ name: 'user1', isSuperAdmin: true, groupPermissions: [] }, 'group-B', 'anything'))
      .toBe(true)
  })
  it('false, never a throw, for a missing user or a malformed token', () => {
    // It is called from a route handler, where a throw would become a 500 on a request that should simply
    // not be permitted the optional act.
    expect(holdsGroupPermission(undefined, 'group-A', 'can_manage_media')).toBe(false)
    expect(holdsGroupPermission({}, 'group-A', 'can_manage_media')).toBe(false)
    expect(holdsGroupPermission({ groupPermissions: [{ groupName: 'group-A' }] }, 'group-A', 'x')).toBe(false)
  })
})

describe('isGroupMember', () => {
  it('is what stops an EMPTY permission list from being a way in', async () => {
    // `every` over an empty list is vacuously true, so a gate expressed only as "holds every permission"
    // would admit a non-member. No call site passes an empty list today; this is the guard for the day one
    // does.
    expect(isGroupMember(memberOfA, 'group-A')).toBe(true)
    expect(isGroupMember(memberOfA, 'group-B')).toBe(false)
    const r = await run(permitOnGroupIfAll([]), { url: '/x', user: memberOfA, params: { groupId: 'group-B' }, body: {}, query: {} })
    expect(r).toEqual({ passed: false, status: 403 })
  })
  it('lets the site super-admin through with no group permissions', () => {
    expect(isGroupMember({ isSuperAdmin: true, groupPermissions: [] }, 'group-Z')).toBe(true)
  })
})
