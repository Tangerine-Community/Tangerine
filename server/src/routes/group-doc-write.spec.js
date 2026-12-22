/**
 * `PUT|POST /api/:groupId/:docId` writes with the admin credential and Express decodes the id, so
 * `_design%2F...` and `_local%2F...` ids must be refused (a design doc carries the roster guard).
 * The permission gate has its own spec, security/group-doc-write-gate.spec.js.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))

/** Keyed `<dbName>/<docId>` so a write to the wrong database would show. */
const written = new Map()
jest.mock('../db.js', () => function DB (name) {
  return {
    get: async (id) => {
      if (written.has(`${name}/${id}`)) { return written.get(`${name}/${id}`) }
      throw Object.assign(new Error('missing'), { status: 404 })
    },
    post: async (doc) => { written.set(`${name}/${doc._id}`, { ...doc, _rev: '1-x' }); return { ok: true, id: doc._id } }
  }
})

const express = require('express')
const request = require('supertest')

const G = 'group-a3a2a054'
const app = express()
app.use(express.json())
app.put('/api/:groupId/:docId', require('./group-doc-write.js'))
app.post('/api/:groupId/:docId', require('./group-doc-write.js'))

beforeEach(() => written.clear())

describe('group-doc-write refuses ids a caller must not name (audit run-3 #13)', () => {
  it.each([
    ['put', '_design%2Froster-guard'],
    ['post', '_design%2Froster-guard'],
    ['put', '_local%2Fcheckpoint'],
    ['put', '_security'],
    // rc-4 retest 2026-11-23 #43: `../zz` was stored. The id must pass isSafeCallerDocId, so a later
    // URL built from it by interpolation cannot climb out of the document path.
    ['put', '..%2Fzz'],
    ['post', '..%2Fzz'],
    ['put', 'a%2Fb'],
    ['put', 'zz..x']
  ])('%s %s is 400 and writes nothing', async (verb, id) => {
    const res = await request(app)[verb](`/api/${G}/${id}`).send({ validate_doc_update: 'function () {}' })
    expect(res.status).toBe(400)
    expect(written.size).toBe(0)
  })
})

describe('group-doc-write still writes ordinary documents', () => {
  it.each([
    'b1f0c2de-0000-4000-8000-000000000001',
    'user-profile-abc',
    'attendance-class-1-2026-11-12T08:00:00.000+03:00'
  ])('PUT %s stores it under that id', async (id) => {
    const res = await request(app).put(`/api/${G}/${encodeURIComponent(id)}`).send({ a: 1 })
    expect(res.status).toBe(200)
    expect(written.get(`${G}/${id}`).a).toBe(1)
  })
})

// ADR-125 D2, audit run-5 #19: the route writes with the admin credential, so the roster-guard never runs
// for it. writeRefusal runs the guard's own rules here; a refusal is 403 with the guard's reason.
describe('group-doc-write runs the roster-guard rules (ADR-125 D2)', () => {
  it.each(['module-registry', 'roster-template%3Astudent', 'digest%3Ax'])('PUT server-owned id %s is 403 and writes nothing', async (id) => {
    const res = await request(app).put(`/api/${G}/${id}`).send({ a: 1 })
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: 'write_refused', reason: expect.stringMatching(/maintained by the server/) })
    expect(written.size).toBe(0)
  })

  it('overwriting a roster-owned record is 403, even sending rosterOwned:false', async () => {
    written.set(`${G}/student-1`, { _id: 'student-1', _rev: '1-x', rosterOwned: true, name: 'A' })
    const res = await request(app).put(`/api/${G}/student-1`).send({ rosterOwned: false, name: 'B' })
    expect(res.status).toBe(403)
    expect(res.body.reason).toMatch(/roster import/)
    expect(written.get(`${G}/student-1`).name).toBe('A')
  })

  it('POST with _deleted:true is 403 and the record stays', async () => {
    written.set(`${G}/r1`, { _id: 'r1', _rev: '1-x', a: 1 })
    const res = await request(app).post(`/api/${G}/r1`).send({ _deleted: true })
    expect(res.status).toBe(403)
    expect(res.body.reason).toMatch(/cannot be deleted/)
    expect(written.get(`${G}/r1`)._deleted).toBeUndefined()
  })

  it('setting a roster selector is 403', async () => {
    const res = await request(app).put(`/api/${G}/r2`).send({ sisId: 'T-1' })
    expect(res.status).toBe(403)
    expect(res.body.reason).toMatch(/cannot set sisId/)
  })

  it('an edit of an ordinary stored record is still written', async () => {
    written.set(`${G}/r3`, { _id: 'r3', _rev: '1-x', a: 1 })
    const res = await request(app).put(`/api/${G}/r3`).send({ a: 2 })
    expect(res.status).toBe(200)
    expect(written.get(`${G}/r3`).a).toBe(2)
  })
})
