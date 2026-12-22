/**
 * Group routes (upload-check, doc write, upload, upload-without-get-rev) must answer a failed CouchDB call
 * with an error, never success or a hang. Only a 409 conflict is re-posted; anything else is 500.
 */
const store = new Map()
let mockFail = {}
const mockPosts = []

function mockFault (op) {
  const f = mockFail[op]
  if (!f) return null
  if (f.times !== undefined) { if (f.times === 0) return null; f.times-- }
  return Object.assign(new Error(f.message || 'couch unavailable'), { status: f.status || 500 }, f.name ? { name: f.name } : {})
}

jest.mock('../db.js', () => function FakeDB (name) {
  return {
    get: async (id) => {
      const f = mockFault('get'); if (f) throw f
      const doc = store.get(`${name}/${id}`)
      if (!doc) { const e = new Error('missing'); e.status = 404; throw e }
      return JSON.parse(JSON.stringify(doc))
    },
    put: async (doc) => {
      const f = mockFault('put'); if (f) throw f
      store.set(`${name}/${doc._id}`, doc); return { ok: true, id: doc._id }
    },
    post: async (doc) => {
      const f = mockFault('post'); if (f) throw f
      mockPosts.push(doc)
      const id = doc._id || 'new-id'
      store.set(`${name}/${id}`, doc); return { ok: true, id }
    },
    allDocs: async ({ keys }) => {
      const f = mockFault('allDocs'); if (f) throw f
      return { rows: keys.map(k => store.has(`${name}/${k}`) ? { key: k, id: k } : { key: k, error: 'not_found' }) }
    }
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))
jest.mock('./log-upload.js', () => () => {})
jest.mock('./upload-author-gate.js', () => ({ unadmittedAuthor: async () => null, keepServerTrustStamp: async () => {}, callerRefusal: async () => null }))
jest.mock('../security/upload-packet.js', () => ({ readUploadPacket: (body) => ({ packet: { doc: body } }) }))
jest.mock('../security/upload-token-scope.js', () => ({ tokenMayWrite: () => true }))

const uploadCheck = require('./group-upload-check.js')
const docWrite = require('./group-doc-write.js')
const upload = require('./group-upload.js')
const uploadNoRev = require('./group-upload-without-get-rev.js')

const G = 'group-test'
async function call (handler, params, body) {
  const out = { status: 200, payload: undefined, sent: false }
  const res = {
    status (c) { out.status = c; return this },
    send (b) { out.payload = b; out.sent = true; return this }
  }
  await handler({ params: Object.assign({ groupId: G }, params), body }, res)
  return out
}

beforeEach(() => { store.clear(); mockFail = {}; mockPosts.length = 0 })

describe('upload-check', () => {
  it('ADMIT: answers the keys the server already holds', async () => {
    store.set(`${G}/r1`, { _id: 'r1' })
    const r = await call(uploadCheck, {}, { keys: ['r1', 'r2'] })
    expect(r.payload).toEqual(['r1'])
  })

  it('a failed allDocs ANSWERS 500 instead of leaving the tablet hanging', async () => {
    mockFail.allDocs = {}
    const r = await call(uploadCheck, {}, { keys: ['r1'] })
    expect(r.sent).toBe(true)
    expect(r.status).toBe(500)
  })
})

describe('group-doc-write', () => {
  it('ADMIT: overwrites an existing doc with its stored _rev', async () => {
    store.set(`${G}/d1`, { _id: 'd1', _rev: '3-a' })
    const r = await call(docWrite, { docId: 'd1' }, { v: 1 })
    expect(r.status).toBe(200)
    expect(mockPosts[0]._rev).toBe('3-a')
  })

  it('ADMIT: a missing doc is created', async () => {
    const r = await call(docWrite, { docId: 'd2' }, { v: 1 })
    expect(r.status).toBe(200)
    expect(mockPosts[0]._rev).toBeUndefined()
  })

  it('a failed read answers 503 and writes nothing', async () => {
    store.set(`${G}/d1`, { _id: 'd1', _rev: '3-a' })
    mockFail.get = {}
    const r = await call(docWrite, { docId: 'd1' }, { v: 1 })
    expect(r.status).toBe(503)
    expect(mockPosts).toEqual([])
  })
})

describe('group-upload', () => {
  it('ADMIT: a stored response answers ok', async () => {
    const r = await call(upload, {}, { _id: 'resp1', form: { id: 'f' } })
    expect(r.payload).toEqual({ status: 'ok' })
    expect(store.has(`${G}/resp1`)).toBe(true)
  })

  it('a failed put answers 500, not ok', async () => {
    mockFail.put = {}
    const r = await call(upload, {}, { _id: 'resp1', form: { id: 'f' } })
    expect(r.status).toBe(500)
    expect(r.payload).not.toEqual({ status: 'ok' })
  })

  // A refusal is about this document, not the server: 403 lets the tablet set it aside and send the rest.
  it('a roster-guard refusal answers 403 forbidden with its reason, not 500', async () => {
    mockFail.put = { status: 403, message: 'not your class' }
    const r = await call(upload, {}, { _id: 'resp1', form: { id: 'f' } })
    expect(r.status).toBe(403)
    expect(r.payload).toEqual({ error: 'forbidden', reason: 'not your class' })
  })

  // Owner 2026-11-17: one bad record must not stall the queue. A refusal CouchDB answers about THIS
  // document keeps its own 4xx, which the tablet sets aside (400/403/413) and retries last.
  it.each([
    [400, 400, 'doc_validation'],
    [413, 413, 'too_large'],
  ])('a CouchDB %s about the record answers %s, so the tablet sets it aside', async (couch, answered, name) => {
    mockFail.put = { status: couch, name, message: 'refused' }
    const r = await call(upload, {}, { _id: 'resp1', form: { id: 'f' } })
    expect(r.status).toBe(answered)
    expect(r.payload).toMatchObject({ error: name })
  })
})

describe('group-upload-without-get-rev', () => {
  it('ADMIT: a stored response answers ok', async () => {
    const r = await call(uploadNoRev, {}, { _id: 'resp1', form: { id: 'f' } })
    expect(r.payload).toEqual({ status: 'ok' })
  })

  // Owner rule 2026-11-25: the tablet's copy wins, written on the stored _rev. A 409 can now only be a
  // write that landed between the GET and the PUT: not ok, and never a duplicate under a new id.
  it('a 409 conflict is not re-posted as a duplicate with originalId, and is not ok', async () => {
    mockFail.put = { status: 409, message: 'conflict' }
    const r = await call(uploadNoRev, {}, { _id: 'resp1', form: { id: 'f' } })
    expect(mockPosts).toEqual([])
    expect(r.payload).not.toEqual({ status: 'ok' })
  })

  it('a refusal (403 from the roster guard) is NOT re-posted under a new id, and is not ok', async () => {
    mockFail.put = { status: 403, message: 'not your class' }
    const r = await call(uploadNoRev, {}, { _id: 'resp1', form: { id: 'f' } })
    expect(mockPosts).toEqual([])
    expect(r.status).toBe(403)
    expect(r.payload).toEqual({ error: 'forbidden', reason: 'not your class' })
  })

  // A 401 is the server's own CouchDB credential, and a bare 400 is not named as a document error:
  // both are about every record, so the tablet stops and retries instead of setting each one aside.
  it.each([[401, 'unauthorized'], [400, undefined]])('a CouchDB %s that is not about the record answers 500', async (couch, name) => {
    mockFail.put = { status: couch, name, message: 'refused' }
    const r = await call(uploadNoRev, {}, { _id: 'resp1', form: { id: 'f' } })
    expect(r.status).toBe(500)
  })

  it('an outage still answers 500, so the tablet stops and retries next sync', async () => {
    mockFail.put = { status: 503, message: 'down' }
    const r = await call(uploadNoRev, {}, { _id: 'resp1', form: { id: 'f' } })
    expect(r.status).toBe(500)
  })

  // Owner 2026-11-17: one bad record must not stall the queue. A refusal CouchDB answers about THIS
  // document keeps its own 4xx, which the tablet sets aside (400/403/413) and retries last.
  it.each([
    [400, 400, 'doc_validation'],
    [413, 413, 'too_large'],
  ])('a CouchDB %s about the record answers %s, so the tablet sets it aside', async (couch, answered, name) => {
    mockFail.put = { status: couch, name, message: 'refused' }
    const r = await call(uploadNoRev, {}, { _id: 'resp1', form: { id: 'f' } })
    expect(r.status).toBe(answered)
    expect(r.payload).toMatchObject({ error: name })
  })

  it('a 409 whose re-post also fails answers 500, not ok', async () => {
    mockFail.put = { status: 409, message: 'conflict' }
    mockFail.post = {}
    const r = await call(uploadNoRev, {}, { _id: 'resp1', form: { id: 'f' } })
    expect(r.status).toBe(500)
  })
})
