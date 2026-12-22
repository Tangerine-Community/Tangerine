/**
 * Membership and permission end to end with the tokens the server mints: login, scope the session to a
 * group, then the group gates. Callers: T_USER1, a new one-permission role, a two-group member, a stranger.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const bcrypt = require('bcryptjs')
const HASH = bcrypt.hashSync('pw', 4)
const ALL = ['can_access_data', 'can_manage_forms', 'can_manage_group_users']
const GROUPS = {
  'group-A': { _id: 'group-A', roles: [{ role: 'Admin', permissions: ALL }] },
  'group-B': { _id: 'group-B', roles: [{ role: 'Admin', permissions: ALL }, { role: 'DataViewer', permissions: ['can_access_data'] }] },
  'group-C': { _id: 'group-C', roles: [{ role: 'Admin', permissions: ALL }] }
}
const USERS = [
  { username: 'juma', password: HASH, groups: [{ groupName: 'group-B', roles: ['DataViewer'] }] },
  { username: 'amina', password: HASH, groups: [{ groupName: 'group-A', roles: ['Admin'] }, { groupName: 'group-B', roles: ['DataViewer'] }] },
  { username: 'zuri', password: HASH, groups: [{ groupName: 'group-C', roles: ['Admin'] }] }
]
jest.mock('./db.js', () => function FakeDB (name) {
  this.find = async ({ selector }) => ({ docs: name === 'users' ? USERS.filter(u => u.username === selector.username) : [] })
  this.get = async (id) => { if (name === 'groups' && GROUPS[id]) { return GROUPS[id] } throw Object.assign(new Error('not_found'), { status: 404 }) }
  this.createIndex = async () => ({})
})

process.env.T_USER1 = 'user1'
process.env.T_USER1_PASSWORD = 'pw'

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { login, getUserGroupPermissionsByGroupName } = require('./auth.js')
const isAuthenticated = require('./middleware/is-authenticated.js')
const { belongsToGroup, permitOnGroupIf, permitOnGroupIfAll, permitOnGroupIfEither } = require('./middleware/permitted.js')

const app = express()
app.use(express.json())
app.use(cookieParser())
app.post('/login', login)
app.get('/users/groupPermissionsByGroupName/:groupName', isAuthenticated, getUserGroupPermissionsByGroupName)
const ok = (req, res) => res.send({ ok: true })
app.get('/g/:groupId/member', isAuthenticated, belongsToGroup, ok)
app.get('/g/:groupId/data', isAuthenticated, permitOnGroupIf('can_access_data'), ok)
app.get('/g/:groupId/forms', isAuthenticated, permitOnGroupIf('can_manage_forms'), ok)
app.get('/g/:groupId/all', isAuthenticated, permitOnGroupIfAll(['can_access_data', 'can_manage_forms']), ok)
app.get('/g/:groupId/either', isAuthenticated, permitOnGroupIfEither(['can_manage_forms', 'can_access_data']), ok)

async function session (username, scopedTo) {
  const res = await request(app).post('/login').send({ username, password: 'pw' })
  expect(res.status).toBe(200)
  if (!scopedTo) { return res.body.data.token }
  const scoped = await request(app).get(`/users/groupPermissionsByGroupName/${scopedTo}`).set('Authorization', res.body.data.token)
  expect(scoped.status).toBe(200)
  return scoped.body.data.token
}
const status = async (token, path) => (await request(app).get(path).set('Authorization', token)).status

// [user, session scoped to, group asked about, member, data, forms, all, either]
const MATRIX = [
  ['user1', 'group-A', 'group-C', 200, 200, 200, 200, 200],
  ['user1', null, 'group-B', 200, 200, 200, 200, 200],
  ['juma', 'group-B', 'group-B', 200, 200, 403, 403, 200],
  ['juma', null, 'group-B', 200, 403, 403, 403, 403],
  ['juma', 'group-B', 'group-A', 403, 403, 403, 403, 403],
  ['amina', 'group-A', 'group-A', 200, 200, 200, 200, 200],
  ['amina', 'group-A', 'group-B', 200, 403, 403, 403, 403],
  ['amina', 'group-B', 'group-B', 200, 200, 403, 403, 200],
  ['amina', 'group-B', 'group-A', 200, 403, 403, 403, 403],
  ['zuri', 'group-C', 'group-B', 403, 403, 403, 403, 403],
  ['zuri', 'group-B', 'group-B', 403, 403, 403, 403, 403]
]

describe('membership and permission with real login tokens', () => {
  for (const [user, scope, group, member, data, forms, all, either] of MATRIX) {
    it(`${user}, session ${scope || 'unscoped'}, on ${group}: member ${member}, data ${data}, forms ${forms}, all ${all}, either ${either}`, async () => {
      const token = await session(user, scope)
      expect({
        member: await status(token, `/g/${group}/member`),
        data: await status(token, `/g/${group}/data`),
        forms: await status(token, `/g/${group}/forms`),
        all: await status(token, `/g/${group}/all`),
        either: await status(token, `/g/${group}/either`)
      }).toEqual({ member, data, forms, all, either })
    })
  }

  it('a wrong password mints nothing', async () => {
    expect((await request(app).post('/login').send({ username: 'juma', password: 'nope' })).status).toBe(401)
  })
})
