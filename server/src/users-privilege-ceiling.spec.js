/**
 * Update, delete and restore under `can_edit_users` must compare the caller with the target: a caller may act on a target only if
 * every sitewide permission the target holds is one the caller holds too; T_USER1 is touched only by T_USER1.
 */
process.env.T_USER1 = 'user1'
const users = new Map()
const puts = []
jest.mock('./auth.js', () => ({
  doesUserExist: jest.fn(async () => true),
  hashPassword: jest.fn(async (p) => 'hashed:' + p),
  USERS_DB: { put: jest.fn(async (doc) => { puts.push(doc); return { ok: true } }) },
  isSuperAdmin: jest.fn(async (name) => name === 'user1'),
  findUserByUsername: jest.fn(async (name) => users.has(name) ? { ...users.get(name) } : null),
  areCredentialsValid: jest.fn(async () => true)
}))
jest.mock('./password-policy.js', () => ({ validatePassword: () => ({ ok: true }) }))

const { updateUser, deleteUser, restoreUser } = require('./users.js')

const EDITOR = { name: 'editor', sitewidePermissions: ['can_edit_users', 'non_user1_user'] }
const SUPER = { name: 'user1', sitewidePermissions: [] }
const seed = () => {
  users.clear()
  users.set('peer', { username: 'peer', password: 'old', sitewidePermissions: ['can_edit_users'] })
  users.set('plain', { username: 'plain', password: 'old', sitewidePermissions: [] })
  users.set('higher', { username: 'higher', password: 'old', sitewidePermissions: ['can_manage_users_site_wide_permissions'] })
  users.set('user1', { username: 'user1', password: 'old' })
}
const res = () => {
  const out = { code: 200 }
  return { out, status (c) { out.code = c; return this }, send (b) { out.body = b; return this } }
}
const body = { firstName: 'F', lastName: 'L', email: 'e@example.org', password: 'Pw#123456789', confirmPassword: 'Pw#123456789', updateUserPassword: true }
const call = async (handler, caller, username) => {
  const r = res()
  await handler({ user: caller, params: { username }, body }, r)
  return r.out.code
}
const HANDLERS = [['updateUser', updateUser], ['deleteUser', deleteUser], ['restoreUser', restoreUser]]

beforeEach(() => { seed(); puts.length = 0 })

describe.each(HANDLERS)('%s respects the privilege ceiling (#10)', (name, handler) => {
  test('admit: a user editor acts on a user with no more than they hold', async () => {
    expect(await call(handler, EDITOR, 'plain')).toBe(200)
    expect(await call(handler, EDITOR, 'peer')).toBe(200)
    expect(puts.length).toBe(2)
  })
  test('refuses a target holding a permission the caller lacks', async () => {
    expect(await call(handler, EDITOR, 'higher')).toBe(403)
    expect(puts).toEqual([])
  })
  test('refuses T_USER1 to anyone but T_USER1', async () => {
    expect(await call(handler, EDITOR, 'user1')).toBe(403)
    expect(puts).toEqual([])
  })
  test('admit: T_USER1 acts on anyone', async () => {
    expect(await call(handler, SUPER, 'higher')).toBe(200)
    expect(puts.length).toBe(1)
  })
})
