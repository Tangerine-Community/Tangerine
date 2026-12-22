/**
 * mayActOnUser compares sitewide permissions only, by design: a sitewide user editor manages
 * accounts, not groups. The group-level ceiling lives on the group route.
 */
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

const { updateUser } = require('./users.js')

const EDITOR = { name: 'editor', sitewidePermissions: ['can_edit_users', 'non_user1_user'], groupPermissions: [] }
const body = { firstName: 'F', lastName: 'L', email: 'e@example.org', password: 'Pw#123456789', confirmPassword: 'Pw#123456789', updateUserPassword: true }
const res = () => {
  const out = { code: 200 }
  return { out, status (c) { out.code = c; return this }, send (b) { out.body = b; return this } }
}
const call = async (caller, username) => {
  const r = res()
  await updateUser({ user: caller, params: { username }, body }, r)
  return r.out.code
}

beforeEach(() => {
  users.clear(); puts.length = 0
  users.set('plain', { username: 'plain', password: 'old', sitewidePermissions: [] })
  users.set('gadmin', { username: 'gadmin', password: 'old', sitewidePermissions: [], groups: [{ groupName: 'group-g', roles: ['Admin'] }] })
})

test('admit: a sitewide user editor updates a plain user with no group roles', async () => {
  expect(await call(EDITOR, 'plain')).toBe(200)
  expect(puts).toEqual([expect.objectContaining({ username: 'plain', password: 'hashed:Pw#123456789' })])
})

test('admit: a sitewide user editor sets the password of an Admin of group G without a role in G', async () => {
  expect(await call(EDITOR, 'gadmin')).toBe(200)
  expect(puts).toEqual([expect.objectContaining({ username: 'gadmin', password: 'hashed:Pw#123456789' })])
})
