/**
 * The proxied replication route end to end (CouchDB stubbed): asserts it wires auth, allow-list
 * and filters together without leaking around them.
 */
const ME = 'user-profile-me'

let dbGets = []
let axiosCalls = []
let upstreamResponse = { status: 200, data: { ok: true } }
jest.mock('axios', () => {
  const fn = jest.fn((config) => { axiosCalls.push(config); return Promise.resolve(upstreamResponse) })
  fn.post = jest.fn((url, data, config) => {
    axiosCalls.push({ method: 'POST', url, data, ...config })
    return Promise.resolve(upstreamResponse)
  })
  fn.put = jest.fn((url, data, config) => {
    axiosCalls.push({ method: 'PUT', url, data, ...config })
    return Promise.resolve({ status: 201, data: { ok: true } })
  })
  fn.get = jest.fn((url) => {
    axiosCalls.push({ method: 'GET', url })
    return Promise.resolve({ status: 200, data: { _rev: '1-x' } })
  })
  return fn
})

let trustDoc = null
jest.mock('../db.js', () => jest.fn().mockImplementation(() => ({
  get: (id) => { dbGets.push(id); return trustDoc ? Promise.resolve(trustDoc) : Promise.reject({ status: 404 }) },
  put: (doc) => { trustDoc = doc; return Promise.resolve({ ok: true }) }
})))

jest.mock('../security/pull-scope.js', () => {
  const actual = jest.requireActual('../security/pull-scope.js')
  return {
    ...actual,
    resolveSyncDetails: async (groupId, userProfileId) => ({
      createdByUserId: userProfileId,
      pullOwnRecordsOnly: true,
      deviceSyncLocations: [],
      collectedAtLocations: [],
      syncCreatedByMe: true,
      formInfos: []
    })
  }
})

const route = require('./group-sync-proxy.js')

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}
function mkReq (method, couchPath, over = {}) {
  return {
    method,
    params: { groupId: 'group-demo', 0: couchPath },
    query: {},
    body: {},
    userProfileId: ME,
    ...over
  }
}

beforeEach(() => {
  axiosCalls = []
  dbGets = []
  trustDoc = { _id: `user-trust:${ME}`, syncTrustState: 'trusted' }
  upstreamResponse = { status: 200, data: { ok: true } }
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:password@couchdb:5984/'
  // The credential cache and the stamp throttle are process-local and deliberately have no
  // invalidation, so without this a test inherits the previous test's warm cache and stops exercising
  // the lookup it is asserting about.
  require('../security/hot-path-cache.js').resetHotPathCache()
})

describe('what the proxy refuses outright', () => {
  it.each([
    ['GET', '/_all_docs'],
    ['POST', '/_find'],
    ['GET', '/_security'],
    ['GET', '/_design/tangy-class/_view/byLocation'],
    ['DELETE', '/'],
    ['GET', '/../_users/_all_docs']
  ])('refuses %s %s without touching CouchDB', async (method, path) => {
    const res = mkRes()
    await route(mkReq(method, path), res)
    expect(res.statusCode).toBe(403)
    expect(axiosCalls).toEqual([])
  })
})

describe('the changes feed', () => {
  beforeEach(() => {
    upstreamResponse = {
      status: 200,
      data: {
        last_seq: '99-abc',
        results: [
          { seq: '1-a', id: 'mine', doc: { _id: 'mine', createdBy: ME } },
          { seq: '2-b', id: 'theirs', doc: { _id: 'theirs', createdBy: 'someone-else' } }
        ]
      }
    }
  })

  it('serves only in-scope documents even though CouchDB answered with both', async () => {
    // The response filter is a SECOND line of defence — this proves it is actually wired in, not
    // just tested in isolation.
    const res = mkRes()
    await route(mkReq('GET', '/_changes'), res)
    expect(res.body.results.map(r => r.id)).toEqual(['mine'])
    expect(res.body.last_seq).toBe('99-abc')
  })

  it('applies the SERVER\'s selector upstream, and ignores the one the device sent', async () => {
    const res = mkRes()
    await route(mkReq('GET', '/_changes', { query: { selector: JSON.stringify({ _id: { $gt: null } }), filter: 'evil' } }), res)
    const call = axiosCalls.find(c => String(c.url).endsWith('/_changes'))
    expect(call.method).toBe('POST')
    expect(call.data.selector.$or).toBeDefined()
    // The device's own filter/selector never reaches CouchDB.
    expect(call.params.filter).toBe('_selector')
    expect(call.params.selector).toBeUndefined()
  })

  it('forces include_docs, or there would be nothing to check', async () => {
    await route(mkReq('GET', '/_changes'), mkRes())
    const call = axiosCalls.find(c => String(c.url).endsWith('/_changes'))
    expect(call.params.include_docs).toBe(true)
  })

  it('forces a normal feed, so nothing holds a connection open through the proxy', async () => {
    await route(mkReq('GET', '/_changes', { query: { feed: 'continuous', heartbeat: '10000' } }), mkRes())
    const call = axiosCalls.find(c => String(c.url).endsWith('/_changes'))
    expect(call.params.feed).toBe('normal')
    expect(call.params.heartbeat).toBeUndefined()
  })

  it('caps limit and passes since through', async () => {
    await route(mkReq('GET', '/_changes', { query: { since: '42-x', limit: '999999' } }), mkRes())
    const call = axiosCalls.find(c => String(c.url).endsWith('/_changes'))
    expect(call.params.since).toBe('42-x')
    expect(call.params.limit).toBeLessThanOrEqual(1000)
  })
})

describe('_bulk_get', () => {
  it('replaces an out-of-scope document with a not-found', async () => {
    upstreamResponse = {
      status: 200,
      data: {
        results: [
          { id: 'mine', docs: [{ ok: { _id: 'mine', _rev: '1-x', createdBy: ME } }] },
          { id: 'theirs', docs: [{ ok: { _id: 'theirs', _rev: '1-y', createdBy: 'someone-else' } }] }
        ]
      }
    }
    const res = mkRes()
    await route(mkReq('POST', '/_bulk_get', { body: { docs: [{ id: 'mine' }, { id: 'theirs' }] } }), res)
    expect(JSON.stringify(res.body)).not.toContain('someone-else')
    expect(res.body.results.find(r => r.id === 'theirs').docs[0].error).toBeDefined()
  })
})

describe('the keyed _all_docs', () => {
  it('asks CouchDB for conflict revisions, or a re-onboarded device can never merge one', async () => {
    // `conflicts` must be set server-side: without it `_all_docs` returns only the winning revision
    // and the device cannot merge a conflicted response (`resolveResponseConflicts`).
    upstreamResponse = { status: 200, data: { total_rows: 0, offset: 0, rows: [] } }
    await route(mkReq('POST', '/_all_docs', { body: { keys: ['mine'] } }), mkRes())
    const call = axiosCalls.find(c => String(c.url).endsWith('/_all_docs'))
    expect(call.params.include_docs).toBe(true)
    expect(call.params.conflicts).toBe(true)
  })

  it('relays _conflicts to the device on an in-scope row', async () => {
    // Asking upstream is only half of it. `filterAllDocsBody` returns an in-scope row untouched, so
    // the rev ids survive — this pins that, because stripping them would make the request above
    // pointless while every other test still passed.
    upstreamResponse = {
      status: 200,
      data: {
        total_rows: 1,
        offset: 0,
        rows: [
          { id: 'mine', key: 'mine', value: { rev: '2-x' }, doc: { _id: 'mine', _rev: '2-x', createdBy: ME, _conflicts: ['2-y'] } }
        ]
      }
    }
    const res = mkRes()
    await route(mkReq('POST', '/_all_docs', { body: { keys: ['mine'] } }), res)
    expect(res.body.rows[0].doc._conflicts).toEqual(['2-y'])
  })
})

describe('the push path', () => {
  it('passes _bulk_docs through unfiltered — write integrity is the roster guard\'s job', async () => {
    upstreamResponse = { status: 201, data: [{ ok: true, id: 'r1', rev: '2-x' }] }
    const res = mkRes()
    await route(mkReq('POST', '/_bulk_docs', { body: { docs: [{ _id: 'r1', createdBy: ME }] } }), res)
    expect(res.statusCode).toBe(201)
    expect(res.body).toEqual([{ ok: true, id: 'r1', rev: '2-x' }])
  })

  it('relays a per-document `forbidden` from the guard, which arrives in the BODY not the status', async () => {
    upstreamResponse = { status: 201, data: [{ id: 'r1', error: 'forbidden', reason: 'A record cannot be attributed to another user.' }] }
    const res = mkRes()
    await route(mkReq('POST', '/_bulk_docs', { body: {} }), res)
    expect(res.body[0].error).toBe('forbidden')
  })

  it('allows _revs_diff', async () => {
    const res = mkRes()
    await route(mkReq('POST', '/_revs_diff', { body: { r1: ['1-x'] } }), res)
    expect(res.statusCode).toBe(200)
  })
})

describe('the upstream credential', () => {
  it('authenticates as the USER, never as the CouchDB admin', async () => {
    // Proxying as admin would make `userCtx.roles` `_admin`, and the roster guard would stop
    // enforcing provenance — SEC-6 would regress without a single test failing elsewhere.
    await route(mkReq('POST', '/_revs_diff', { body: {} }), mkRes())
    const call = axiosCalls.find(c => String(c.url).includes('/_revs_diff'))
    const decoded = Buffer.from(String(call.headers.Authorization).replace('Basic ', ''), 'base64').toString()
    expect(decoded.startsWith('apiSyncUser-')).toBe(true)
    expect(decoded).not.toContain('admin:password')
  })

  it('strips the admin credentials out of T_COUCHDB_ENDPOINT for every GROUP-database request', async () => {
    // Group-database requests carry the per-user Basic header, never the admin credential; the
    // `_users` write is the one exception (see the `_users` test below).
    await route(mkReq('POST', '/_revs_diff', { body: {} }), mkRes())
    const groupCalls = axiosCalls.filter(call => !String(call.url).includes('/_users/'))
    expect(groupCalls.length).toBeGreaterThan(0)
    for (const call of groupCalls) {
      expect(String(call.url)).not.toContain('admin:password')
    }
  })

  it('creates the account once and reuses it from the trust doc', async () => {
    await route(mkReq('POST', '/_revs_diff', { body: {} }), mkRes())
    expect(trustDoc.apiSyncCredential.name).toBe(`apiSyncUser-group-demo-${ME}`)
    const created = axiosCalls.filter(c => String(c.url).includes('/_users/')).length
    axiosCalls = []
    await route(mkReq('POST', '/_revs_diff', { body: {} }), mkRes())
    expect(created).toBeGreaterThan(0)
    expect(axiosCalls.filter(c => String(c.url).includes('/_users/'))).toEqual([])
  })

  it('never sends the CouchDB password back to the device', async () => {
    upstreamResponse = { status: 200, data: { db_name: 'group-demo', update_seq: '99-abc' } }
    const res = mkRes()
    await route(mkReq('GET', '/'), res)
    expect(JSON.stringify(res.body)).not.toContain('apiSyncUser')
    expect(JSON.stringify(res.body)).not.toContain('password')
  })
})

describe('the path shapes Express actually delivers', () => {
  // Express 5 hands a named wildcard back as an array of segments; an older shape gives a string.
  // Getting this wrong silently turns every request into `/` — which the allow-list PERMITS, so the
  // failure would look like "sync does nothing" rather than an error.
  it('reads an array wildcard', async () => {
    const res = mkRes()
    await route({ method: 'GET', params: { groupId: 'group-demo', couchPath: ['_local', 'abc'] }, query: {}, body: {}, userProfileId: ME }, res)
    expect(res.statusCode).toBe(200)
    const call = axiosCalls.find(c => String(c.url).includes('_local'))
    expect(String(call.url)).toContain('/_local/abc')
  })

  it('reads a string wildcard', async () => {
    const res = mkRes()
    await route({ method: 'GET', params: { groupId: 'group-demo', couchPath: '_changes' }, query: {}, body: {}, userProfileId: ME }, res)
    expect(res.statusCode).toBe(200)
  })

  it('treats an array that escapes the database as a refusal', async () => {
    const res = mkRes()
    await route({ method: 'GET', params: { groupId: 'group-demo', couchPath: ['..', '_users', '_all_docs'] }, query: {}, body: {}, userProfileId: ME }, res)
    expect(res.statusCode).toBe(403)
  })
})

/**
 * Strip LINE comments before asserting on source. A block-comment sweep swallows the file on one
 * unbalanced JSDoc, and `.*$` does not reach past a carriage return - this repo is CRLF.
 */
function stripComments (text) {
  const lines = text.split(NEWLINE_RE)
  return lines.filter(line => !COMMENT_RE.test(line)).join('\n')
}
const NEWLINE_RE = /\r?\n/
const COMMENT_RE = /^\s*(\/\/|\*|\/\*)/

describe('the request it makes upstream', () => {
  it('never follows a redirect, on either the _changes path or the generic one', () => {
    // Axios re-sends the upstream Basic header on redirects, so both call sites must disable them.
    // Source assertion with comments stripped first, or this note counts as a third occurrence.
    const raw = require('fs').readFileSync(require('path').join(__dirname, 'group-sync-proxy.js'), 'utf8')
    const source = stripComments(raw)
    // Every axios request site in the module, not just the two that talk to the group database: the
    // `_users` writes carry the ADMIN credential, so a redirect there is the worse leak of the two.
    const sites = source.match(/axios(\.post|\.put|\.get)?\(/g) || []
    expect(sites.length).toBeGreaterThan(0)
    expect((source.match(/maxRedirects: 0/g) || []).length).toBe(sites.length)
  })

  it('authenticates the _users write that creates the per-user CouchDB account', async () => {
    // Group-database URLs have admin credentials stripped, but the `_users` account creation needs
    // them (no per-user credential exists yet); stripped, the account would lack its sync role.
    trustDoc = { _id: `user-trust:${ME}`, syncTrustState: 'trusted' }
    await route(mkReq('GET', '/'), mkRes())
    const userWrites = axiosCalls.filter(call => String(call.url).includes('/_users/'))
    expect(userWrites.length).toBeGreaterThan(0)
    for (const write of userWrites) {
      expect(write.url).toContain('admin:password@')
    }
  })

  it('still strips the admin credentials from the group-database requests', async () => {
    trustDoc = { _id: `user-trust:${ME}`, syncTrustState: 'trusted', apiSyncCouchPassword: 'pw' }
    await route(mkReq('GET', '/'), mkRes())
    // The `_users` write carries the group in the account name, and is meant to be admin-authenticated.
    const groupReads = axiosCalls.filter(call => String(call.url).includes('group-demo') && !String(call.url).includes('/_users/'))
    expect(groupReads.length).toBeGreaterThan(0)
    for (const read of groupReads) {
      expect(read.url).not.toContain('admin:password@')
    }
  })
})

describe('the hot path does not read the same documents on every request', () => {
  // One replication is dozens of requests; the cache must avoid re-resolving the credential and
  // re-reading the device doc. Asserts the reads, not timing.
  it('resolves the CouchDB credential once across a burst of requests', async () => {
    await Promise.all([
      route(mkReq('GET', '/'), mkRes()),
      route(mkReq('GET', '/'), mkRes()),
      route(mkReq('GET', '/'), mkRes())
    ])
    const trustReads = dbGets.filter(id => String(id).startsWith('user-trust:'))
    expect(trustReads).toHaveLength(1)
  })

  it('does not read the device document just to find out the stamp is not due', async () => {
    const withDevice = { deviceCredential: { deviceId: 'device-1' } }
    await route(mkReq('GET', '/', withDevice), mkRes())
    const firstStampReads = dbGets.filter(id => id === 'device-1').length
    dbGets = []
    await route(mkReq('GET', '/', withDevice), mkRes())
    await new Promise(resolve => setImmediate(resolve))
    expect(firstStampReads).toBe(1)
    expect(dbGets.filter(id => id === 'device-1')).toHaveLength(0)
  })
})

describe('the new_edits:false push when the stored records cannot be read', () => {
  it('forwards nothing and fails the push, never admitting the batch unjudged', async () => {
    const axios = require('axios')
    axios.post.mockImplementationOnce((url) => { axiosCalls.push({ method: 'POST', url }); return Promise.reject(new Error('ECONNRESET')) })
    const res = mkRes()
    await route(mkReq('POST', '/_bulk_docs', { body: { new_edits: false, docs: [{ _id: 'r1', _rev: '1-a', _revisions: { start: 1, ids: ['a'] }, createdBy: ME }] } }), res)
    expect(axiosCalls.filter(c => String(c.url).endsWith('/_bulk_docs'))).toEqual([])
    expect(res.statusCode).toBe(500)
  })
})
