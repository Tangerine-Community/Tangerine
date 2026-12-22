/**
 * A non-member hitting /api/v1/<nonexistent-group>/form-sharing/permissions must not cause a database create.
 * Uses the real module gate against a loopback fake CouchDB.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const http = require('http')
const request = require('supertest')
const express = require('express')

const GROUP = 'group-sunrise'
const GHOST = 'group-ghost-created-by-caller'
const seen = []
const created = new Set([GROUP])
const couch = http.createServer((req, res) => {
  seen.push(`${req.method} ${req.url}`)
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  req.resume()
  const path = req.url.split('?')[0]
  const db = path.split('/')[1]
  if (req.method === 'PUT' && (path === `/${db}` || path === `/${db}/`)) { created.add(db); return send(201, { ok: true }) }
  if (!created.has(db)) return send(404, { error: 'not_found', reason: 'Database does not exist.' })
  if (path === `/${db}` || path === `/${db}/`) return send(200, { db_name: db })
  if (db === GROUP && path === `/${GROUP}/module-registry`) {
    return send(200, { _id: 'module-registry', _rev: '1-a', modules: [{ id: 'form-sharing', version: '1', enabledAt: 1 }], disabled: [] })
  }
  send(404, { error: 'not_found', reason: 'missing' })
})

const { createLoginJWT } = require('../../auth-utils')
const tokenFor = (groups) => createLoginJWT({
  username: 'author',
  permissions: { sitewidePermissions: [], groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions })) }
})
const MEMBER = tokenFor({ [GROUP]: ['can_view_shared_forms'] })
const STRANGER = tokenFor({ 'group-other': ['can_view_shared_forms'] })

let app
beforeAll(async () => {
  await new Promise(r => couch.listen(0, '127.0.0.1', r))
  process.env.T_COUCHDB_ENDPOINT = `http://127.0.0.1:${couch.address().port}/`
  const routes = require('./routes')
  app = express()
  const keysDb = { get: async () => { throw Object.assign(new Error('missing'), { status: 404 }) }, allDocs: async () => ({ rows: [] }), put: async () => ({ ok: true }) }
  routes.register(app, { keysDb, masterKey: () => Buffer.alloc(32, 9), env: {} })
})
afterAll(() => new Promise(r => couch.close(r)))
beforeEach(() => { seen.length = 0 })

describe('GET /api/v1/:groupId/form-sharing/permissions', () => {
  test('admit: a member of a group with the module enabled gets 200', async () => {
    const res = await request(app).get(`/api/v1/${GROUP}/form-sharing/permissions`).set('Authorization', MEMBER)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ view: true })
  })

  test('a non-member naming a nonexistent group does not cause a database create', async () => {
    await request(app).get(`/api/v1/${GHOST}/form-sharing/permissions`).set('Authorization', STRANGER)
    expect(seen.filter(s => s.startsWith('PUT') && s.includes(GHOST))).toEqual([])
    expect(created.has(GHOST)).toBe(false)
  })
})
