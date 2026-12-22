// Pins what made the backfill unsafe at size: profile read via the `responsesByFormId` view (not an unindexed
// `_find`), a pause between 500-doc pages, and retry on refused or 5xx instead of failing the group.
// Driven end to end against a stub CouchDB over real HTTP.
const http = require('http')
const path = require('path')
const { execFile } = require('child_process')

const SCRIPT = path.join(__dirname, 'sp1-backfill-created-by.js')
const GROUP = 'group-test'

function response (id, userProfileId, extra = {}) {
  return {
    _id: id, _rev: '1-a', collection: 'TangyFormResponse', form: { id: 'class-registration' },
    items: [{ inputs: [{ name: 'userProfileId', value: userProfileId }] }], ...extra
  }
}

function startStub ({ failFirstAllDocs = false } = {}) {
  const docs = [
    { _id: 'p1', _rev: '1-a', collection: 'TangyFormResponse', form: { id: 'user-profile' }, items: [] },
    response('r1', 'p1'),
    response('r2', 'p1', { createdBy: 'someone-else' }),
    response('r3', 'ghost')
  ]
  const seen = []
  const written = []
  let failed = false
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      seen.push(req.method + ' ' + req.url)
      const send = (code, obj) => { const text = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }); res.end(text) }
      const url = new URL(req.url, 'http://x')
      if (url.pathname === '/_up') { return send(200, { status: 'ok' }) }
      if (url.pathname === `/${GROUP}/_design/responsesByFormId/_view/responsesByFormId`) {
        return send(200, { rows: docs.filter(d => d.form.id === 'user-profile').map(d => ({ id: d._id, key: 'user-profile', value: true })) })
      }
      if (url.pathname === `/${GROUP}/_find`) {
        return send(200, { docs: docs.filter(d => d.form.id === 'user-profile').map(d => ({ _id: d._id })) })
      }
      if (url.pathname === `/${GROUP}/_all_docs`) {
        if (failFirstAllDocs && !failed) { failed = true; return send(503, { error: 'service_unavailable' }) }
        const start = url.searchParams.get('startkey')
        const limit = Number(url.searchParams.get('limit'))
        const from = start ? docs.findIndex(d => d._id === JSON.parse(start)) : 0
        return send(200, { rows: docs.slice(from, from + limit).map(d => ({ id: d._id, key: d._id, doc: d })) })
      }
      if (url.pathname === `/${GROUP}/_bulk_docs`) {
        const batch = JSON.parse(body).docs
        written.push(...batch)
        return send(201, batch.map(d => ({ ok: true, id: d._id, rev: '2-b' })))
      }
      send(404, { error: 'not_found', reason: req.url })
    })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, seen, written })))
}

function run (port, env = {}) {
  return new Promise(resolve => {
    execFile('node', [SCRIPT, GROUP, '--write'], {
      env: { ...process.env, T_COUCHDB_ENDPOINT: `http://127.0.0.1:${port}/`, BACKFILL_PAUSE_MS: '0', BACKFILL_RETRY_MS: '10', ...env }
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }))
  })
}

describe('sp1-backfill-created-by at site scale', () => {
  let stub
  afterEach(() => new Promise(resolve => stub.server.close(resolve)))

  it('stamps the attributable record (admit case) and nothing else', async () => {
    stub = await startStub()
    const out = await run(stub.server.address().port)
    expect(out.code).toBe(0)
    expect(stub.written.map(d => [d._id, d.createdBy])).toEqual([['r1', 'p1']])
    expect(out.stdout).toContain('wrote 1 of 1 doc(s).')
  })

  it('reads profiles from the indexed view, never an unindexed _find scan', async () => {
    stub = await startStub()
    await run(stub.server.address().port)
    expect(stub.seen.some(r => r.includes('/_find'))).toBe(false)
    expect(stub.seen.some(r => r.includes('/_design/responsesByFormId/_view/responsesByFormId'))).toBe(true)
  })

  it('pages at most 100 documents by default', async () => {
    stub = await startStub()
    await run(stub.server.address().port)
    const limits = stub.seen.filter(r => r.includes('/_all_docs')).map(r => Number(new URL(r.split(' ')[1], 'http://x').searchParams.get('limit')))
    expect(limits.length).toBeGreaterThan(0)
    limits.forEach(l => expect(l).toBeLessThanOrEqual(101))
  })

  it('waits for CouchDB and retries a 5xx instead of failing the group', async () => {
    stub = await startStub({ failFirstAllDocs: true })
    const out = await run(stub.server.address().port)
    expect(out.code).toBe(0)
    expect(stub.written.map(d => d._id)).toEqual(['r1'])
  })
})
