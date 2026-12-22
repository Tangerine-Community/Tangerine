/**
 * The legacy upload routes (`POST /api/:groupId/upload`, `POST /upload/:groupId`) receive a pako-deflated binary string as `text/plain`,
 * so `largeText` must be mounted after the route's gate or `req.body` is undefined (Express 5) and `pako.inflate` throws. The admit case matters most.
 * Mounted as `express-app.js` does, with the real `hasUploadToken` gate and `largeJson, largeText`; only the database and upload log are faked.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))
jest.mock('./log-upload.js', () => jest.fn())
// The closed-group author gate has its own spec (group-upload-closed-group.spec.js); this one is about the body.
jest.mock('./upload-author-gate.js', () => ({ unadmittedAuthor: async () => null, keepServerTrustStamp: async () => {}, callerRefusal: async () => null }))

/** Every doc that reached a database, keyed `<dbName>/<docId>` so a wrong-group write is detectable. */
const written = new Map()

jest.mock('../db.js', () => {
  return function DB (name) {
    return {
      get: async (id) => {
        // The upload token admits only a group listed in `groups` (audit run-3 #19).
        if (name === 'groups' && id === 'group-a3a2a054') { return { _id: id } }
        if (written.has(`${name}/${id}`)) { return written.get(`${name}/${id}`) }
        throw Object.assign(new Error('missing'), { status: 404 })
      },
      put: async (doc) => { written.set(`${name}/${doc._id}`, { ...doc, _rev: '1-x' }); return { ok: true, id: doc._id } },
      post: async (doc) => { written.set(`${name}/generated`, doc); return { ok: true, id: 'generated' } }
    }
  }
})

const express = require('express')
const request = require('supertest')
const pako = require('pako')
const { largeJson, largeText } = require('../security/body-limits.js')

const TOKEN = 'upload-token-for-this-suite'
const GROUP = 'group-a3a2a054'

/** What a real client sends: deflate to bytes, then hand those bytes over as a latin1 string. */
const deflatedBody = (packet) => Buffer.from(pako.deflate(JSON.stringify(packet))).toString('latin1')

/**
 * Both handlers (chosen by `T_UPLOAD_WITHOUT_UPDATING_REV`), mounted the way express-app.js mounts them.
 */
const appFor = (handlerPath) => {
  const hasUploadToken = require('../middleware/has-upload-token.js')
  const app = express()
  app.post('/api/:groupId/upload', hasUploadToken, largeJson, largeText, require(handlerPath))
  app.post('/upload/:groupId', hasUploadToken, largeJson, largeText, require(handlerPath))
  return app
}

const HANDLERS = [
  ['group-upload.js', './group-upload.js'],
  ['group-upload-without-get-rev.js', './group-upload-without-get-rev.js']
]

describe.each(HANDLERS)('legacy upload body handling — %s', (_label, handlerPath) => {
  let app

  beforeEach(() => {
    written.clear()
    process.env.T_UPLOAD_TOKEN = TOKEN
    app = appFor(handlerPath)
  })

  describe.each(['/api/' + GROUP + '/upload', '/upload/' + GROUP])('%s', (path) => {
    // THE ADMIT CASE. This is the one that was broken in production, and the only one that can tell
    // a working route from a route that refuses everything.
    it('accepts a pako-deflated body sent as text/plain and stores the doc', async () => {
      const res = await request(app)
        .post(path)
        .set('Authorization', TOKEN)
        .set('Content-Type', 'text/plain')
        .send(deflatedBody({ doc: { _id: 'response-1', collection: 'TangyFormResponse', form: { id: 'form-1' } } }))

      expect(res.status).toBe(200)
      // Not just a 2xx: the doc has to have reached the group's database, under its own id.
      expect(written.has(`${GROUP}/response-1`)).toBe(true)
      expect(written.get(`${GROUP}/response-1`).collection).toBe('TangyFormResponse')
    })

    /*
     * The same payload as raw bytes with `charset=latin1` declared; stricter than the case above, since it only survives if the charset is honoured.
     */
    it('accepts raw deflated bytes declared as latin1', async () => {
      const res = await request(app)
        .post(path)
        .set('Authorization', TOKEN)
        .set('Content-Type', 'text/plain; charset=latin1')
        .send(Buffer.from(pako.deflate(JSON.stringify({ doc: { _id: 'response-2', collection: 'TangyFormResponse', form: { id: 'form-1' } } }))))

      expect(res.status).toBe(200)
      expect(written.has(`${GROUP}/response-2`)).toBe(true)
    })

    it('answers a request with no body 400, not a pako 500', async () => {
      const res = await request(app).post(path).set('Authorization', TOKEN)
      expect(res.status).toBe(400)
      expect(res.text).toContain('Expected a deflated body')
      expect(written.size).toBe(0)
    })

    // req.body is then a parsed object, which pako cannot inflate either. Same 400, not a 500.
    it('answers a JSON object body 400', async () => {
      const res = await request(app)
        .post(path)
        .set('Authorization', TOKEN)
        .set('Content-Type', 'application/json')
        .send({ doc: { _id: 'response-3' } })

      expect(res.status).toBe(400)
      expect(written.size).toBe(0)
    })

    it('refuses a wrong upload token before any body is read', async () => {
      const res = await request(app)
        .post(path)
        .set('Authorization', 'not-the-token')
        .set('Content-Type', 'text/plain')
        .send(deflatedBody({ doc: { _id: 'response-4' } }))

      expect(res.status).toBe(401)
      expect(written.size).toBe(0)
    })

    it('refuses a missing upload token', async () => {
      const res = await request(app)
        .post(path)
        .set('Content-Type', 'text/plain')
        .send(deflatedBody({ doc: { _id: 'response-5' } }))

      expect(res.status).toBe(401)
      expect(written.size).toBe(0)
    })
  })
})

/*
 * The upload token is shared by every APK, so anything this route accepts anyone can send: refuse `_`-prefixed ids (design/local docs)
 * and cap inflation (the body limit covers compressed size only). The id rule is not isSafeCallerDocId: real Teach ids contain `+` and `/`.
 */
describe.each(HANDLERS)('legacy upload refusals (audit run-3 #16/#17) — %s', (_label, handlerPath) => {
  let app
  const send = (packet) => request(app)
    .post('/api/' + GROUP + '/upload')
    .set('Authorization', TOKEN)
    .set('Content-Type', 'text/plain')
    .send(deflatedBody(packet))

  beforeEach(() => {
    written.clear()
    process.env.T_UPLOAD_TOKEN = TOKEN
    delete process.env.T_UPLOAD_INFLATED_LIMIT_BYTES
    app = appFor(handlerPath)
  })
  afterAll(() => { delete process.env.T_UPLOAD_INFLATED_LIMIT_BYTES })

  it.each(['_design/roster-guard', '_local/checkpoint', '_users'])('refuses _id %j with 400 and writes nothing', async (id) => {
    const res = await send({ doc: { _id: id, validate_doc_update: 'function () {}' } })
    expect(res.status).toBe(400)
    expect(written.size).toBe(0)
  })

  it.each([
    'b1f0c2de-0000-4000-8000-000000000001',
    'attendance-class-1-2026-11-12T08:00:00.000+03:00',
    'attendance-class-1/2026/11/12'
  ])('still stores the real Teach id %j', async (id) => {
    const res = await send({ doc: { _id: id, collection: 'TangyFormResponse', form: { id: 'form-1' } } })
    expect(res.status).toBe(200)
    expect(written.has(`${GROUP}/${id}`)).toBe(true)
  })

  it('refuses a body that inflates past the ceiling with 413 and writes nothing', async () => {
    process.env.T_UPLOAD_INFLATED_LIMIT_BYTES = String(1024 * 1024)
    const res = await send({ doc: { _id: 'bomb', pad: '0'.repeat(2 * 1024 * 1024) } })
    expect(res.status).toBe(413)
    expect(written.size).toBe(0)
  })

  it('stores a body under the ceiling', async () => {
    process.env.T_UPLOAD_INFLATED_LIMIT_BYTES = String(1024 * 1024)
    const res = await send({ doc: { _id: 'small', collection: 'TangyFormResponse', form: { id: 'form-1' }, pad: '0'.repeat(1000) } })
    expect(res.status).toBe(200)
    expect(written.has(`${GROUP}/small`)).toBe(true)
  })
})
