/**
 * One membership rule: a caller belongs to a group when they are the site super-admin or the group is in
 * their `memberships` or `groupPermissions` claim. Every gate and handler that asks "is this caller in the group" gets the same
 * answer for the same caller, whichever group their session is scoped to.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
const {
  belongsToGroup, permitOnGroupIf, permitOnGroupIfAll, permitOnGroupIfEither, isGroupMember
} = require('./permitted.js')

function run (middleware, req) {
  return new Promise((resolve) => {
    const res = {
      statusCode: null,
      status (code) { this.statusCode = code; return this },
      send () { resolve({ passed: false, status: this.statusCode }) }
    }
    middleware(req, res, () => resolve({ passed: true, status: 200 }))
  })
}
const req = (user, groupId) => ({ url: '/x', user, params: { groupId }, body: {}, query: {} })

// The claim shapes auth.js mints: memberships lists every group, groupPermissions only the session's group.
const USERS = {
  superAdmin: { name: 'user1', isSuperAdmin: true, memberships: [], groupPermissions: [] },
  sessionInA: { name: 'amina', memberships: ['group-A', 'group-B'], groupPermissions: [{ groupName: 'group-A', permissions: ['can_access_data'] }] },
  sitewideOnly: { name: 'amina', memberships: ['group-A', 'group-B'], groupPermissions: [] },
  limitedRoleInB: { name: 'juma', memberships: ['group-B'], groupPermissions: [{ groupName: 'group-B', permissions: ['can_access_data'] }] },
  nonMember: { name: 'zuri', memberships: ['group-C'], groupPermissions: [{ groupName: 'group-C', permissions: ['can_access_data'] }] },
  noClaims: { name: 'old' },
  tokenWithoutMemberships: { groupPermissions: [{ groupName: 'group-B', permissions: ['can_access_data'] }] }
}
const MEMBER_OF_B = { superAdmin: true, sessionInA: true, sitewideOnly: true, limitedRoleInB: true, nonMember: false, noClaims: false, tokenWithoutMemberships: true }

describe('one membership rule, for every caller shape', () => {
  for (const [who, expected] of Object.entries(MEMBER_OF_B)) {
    it(`${who}: isGroupMember and belongsToGroup both answer ${expected} for group-B`, async () => {
      expect(isGroupMember(USERS[who], 'group-B')).toBe(expected)
      expect((await run(belongsToGroup, req(USERS[who], 'group-B'))).passed).toBe(expected)
      expect((await run(permitOnGroupIfAll([]), req(USERS[who], 'group-B'))).passed).toBe(expected)
    })
  }

  it('no group is never a membership, even for a caller with empty claims', () => {
    expect(isGroupMember(USERS.sitewideOnly, undefined)).toBe(false)
    expect(isGroupMember(USERS.noClaims, undefined)).toBe(false)
    expect(isGroupMember({ name: 'x', memberships: [undefined] }, undefined)).toBe(false)
  })
})

describe('permission gates on top of the membership rule', () => {
  it('ADMIT: a limited role passes on the permission it holds, in its own group', async () => {
    expect((await run(permitOnGroupIf('can_access_data'), req(USERS.limitedRoleInB, 'group-B'))).passed).toBe(true)
    expect((await run(permitOnGroupIfAll(['can_access_data']), req(USERS.limitedRoleInB, 'group-B'))).passed).toBe(true)
    expect((await run(permitOnGroupIfEither(['can_manage_forms', 'can_access_data']), req(USERS.limitedRoleInB, 'group-B'))).passed).toBe(true)
  })

  it('a limited role is refused a permission its role does not hold', async () => {
    expect(await run(permitOnGroupIf('can_manage_forms'), req(USERS.limitedRoleInB, 'group-B'))).toEqual({ passed: false, status: 403 })
    expect(await run(permitOnGroupIfAll(['can_access_data', 'can_manage_forms']), req(USERS.limitedRoleInB, 'group-B'))).toEqual({ passed: false, status: 403 })
  })

  it('a member of B whose session is scoped to A is refused B permissions, though still a member of B', async () => {
    expect(await run(permitOnGroupIf('can_access_data'), req(USERS.sessionInA, 'group-B'))).toEqual({ passed: false, status: 403 })
    expect((await run(belongsToGroup, req(USERS.sessionInA, 'group-B'))).passed).toBe(true)
  })

  it('ADMIT: the super-admin passes every permission gate on any group', async () => {
    expect((await run(permitOnGroupIf('can_manage_forms'), req(USERS.superAdmin, 'group-Z'))).passed).toBe(true)
    expect((await run(permitOnGroupIfAll(['can_manage_forms']), req(USERS.superAdmin, 'group-Z'))).passed).toBe(true)
    expect((await run(permitOnGroupIfEither(['can_manage_forms']), req(USERS.superAdmin, 'group-Z'))).passed).toBe(true)
  })
})
