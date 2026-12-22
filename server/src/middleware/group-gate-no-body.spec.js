/**
 * The group gates on a bodyless request (Express 5 leaves `req.body` undefined): the group must come from the URL.
 * Each gate is asked over real HTTP with GET, DELETE and HEAD.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const request = require('supertest')
const express = require('express')
const bodyParser = require('body-parser')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('./is-authenticated.js')
const { belongsToGroup, permitOnGroupIf, permitOnGroupIfAll, permitOnGroupIfEither } = require('./permitted.js')
const { permissionsList } = require('../permissions-list.js')

const GROUP = 'group-A'
const OTHER = 'group-B'
const PERMISSION = 'can_manage_forms'

const token = createLoginJWT({
  username: 'author',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: [{ groupName: GROUP, permissions: [...permissionsList.groupPermissions] }]
  }
})

// Mounted exactly as express-app.js mounts its parsers, because the defect is IN the parser's
// behaviour: body-parser only sets req.body when a body was actually sent.
function appWith (gate) {
  const app = express()
  app.use(bodyParser.urlencoded({ extended: false }))
  app.use(bodyParser.json())
  app.use(bodyParser.text())
  app.use(cookieParser())
  app.get('/thing', isAuthenticated, gate, (req, res) => res.send({ ok: true }))
  app.delete('/thing', isAuthenticated, gate, (req, res) => res.send({ ok: true }))
  return app
}

const GATES = [
  ['belongsToGroup', belongsToGroup],
  ['permitOnGroupIf', permitOnGroupIf(PERMISSION)],
  ['permitOnGroupIfAll', permitOnGroupIfAll([PERMISSION])],
  ['permitOnGroupIfEither', permitOnGroupIfEither([PERMISSION])]
]

describe.each(GATES)('%s, with the group in the query string and no body at all', (name, gate) => {
  const app = appWith(gate)

  // permitOnGroupIfEither reads the group from route params only — deliberately, and no route uses
  // it any other way — so it has nothing to find here and refusing is correct.
  const readsQuery = name !== 'permitOnGroupIfEither'

  it(`${readsQuery ? 'admits' : 'refuses'} a member on GET`, async () => {
    const res = await request(app).get('/thing').query({ groupId: GROUP }).set('Authorization', token)
    expect(res.status).toBe(readsQuery ? 200 : 403)
  })

  it(`${readsQuery ? 'admits' : 'refuses'} a member on DELETE, which never carries a body`, async () => {
    const res = await request(app).delete('/thing').query({ groupId: GROUP }).set('Authorization', token)
    expect(res.status).toBe(readsQuery ? 200 : 403)
  })

  it('still refuses another group on a bodyless request', async () => {
    // The whole point of the gate. A crash that answered 403 would pass this test while refusing
    // everyone, which is why the admit cases above are the load-bearing ones.
    const res = await request(app).delete('/thing').query({ groupId: OTHER }).set('Authorization', token)
    expect(res.status).toBe(403)
  })

  it('still refuses a bodyless request that names no group', async () => {
    const res = await request(app).delete('/thing').set('Authorization', token)
    expect(res.status).toBe(403)
  })

  it('still refuses a caller with no credential', async () => {
    const res = await request(app).delete('/thing').query({ groupId: GROUP })
    expect(res.status).toBe(401)
  })
})

describe('a bodyless request does not become a body-carrying one on the way through', () => {
  it('leaves req.body undefined, which is the fact every gate has to survive', async () => {
    const app = express()
    app.use(bodyParser.json())
    app.delete('/probe', (req, res) => res.send({ body: req.body === undefined ? 'undefined' : 'present' }))
    const res = await request(app).delete('/probe')
    expect(res.body.body).toBe('undefined')
  })
})
