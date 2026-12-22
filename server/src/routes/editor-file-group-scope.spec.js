/**
 * The group the editor save/delete gate authorizes must be the group the handler writes to: the gate
 * records it on `req.authorizedGroupId` and both handlers use that, never `body.groupId` / `query.groupId`.
 * Harness mirrors editor-file-containment.spec.js; the author holds `can_manage_forms` on `group-mine` only.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const writes = []
const removes = []
jest.mock('fs-extra', () => ({
  outputFile: jest.fn(async (p, contents) => { writes.push({ path: p, contents }) }),
  remove: jest.fn(async (p) => { removes.push(p) }),
  stat: jest.fn(async () => { throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }) })
}))

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { permitOnGroupIf } = require('../middleware/permitted.js')
const { permissionsList } = require('../permissions-list.js')

const MINE = 'group-mine'
const VICTIM = 'group-victim'

// The author administers group-mine ONLY. They have NO membership entry for group-victim.
const token = createLoginJWT({
  username: 'author',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: [{ groupName: MINE, permissions: [...permissionsList.groupPermissions] }]
  }
})

const app = express()
app.use(express.json())
app.use(cookieParser())
app.post('/editor/file/save', isAuthenticated, permitOnGroupIf('can_manage_forms'), require('./editor-file-save.js'))
app.delete('/editor/file/save', isAuthenticated, permitOnGroupIf('can_manage_forms'), require('./editor-file-delete.js'))

const save = (body) => request(app).post('/editor/file/save').set('Authorization', token).send(body)

beforeEach(() => {
  writes.length = 0
  removes.length = 0
  require('./editor-presence.js').__resetForTests && require('./editor-presence.js').__resetForTests()
})

const touchedVictim = () => writes.some(w => w.path.includes(VICTIM)) || removes.some(p => p.includes(VICTIM))

describe('the write lands in the group the gate authorized, not a second field', () => {

  it('SAVE: body.group satisfies the gate but body.groupId must not steer the write to another group', async () => {
    const res = await save({
      group: MINE,          // satisfies permitOnGroupIf — author administers group-mine
      groupId: VICTIM,      // where the OLD handler wrote
      filePath: './form-1/form.html',
      fileContents: '{"pwned":true}'
    })
    // Either refused, or written into group-mine — never group-victim.
    expect(touchedVictim()).toBe(false)
    if (res.status === 200) {
      expect(writes.every(w => w.path.includes(MINE))).toBe(true)
    }
  })

  it('DELETE: body.group satisfies the gate but ?groupId must not steer the remove to another group', async () => {
    const res = await request(app)
      .delete('/editor/file/save')
      .set('Authorization', token)
      .query({ groupId: VICTIM, filePath: 'form-1/form.html' })
      .send({ group: MINE })
    expect(touchedVictim()).toBe(false)
    if (res.status === 200) {
      expect(removes.every(p => p.includes(MINE))).toBe(true)
    }
  })

  it('ADMIT: an ordinary save naming only group-mine still writes into group-mine', async () => {
    const res = await save({ groupId: MINE, filePath: './form-1/form.html', fileContents: '<h1>hi</h1>' })
    expect(res.status).toBe(200)
    expect(writes).toEqual([{ path: '/tangerine/groups/group-mine/client/form-1/form.html', contents: '<h1>hi</h1>' }])
  })

  it('ADMIT: an author with no permission on the named group is still refused', async () => {
    const res = await save({ groupId: VICTIM, filePath: './form-1/form.html', fileContents: 'x' })
    expect(res.status).toBe(403)
    expect(writes).toEqual([])
  })
})
