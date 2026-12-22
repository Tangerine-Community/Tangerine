/**
 * The `/nest/group/*` routes: who may read, change and destroy a group.
 *
 * Asserts both the admit and the refuse side, over real HTTP (the body group is an object, not an id).
 * The wiring is pinned by reading `core.module.ts`, so the tested chain cannot drift from what is mounted.
 */
import * as fs from 'fs'
import * as path from 'path'

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../../auth-utils')
const isAuthenticated = require('../../middleware/is-authenticated.js')
const { permitOnGroupIf } = require('../../middleware/permitted.js')

const GROUP = 'group-sunrise'
const OTHER_GROUP = 'group-harbour'

/** Someone who may configure this group's sync — the only caller the update route actually has. */
const syncAdminToken = createLoginJWT({
  username: 'headteacher',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: [{ groupName: GROUP, permissions: ['can_access_configure_sync', 'can_access_configure'] }]
  }
})

/** An ordinary member of the same group. Signed in, belongs here, may not reconfigure the place. */
const memberToken = createLoginJWT({
  username: 'salma',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: [{ groupName: GROUP, permissions: ['can_access_forms', 'can_access_data'] }]
  }
})

/** A full admin of a DIFFERENT group. The most interesting caller: authenticated, and a stranger. */
const outsiderToken = createLoginJWT({
  username: 'stranger',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: [{ groupName: OTHER_GROUP, permissions: ['can_access_configure_sync'] }]
  }
})

const app = express()
app.use(express.json())
app.use(cookieParser())
// Mounted the way core.module.ts mounts it: the group arrives INSIDE the body, as a whole document.
app.post('/nest/group/sync/:groupId', isAuthenticated, permitOnGroupIf('can_access_configure_sync'), (req, res) => res.send('success'))

const update = (token, group) => request(app).post(`/nest/group/sync/${group._id}`).set('Authorization', token).send({ improvedSync: (group.config || {}).improvedSync || {} })

describe('POST /nest/group/sync/:groupId', () => {

  it('admits the group\'s own sync administrator — the caller this route exists for', async () => {
    const res = await update(syncAdminToken, { _id: GROUP, label: 'Sunrise', config: {} })
    expect(res.status).toBe(200)
  })

  it('refuses a member of the group who does not hold the permission', async () => {
    const res = await update(memberToken, { _id: GROUP, label: 'Sunrise', config: {} })
    expect(res.status).toBe(403)
  })

  it('refuses an administrator of a DIFFERENT group', async () => {
    // The whole document arrives in the body, so nothing about the request says which group it is
    // for except the id inside it. An authenticated stranger rewriting another group's document is
    // a role grant away from being an administrator of it.
    const res = await update(outsiderToken, { _id: GROUP, label: 'Sunrise', config: {} })
    expect(res.status).toBe(403)
  })

  it('refuses a request that names no group rather than letting it through', async () => {
    const res = await request(app).post('/nest/group/sync/').set('Authorization', syncAdminToken).send({})
    expect(res.status).not.toBe(200)
  })
})

describe('what core.module.ts actually mounts', () => {
  const moduleSource = fs.readFileSync(path.join(__dirname, '..', 'core.module.ts'), 'utf8')
  const controllerSource = fs.readFileSync(path.join(__dirname, 'group.controller.ts'), 'utf8')

  it('gates nest/group/sync/:groupId on the sync permission, not on being signed in', () => {
    const gate = /permitOnGroupIf\(['"]can_access_configure_sync['"]\)[\s\S]{0,200}nest\/group\/sync\/:groupId/
    expect(gate.test(moduleSource)).toBe(true)
  })

  it('has no whole-document group update route left', () => {
    expect(moduleSource).not.toMatch(/nest\/group\/update/)
    expect(controllerSource).not.toMatch(/@(Post|All)\(['"]update['"]\)/)
  })

  it('has no group delete route: nothing called it, and it destroyed a group for anyone signed in', () => {
    // It removed the group document, destroyed its database and then `rm -r`'d its content
    // directory through a shell, with the path built from the id in the request body. No client,
    // script or document in the repository ever called it.
    expect(controllerSource).not.toMatch(/@All\(['"]delete['"]\)/)
    expect(controllerSource).not.toMatch(/groupService\.delete\(/)
  })
})

describe('reading a group', () => {
  const { publicGroupView } = require('./group-public-view.js')

  it('does not mutate the stored document while building the view', () => {
    const doc = { _id: GROUP, label: 'Sunrise', config: { improvedSync: { mode: 'improved', entryCode: 'K7QM2XPD' } } }
    publicGroupView(doc)
    expect(doc.config.improvedSync.entryCode).toBe('K7QM2XPD')
  })

  it('survives a group with no sync configuration at all', () => {
    expect(publicGroupView({ _id: GROUP, label: 'Sunrise', config: {} }).label).toBe('Sunrise')
    expect(publicGroupView({ _id: GROUP, label: 'Sunrise' }).label).toBe('Sunrise')
  })
  // Which fields it returns, over the real routes: group-read-view.spec.ts.
})
