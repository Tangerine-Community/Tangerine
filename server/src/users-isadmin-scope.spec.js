/**
 * GET /users/isAdminUser/:username answers only for your own username, a user editor, or the groups the
 * caller manages; else 403. Real HTTP through supertest with the real isAuthenticated; only auth.js is faked.
 */
process.env.T_USER1 = 'user1'
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
jest.mock('./auth.js', () => ({
  doesUserExist: jest.fn(async () => true),
  hashPassword: jest.fn(async (p) => p),
  USERS_DB: { put: jest.fn() },
  isSuperAdmin: jest.fn(async (name) => name === 'user1'),
  findUserByUsername: jest.fn(async (name) => name === 'alice'
    ? { username: 'alice', groups: [{ groupName: 'group-a', roles: ['Admin'] }, { groupName: 'group-b', roles: ['Admin'] }] }
    : { username: name, groups: [] }),
  areCredentialsValid: jest.fn(async () => true)
}))

const request = require('supertest')
const express = require('express')
const { createLoginJWT } = require('./auth-utils')
const isAuthenticated = require('./middleware/is-authenticated.js')
const { isUserAnAdminUser } = require('./users.js')

const app = express()
app.get('/users/isAdminUser/:username', isAuthenticated, isUserAnAdminUser)

const token = (username, permissions) => createLoginJWT({ username, permissions })
const ask = (tok, who) => request(app).get(`/users/isAdminUser/${who}`).set('Authorization', tok)
const names = (res) => res.body.data.map(g => g.attributes.name)

test('refuses a session with no permissions asking about another user', async () => {
  const res = await ask(token('ABC123', { groupPermissions: [], sitewidePermissions: [] }), 'alice')
  expect(res.status).toBe(403)
  expect(JSON.stringify(res.body)).not.toContain('group-a')
})

test('refuses the same session asking about T_USER1 (the whole-site inventory)', async () => {
  const res = await ask(token('ABC123', { groupPermissions: [], sitewidePermissions: [] }), 'user1')
  expect(res.status).toBe(403)
})

test('admit: a user asking about themself gets their admin groups', async () => {
  const res = await ask(token('alice', { groupPermissions: [], sitewidePermissions: [] }), 'alice')
  expect(res.status).toBe(200)
  expect(names(res)).toEqual(['group-a', 'group-b'])
})

test('admit: a user editor gets the target\'s admin groups', async () => {
  const res = await ask(token('editor', { groupPermissions: [], sitewidePermissions: ['can_edit_users'] }), 'alice')
  expect(res.status).toBe(200)
  expect(names(res)).toEqual(['group-a', 'group-b'])
})

test('admit: a group manager sees only the groups they manage', async () => {
  const res = await ask(token('mgr', { groupPermissions: [{ groupName: 'group-a', permissions: ['can_manage_group_users'] }], sitewidePermissions: [] }), 'alice')
  expect(res.status).toBe(200)
  expect(names(res)).toEqual(['group-a'])
})
