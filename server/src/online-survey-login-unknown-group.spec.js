/**
 * POST /onlineSurvey/login/<nonexistent-group>/<code> must not make the server create a database of that
 * name (PouchDB's setup() PUTs on a 404); real http adapter against a recording loopback fake CouchDB.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const http = require('http')
const request = require('supertest')
const express = require('express')

const GROUP = 'group-sunrise'
const GHOST = 'group-ghost-created-by-attacker'
const PROFILE = 'user-profile-4f21c9-A1B2C3'
const seen = []
const created = new Set([GROUP, 'groups'])
const couch = http.createServer((req, res) => {
  seen.push(`${req.method} ${req.url}`)
  const send = (status, body) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)) }
  req.resume()
  const path = req.url.split('?')[0]
  const db = path.split('/')[1]
  if (req.method === 'PUT' && path === `/${db}/`.replace(/\/$/, '') || req.method === 'PUT' && path === `/${db}/`) {
    created.add(db); return send(201, { ok: true })
  }
  if (!created.has(db)) return send(404, { error: 'not_found', reason: 'Database does not exist.' })
  if (path === `/${db}/` || path === `/${db}`) return send(200, { db_name: db })
  // Every real group has a document in `groups`; the writer is group creation.
  if (db === 'groups' && path === `/groups/${GROUP}`) return send(200, { _id: GROUP })
  if (db === GROUP && path.includes('/_view/responsesByUserProfileShortCode')) {
    return send(200, { total_rows: 1, offset: 0, rows: [{ id: PROFILE, key: 'A1B2C3', value: 1, doc: { _id: PROFILE, form: { id: 'user-profile' } } }] })
  }
  send(404, { error: 'not_found', reason: 'missing' })
})

let app
beforeAll(async () => {
  await new Promise(r => couch.listen(0, '127.0.0.1', r))
  process.env.T_COUCHDB_ENDPOINT = `http://127.0.0.1:${couch.address().port}/`
  const { login } = require('./online-survey.js')
  app = express()
  app.use(express.json())
  app.post('/onlineSurvey/login/:groupId/:accessCode', login)
})
afterAll(() => new Promise(r => couch.close(r)))
beforeEach(() => { seen.length = 0 })

describe('POST /onlineSurvey/login/:groupId/:accessCode', () => {
  test('admit: an existing group with a valid code returns a token', async () => {
    const res = await request(app).post(`/onlineSurvey/login/${GROUP}/A1B2C3`)
    expect(res.status).toBe(200)
    expect(typeof res.body.data.token).toBe('string')
  })

  test('a nonexistent group does not cause a database create', async () => {
    const res = await request(app).post(`/onlineSurvey/login/${GHOST}/A1B2C3`)
    expect(res.status).not.toBe(200)
    expect(seen.filter(s => s.startsWith('PUT') && s.includes(GHOST))).toEqual([])
    expect(created.has(GHOST)).toBe(false)
  })
})
