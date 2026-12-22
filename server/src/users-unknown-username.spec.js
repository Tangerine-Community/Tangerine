/**
 * getGroupsByUser for a username with no account returns no groups, not a TypeError (callers: GET /groups/:username,
 * GET /groups, isAdminUser). Real HTTP through supertest with the real isAuthenticated; only auth.js is faked.
 */
process.env.T_USER1 = 'user1'
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
jest.mock('./auth.js', () => ({
  doesUserExist: jest.fn(async () => true),
  hashPassword: jest.fn(async (p) => p),
  USERS_DB: { put: jest.fn() },
  isSuperAdmin: jest.fn(async (name) => name === 'user1'),
  // The real one returns result.docs[0] -- undefined when no account has that username.
  findUserByUsername: jest.fn(async (name) => name === 'alice'
    ? { username: 'alice', groups: [{ groupName: 'group-a', roles: ['Admin'] }] }
    : undefined),
  areCredentialsValid: jest.fn(async () => true)
}))

const request = require('supertest')
const express = require('express')
const { createLoginJWT } = require('./auth-utils')
const isAuthenticated = require('./middleware/is-authenticated.js')
const { getUserGroupsRoute, getGroupsByUser } = require('./users.js')

const app = express()
app.get('/groups/:username', isAuthenticated, getUserGroupsRoute)

const token = (username, permissions) => createLoginJWT({ username, permissions })
const userEditor = token('editor', { groupPermissions: [], sitewidePermissions: ['can_edit_users'] })
const nobody = token('ABC123', { groupPermissions: [], sitewidePermissions: [] })
const ask = (tok, who) => request(app).get(`/groups/${who}`).set('Authorization', tok)

test('a username with no account has no groups -- 200 [], not a 500', async () => {
  const res = await ask(userEditor, 'no-such-user')
  expect(res.status).toBe(200)
  expect(res.body).toEqual([])
})

test('a session whose account was deleted asking for its own groups gets [], not a 500', async () => {
  const res = await ask(token('deleted-user', { groupPermissions: [], sitewidePermissions: [] }), 'deleted-user')
  expect(res.status).toBe(200)
  expect(res.body).toEqual([])
})

test('getGroupsByUser resolves [] for an unknown username', async () => {
  await expect(getGroupsByUser('no-such-user')).resolves.toEqual([])
})

test('admit: a user editor still gets a real user\'s groups', async () => {
  const res = await ask(userEditor, 'alice')
  expect(res.status).toBe(200)
  expect(res.body.map(g => g.attributes.name)).toEqual(['group-a'])
})

test('still refused: a session with no permissions asking about another user', async () => {
  const res = await ask(nobody, 'no-such-user')
  expect(res.status).toBe(403)
})
