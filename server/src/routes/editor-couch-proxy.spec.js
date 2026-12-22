/**
 * The editor's `/db` replacement, with CouchDB stubbed. The allow-list has its own spec; this asserts
 * the route is wired to it and does not leak around it.
 */
let axiosCalls = []
let upstreamResponse = { status: 200, data: { ok: true } }
jest.mock('axios', () => jest.fn((config) => {
  axiosCalls.push(config)
  return Promise.resolve(upstreamResponse)
}))

const route = require('./editor-couch-proxy.js')
const G = 'group-6559da27'

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}
function mkReq (method, db, couchPath, over = {}) {
  return { method, params: { groupId: G, db, couchPath }, query: {}, body: {}, ...over }
}

beforeEach(() => {
  axiosCalls = []
  upstreamResponse = { status: 200, data: { ok: true } }
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:password@couchdb:5984/'
})

describe('the upstream path is the approved path (audit run-3 #12)', () => {
  it('encodes each segment, so the URL parser has nothing left to rewrite', async () => {
    await route(mkReq('GET', G, ['doc id', 'att:1']), mkRes())
    expect(axiosCalls[0].url).toBe(`http://admin:password@couchdb:5984/${G}/doc%20id/att%3A1`)
  })
  it('keeps design-document paths readable to CouchDB', async () => {
    await route(mkReq('GET', G, ['_design', 'conflicts', '_view', 'conflicts']), mkRes())
    expect(axiosCalls[0].url).toBe(`http://admin:password@couchdb:5984/${G}/_design/conflicts/_view/conflicts`)
  })
})

describe('what it serves', () => {
  it('serves form revision history from the group database', () => {
    // `tangy-form.service.ts` reads `?revs_info=true` and then each revision.
    return route(mkReq('GET', G, 'form-response-1', { query: { revs_info: 'true' } }), mkRes())
      .then(() => {
        expect(axiosCalls[0].url).toContain(`/${G}/form-response-1`)
        expect(axiosCalls[0].params.revs_info).toBe('true')
      })
  })

  it('serves the conflict tools\' reads on the companion databases', async () => {
    await route(mkReq('GET', `${G}-conflict-revs`, '_design/byConflictDocId/_view/byConflictDocId'), mkRes())
    expect(axiosCalls[0].url).toContain(`/${G}-conflict-revs/_design/byConflictDocId/_view/byConflictDocId`)
  })

  it('serves the conflict resolution the tools exist for', async () => {
    // Archiving a conflict removes the losing revision from the source database.
    await route(mkReq('DELETE', G, 'form-response-1', { query: { rev: '2-abc' } }), mkRes())
    expect(axiosCalls[0].method).toBe('DELETE')
    expect(axiosCalls[0].url).toContain(`/${G}/form-response-1`)
    expect(axiosCalls[0].params.rev).toBe('2-abc')
  })

  it('relays the status and body CouchDB returned', async () => {
    upstreamResponse = { status: 404, data: { error: 'not_found' } }
    const res = mkRes()
    // A 404 arrives as a thrown axios error in real life; a resolved 404 is the simpler case and
    // must also pass through rather than becoming a 200.
    await route(mkReq('GET', G, 'missing-doc'), res)
    expect(res.statusCode).toBe(404)
  })
})

describe('what it refuses, without touching CouchDB', () => {
  it.each([
    ['GET', '_users', 'org.couchdb.user:admin'],
    ['GET', 'group-other', '_all_docs'],
    ['GET', `${G}-devices`, '_all_docs'],
    ['GET', `${G}-accounts`, '_all_docs'],
    ['GET', G, '_security'],
    ['DELETE', G, ''],
    ['DELETE', G, '_design/conflicts'],
    ['POST', G, '_purge']
  ])('refuses %s %s/%s', async (method, db, path) => {
    const res = mkRes()
    await route(mkReq(method, db, path), res)
    expect(res.statusCode).toBe(403)
    expect(axiosCalls).toEqual([])
  })

  it('refuses traversal in the wildcard, including as an array of segments', async () => {
    const res = mkRes()
    await route(mkReq('GET', G, ['..', '_users', 'org.couchdb.user:admin']), res)
    expect(res.statusCode).toBe(403)
    expect(axiosCalls).toEqual([])
  })
})

describe('the credential', () => {
  it('never puts a CouchDB credential in the response', async () => {
    upstreamResponse = { status: 200, data: { _id: 'doc', _rev: '1-x' } }
    const res = mkRes()
    await route(mkReq('GET', G, 'doc'), res)
    expect(JSON.stringify(res.body)).not.toContain('password')
  })

  it('keeps the upstream credential server-side, in the URL it never returns', async () => {
    // The browser authenticates with its Tangerine session; it is the SERVER that holds CouchDB
    // access. This is the whole reason `start-session` and its credentialed URL stop being needed.
    await route(mkReq('GET', G, 'doc'), mkRes())
    expect(axiosCalls[0].url).toContain('couchdb:5984')
    expect(axiosCalls[0].headers.Authorization).toBeUndefined()
  })
})

describe('the request it makes upstream', () => {
  it('never follows a redirect', async () => {
    // Node axios follows up to 5 redirects by default and re-sends the request — CouchDB credentials
    // and all — to whatever the Location header names. Nothing about T_COUCHDB_ENDPOINT guarantees it
    // is CouchDB and not something in front of it that redirects.
    await route(mkReq('GET', G, 'doc'), mkRes())
    expect(axiosCalls[0].maxRedirects).toBe(0)
  })
})
