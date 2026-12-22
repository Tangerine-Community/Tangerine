/**
 * Who may read a group's roles (`/rolesByGroupId/:groupId/roles` and `.../role/:role`).
 * Either `can_manage_group_roles` or `can_manage_group_users` opens them; plain membership does not.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
const fs = require('fs')
const path = require('path')
const request = require('supertest')
const express = require('express')
const { createLoginJWT } = require('./auth-utils')
const isAuthenticated = require('./middleware/is-authenticated.js')
const { permitOnGroupIfEither } = require('./middleware/permitted.js')

const GROUP = 'group-sunrise'
const ROLE_READERS = ['can_manage_group_roles', 'can_manage_group_users']

const token = (username, groupName, permissions) => createLoginJWT({
  username, permissions: { sitewidePermissions: [], groupPermissions: [{ groupName, permissions }] }
})

const app = express()
const reached = (req, res) => res.send({ data: [] })
app.get('/rolesByGroupId/:groupId/role/:role', isAuthenticated, permitOnGroupIfEither(ROLE_READERS), reached)
app.get('/rolesByGroupId/:groupId/roles', isAuthenticated, permitOnGroupIfEither(ROLE_READERS), reached)

for (const url of [`/rolesByGroupId/${GROUP}/roles`, `/rolesByGroupId/${GROUP}/role/Admin`]) {
  describe(`GET ${url}`, () => {
    it('ADMIT: a role manager', async () => {
      const res = await request(app).get(url).set('Authorization', token('a', GROUP, ['can_manage_group_roles']))
      expect(res.status).toBe(200)
    })
    it('ADMIT: a user manager, who picks a role when adding a user', async () => {
      const res = await request(app).get(url).set('Authorization', token('b', GROUP, ['can_manage_group_users']))
      expect(res.status).toBe(200)
    })
    it('refuses an ordinary member of the group', async () => {
      const res = await request(app).get(url).set('Authorization', token('c', GROUP, ['can_access_forms', 'can_access_data']))
      expect(res.status).toBe(403)
    })
    it('refuses a role manager of a different group', async () => {
      const res = await request(app).get(url).set('Authorization', token('d', 'group-harbour', ['can_manage_group_roles']))
      expect(res.status).toBe(403)
    })
  })
}

describe('express-app.js wiring', () => {
  const src = fs.readFileSync(path.join(__dirname, 'express-app.js'), 'utf8')
  const gate = "isAuthenticated, permitOnGroupIfEither\\(\\['can_manage_group_roles', 'can_manage_group_users'\\]\\)"
  it('gates the single-role read on role or user management', () => {
    expect(src).toMatch(new RegExp(`app\\.get\\('/rolesByGroupId/:groupId/role/:role', ${gate}, findRoleByName\\)`))
  })
  it('gates the role list on role or user management', () => {
    expect(src).toMatch(new RegExp(`app\\.get\\('/rolesByGroupId/:groupId/roles', ${gate}, getAllRoles\\)`))
  })
})
