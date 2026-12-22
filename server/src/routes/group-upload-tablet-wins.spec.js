/**
 * On upload the tablet's copy of a response wins: both handlers must write on top of the stored revision (as group-upload.js does),
 * not force-put on the tablet's `_rev`, which hid the value in a conflict branch or posted a duplicate.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))
jest.mock('./log-upload.js', () => jest.fn())
jest.mock('./upload-author-gate.js', () => ({ unadmittedAuthor: async () => null, keepServerTrustStamp: async () => {}, callerRefusal: async () => null }))
jest.mock('../security/upload-token-scope.js', () => ({ tokenMayWrite: () => true }))

const calls = []
let stored = null
jest.mock('../db.js', () => function DB (name) {
  return {
    get: async (id) => {
      if (stored && stored._id === id) return { ...stored }
      throw Object.assign(new Error('missing'), { status: 404 })
    },
    put: async (doc, opts) => { calls.push({ op: 'put', doc: { ...doc }, opts }); return { ok: true } },
    post: async (doc) => { calls.push({ op: 'post', doc: { ...doc } }); return { ok: true, id: 'generated' } }
  }
})

const pako = require('pako')
const body = (doc) => Buffer.from(pako.deflate(JSON.stringify({ doc }))).toString('latin1')

function run (handler, doc) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, status (c) { this.statusCode = c; return this }, send (b) { resolve({ status: this.statusCode, body: b }) } }
    handler({ params: { groupId: 'group-a' }, body: body(doc) }, res)
  })
}

describe.each([
  ['group-upload-without-get-rev.js (the default)'],
  ['group-upload.js']
])('%s: the tablet copy wins', (file) => {
  const handler = require(`./${file.split(' ')[0]}`)
  beforeEach(() => { calls.length = 0; stored = null })

  it('admit: a new response is written', async () => {
    const res = await run(handler, { _id: 'r1', type: 'response', v: 'tablet' })
    expect(res.status).toBe(200)
    expect(calls).toEqual([{ op: 'put', doc: { _id: 'r1', type: 'response', v: 'tablet' }, opts: undefined }])
  })

  it('an admin-edited server copy is overwritten on its own revision, not forked into a conflict', async () => {
    stored = { _id: 'r1', _rev: '2-admin', type: 'response', v: 'admin-edit' }
    const res = await run(handler, { _id: 'r1', _rev: '1-tablet', type: 'response', v: 'tablet-v2' })
    expect(res.status).toBe(200)
    expect(calls).toEqual([{ op: 'put', doc: { _id: 'r1', _rev: '2-admin', type: 'response', v: 'tablet-v2' }, opts: undefined }])
  })

  it('a copy sent with no _rev overwrites the stored document, not a duplicate with originalId', async () => {
    stored = { _id: 'r1', _rev: '1-a', type: 'response', v: 'b-v1' }
    await run(handler, { _id: 'r1', type: 'response', v: 'b-v2' })
    expect(calls.map(c => c.op)).toEqual(['put'])
    expect(calls[0].doc._rev).toBe('1-a')
  })
})
