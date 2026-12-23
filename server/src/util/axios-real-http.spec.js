/**
 * The CouchDB callers over a real HTTP server with the installed axios. Other specs mock axios, so
 * they cannot see a change in the library itself.
 */
const http = require('http')
const createGroupDatabase = require('../create-group-database.js')
const editorCouchProxy = require('../routes/editor-couch-proxy.js')
const axios = require('axios')

const G = 'group-6559da27'
let server
let elsewhere
let seen
let strayRequests
let reply
let savedEndpoint

const listen = (handler) => new Promise(resolve => {
  const s = http.createServer(handler)
  s.listen(0, '127.0.0.1', () => resolve(s))
})
const close = (s) => new Promise(resolve => { s.closeAllConnections(); s.close(resolve) })

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}
const mkReq = (method, couchPath, over = {}) => ({ method, params: { groupId: G, db: G, couchPath }, query: {}, body: {}, ...over })

beforeAll(async () => {
  savedEndpoint = process.env.T_COUCHDB_ENDPOINT
  elsewhere = await listen((req, res) => { strayRequests.push(req.headers); res.end('{}') })
  server = await listen((req, res) => {
    let body = ''
    req.on('data', d => { body += d })
    req.on('end', () => {
      const url = new URL(req.url, 'http://x')
      seen.push({ method: req.method, path: url.pathname, query: Object.fromEntries(url.searchParams), auth: req.headers.authorization, type: req.headers['content-type'], body: body && JSON.parse(body) })
      const { status = 200, headers = {}, json = { ok: true } } = reply(req) || {}
      res.writeHead(status, { 'content-type': 'application/json', ...headers })
      res.end(JSON.stringify(json))
    })
  })
  process.env.T_COUCHDB_ENDPOINT = `http://admin:p%40ss@127.0.0.1:${server.address().port}/`
})

afterAll(async () => {
  if (savedEndpoint === undefined) { delete process.env.T_COUCHDB_ENDPOINT } else { process.env.T_COUCHDB_ENDPOINT = savedEndpoint }
  await Promise.all([close(server), close(elsewhere)])
})

beforeEach(() => { seen = []; strayRequests = []; reply = () => ({}) })

const BASIC = 'Basic ' + Buffer.from('admin:p@ss').toString('base64')

describe('group database creation', () => {
  it('sends the URL credentials, the shard count and the JSON security document', async () => {
    await createGroupDatabase(G, '', true)
    expect(seen.map(r => [r.method, r.path])).toEqual([['PUT', `/${G}`], ['PUT', `/${G}/_security`]])
    expect(seen[0].query).toEqual({ q: '8' })
    expect(seen[1].auth).toBe(BASIC)
    expect(seen[1].type).toMatch(/^application\/json/)
    expect(seen[1].body.members.roles).toEqual(['member-sitewide', `member-${G}`, `sync-${G}`])
  })

  it('still writes the security document when the database exists', async () => {
    reply = (req) => req.url.endsWith('_security') ? {} : { status: 412, json: { error: 'file_exists' } }
    await createGroupDatabase(G)
    expect(seen).toHaveLength(2)
  })

  it('rejects when the security document is refused', async () => {
    reply = () => ({ status: 401, json: { error: 'unauthorized' } })
    await expect(createGroupDatabase(G)).rejects.toMatchObject({ response: { status: 401 } })
  })
})

describe('editor couch proxy', () => {
  it('passes the query, the parsed JSON and the encoded path through', async () => {
    reply = () => ({ json: { _id: 'doc id', n: 1 } })
    const res = mkRes()
    await editorCouchProxy(mkReq('GET', 'doc id', { query: { revs_info: 'true' } }), res)
    expect(seen[0]).toMatchObject({ method: 'GET', path: `/${G}/doc%20id`, query: { revs_info: 'true' }, auth: BASIC })
    expect([res.statusCode, res.body]).toEqual([200, { _id: 'doc id', n: 1 }])
  })

  it('hands an upstream error status and body to the caller', async () => {
    reply = () => ({ status: 404, json: { error: 'not_found' } })
    const res = mkRes()
    await editorCouchProxy(mkReq('GET', 'missing'), res)
    expect([res.statusCode, res.body]).toEqual([404, { error: 'not_found' }])
  })

  it('does not follow a redirect to another host', async () => {
    reply = () => ({ status: 302, headers: { location: `http://127.0.0.1:${elsewhere.address().port}/steal` } })
    const res = mkRes()
    await editorCouchProxy(mkReq('GET', 'doc-1'), res)
    expect(res.statusCode).toBe(302)
    expect(strayRequests).toEqual([])
  })
})

describe('the client created with a base URL', () => {
  it('joins the path, serialises params and keeps default headers', async () => {
    const client = axios.create({ baseURL: `http://127.0.0.1:${server.address().port}`, headers: { authorization: 'token-1' } })
    await client.get('/db/_all_docs', { params: { limit: 5, include_docs: true } })
    expect(seen[0]).toMatchObject({ path: '/db/_all_docs', query: { limit: '5', include_docs: 'true' }, auth: 'token-1' })
  })
})
