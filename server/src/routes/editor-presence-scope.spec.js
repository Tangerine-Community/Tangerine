/**
 * POST /editor/presence/heartbeat and /leave must refuse a user outside the group: the earliest
 * presence is the primaryGroupEditor, so a stranger heartbeating first would lock real editors out.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const fs = require('fs')
const path = require('path')
const express = require('express')
const request = require('supertest')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { permitOnGroupIf } = require('../middleware/permitted.js')
const presence = require('./editor-presence.js')

const token = createLoginJWT({ username: 'outsider', permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: 'group-own', permissions: ['can_manage_forms'] }], memberships: ['group-own'] } })
// A member who may not edit forms: presence lists form editors only (owner, 2026-11-12).
const viewerToken = createLoginJWT({ username: 'viewer', permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: 'group-own', permissions: ['can_access_data'] }], memberships: ['group-own'] } })

// The same chain express-app.js mounts; the wiring test below pins that it does.
const app = express()
app.use(express.json())
app.post('/editor/presence/heartbeat', isAuthenticated, permitOnGroupIf('can_manage_forms'), presence.heartbeat)
app.post('/editor/presence/leave', isAuthenticated, permitOnGroupIf('can_manage_forms'), presence.leave)

describe('editor presence is scoped to the caller\'s groups', () => {
  it('express-app mounts heartbeat and leave behind can_manage_forms on the group', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
    expect(src).toMatch(/app\.post\('\/editor\/presence\/heartbeat',\s*isAuthenticated,\s*permitOnGroupIf\('can_manage_forms'\),/)
    expect(src).toMatch(/app\.post\('\/editor\/presence\/leave',\s*isAuthenticated,\s*permitOnGroupIf\('can_manage_forms'\),/)
  })

  it('refuses a heartbeat into a group the caller does not belong to, and records nothing', async () => {
    const res = await request(app).post('/editor/presence/heartbeat').set('Authorization', token)
      .send({ groupId: 'group-other', formId: 'f1', tabId: 't1' })
    expect(res.status).toBe(403)
    expect(presence.primaryGroupEditor('group-other')).toBeNull()
  })

  it('admits a heartbeat into the caller\'s own group', async () => {
    const res = await request(app).post('/editor/presence/heartbeat').set('Authorization', token)
      .send({ groupId: 'group-own', formId: 'f1', tabId: 't1' })
    expect(res.status).toBe(200)
    expect(presence.primaryGroupEditor('group-own')).toEqual({ user: 'outsider', tabId: 't1' })
  })

  it('refuses a member of the group who may not edit forms', async () => {
    const res = await request(app).post('/editor/presence/heartbeat').set('Authorization', viewerToken)
      .send({ groupId: 'group-own', formId: 'f2', tabId: 'v1' })
    expect(res.status).toBe(403)
  })

  it('refuses a leave for another group', async () => {
    const res = await request(app).post('/editor/presence/leave').set('Authorization', token)
      .send({ groupId: 'group-other', formId: 'f1', tabId: 't1' })
    expect(res.status).toBe(403)
  })
})

describe('the gate and the handler read the same group', () => {
  it('a body naming the caller\'s group in `group` and another in `groupId` records nothing in the other', async () => {
    const res = await request(app).post('/editor/presence/heartbeat').set('Authorization', token)
      .send({ group: 'group-own', groupId: 'group-mismatch', formId: 'f1', tabId: 't9' })
    expect(presence.primaryGroupEditor('group-mismatch')).toBeNull()
    expect(res.status).toBe(200)
  })
})

// run-5 #18. The groups listing badges: a user sees editors only in groups she belongs to, and never the
// id of a group she does not. Super admin sees every group (owner, 2026-11-30).
describe('GET /editor/presence/groups lists only the caller\'s groups', () => {
  const listApp = express()
  listApp.get('/editor/presence/groups', isAuthenticated, presence.listGroups)
  const prevAdmin = process.env.T_USER1
  beforeAll(() => {
    process.env.T_USER1 = 'site-admin'
    presence.touch('alice', 'group-own', 'f1', 'tab-a')
    presence.touch('bob', 'group-other', 'f2', 'tab-b')
  })
  afterAll(() => {
    presence.release('alice', 'group-own', 'f1', 'tab-a')
    presence.release('bob', 'group-other', 'f2', 'tab-b')
    process.env.T_USER1 = prevAdmin
  })

  it('ADMIT: a member sees her own group and who is editing in it', async () => {
    const res = await request(listApp).get('/editor/presence/groups').set('Authorization', viewerToken)
    expect(res.status).toBe(200)
    expect(res.body.map(g => g.groupId)).toEqual(['group-own'])
    expect(res.body[0].users).toContain('alice')
  })

  it('never lists a group the caller does not belong to, nor its editors', async () => {
    const res = await request(listApp).get('/editor/presence/groups').set('Authorization', token)
    expect(JSON.stringify(res.body)).not.toMatch(/group-other|bob/)
  })

  it('ADMIT: the super admin sees every group', async () => {
    const adminToken = createLoginJWT({ username: 'site-admin', permissions: { sitewidePermissions: [], groupPermissions: [], memberships: [] } })
    const res = await request(listApp).get('/editor/presence/groups').set('Authorization', adminToken)
    expect(res.body.map(g => g.groupId).sort()).toEqual(['group-other', 'group-own'])
  })
})
