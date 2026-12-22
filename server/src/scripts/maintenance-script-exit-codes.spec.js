/**
 * A maintenance script whose work failed must exit non-zero (the upgrade runner records exit 0 as `ran`).
 * Exception: a row the database refuses (forbidden/unauthorized) is logged and exits 0, as a re-run cannot help.
 * Each script runs as a real process against a stub CouchDB. Admit case first.
 */
const http = require('http')
const path = require('path')
const { execFile } = require('child_process')

function stubCouch (handler) {
  const seen = []
  const server = http.createServer((req, res) => {
    let body = ''
    req.on('data', c => { body += c })
    req.on('end', () => {
      seen.push(req.method + ' ' + req.url)
      const send = (code, obj) => { const text = JSON.stringify(obj); res.writeHead(code, { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(text) }); res.end(text) }
      const url = new URL(req.url, 'http://x')
      // PouchDB's own setup request for a database.
      if (req.method === 'GET' && /^\/[^/]+\/?$/.test(url.pathname) && url.pathname !== '/_up') { return send(200, { db_name: url.pathname.replace(/\//g, '') }) }
      handler({ req, url, body, send })
    })
  })
  return new Promise(resolve => server.listen(0, '127.0.0.1', () => resolve({ server, seen })))
}

function run (script, args, port) {
  return new Promise(resolve => {
    execFile('node', [path.join(__dirname, script), ...args], {
      env: { ...process.env, T_COUCHDB_ENDPOINT: `http://127.0.0.1:${port}/`, BACKFILL_PAUSE_MS: '0', BACKFILL_RETRY_MS: '10', BACKFILL_RETRIES: '0' },
      timeout: 30000
    }, (error, stdout, stderr) => resolve({ code: error ? error.code : 0, stdout, stderr }))
  })
}

let stub
afterEach(() => stub && new Promise(resolve => stub.server.close(resolve)))

describe('install-roster-guard.js', () => {
  const guard = (status) => ({ url, send }) => url.pathname.includes('roster-guard')
    ? (status === 404 ? send(404, { error: 'not_found', reason: 'missing' }) : send(500, { error: 'internal', reason: 'boom' }))
    : send(404, { error: 'not_found' })

  it('exits 0 when the group is readable (admit case)', async () => {
    stub = await stubCouch(guard(404))
    const out = await run('install-roster-guard.js', ['group-x'], stub.server.address().port)
    expect(out.stdout).toContain('group-x | created')
    expect(out.code).toBe(0)
  })

  it('exits non-zero when a group fails', async () => {
    stub = await stubCouch(guard(500))
    const out = await run('install-roster-guard.js', ['group-x'], stub.server.address().port)
    expect(out.stdout).toContain('FAIL group-x')
    expect(out.code).not.toBe(0)
  })
})

describe('heal-media-permission.js --write', () => {
  const groups = [
    { _id: 'group-a', _rev: '1-a', roles: [{ role: 'Admin', permissions: ['can_access_media'] }] },
    { _id: 'group-b', _rev: '1-b', roles: [{ role: 'Admin', permissions: ['can_access_media'] }] }
  ]
  const couch = ({ allDocs = 200, failPut = null } = {}) => ({ req, url, send }) => {
    if (url.pathname === '/groups/_all_docs') {
      return allDocs === 200 ? send(200, { rows: groups.map(doc => ({ id: doc._id, doc })) }) : send(allDocs, { error: 'internal', reason: 'down' })
    }
    if (req.method === 'PUT' && url.pathname.startsWith('/groups/')) {
      const id = decodeURIComponent(url.pathname.slice('/groups/'.length))
      return id === failPut ? send(409, { error: 'conflict', reason: 'Document update conflict.' }) : send(201, { ok: true, id, rev: '2-x' })
    }
    send(404, { error: 'not_found' })
  }

  it('exits 0 when every group is healed (admit case)', async () => {
    stub = await stubCouch(couch())
    const out = await run('heal-media-permission.js', ['--write'], stub.server.address().port)
    expect(stub.seen.filter(r => r.startsWith('PUT /groups/'))).toHaveLength(2)
    expect(out.code).toBe(0)
  })

  it('exits non-zero when the groups database cannot be read', async () => {
    stub = await stubCouch(couch({ allDocs: 500 }))
    const out = await run('heal-media-permission.js', ['--write'], stub.server.address().port)
    expect(out.code).not.toBe(0)
  })

  it('exits non-zero when one group cannot be saved, after still healing the others', async () => {
    stub = await stubCouch(couch({ failPut: 'group-a' }))
    const out = await run('heal-media-permission.js', ['--write'], stub.server.address().port)
    expect(stub.seen.some(r => r.startsWith('PUT /groups/group-b'))).toBe(true)
    expect(out.stdout).toContain('FAIL group-a')
    expect(out.code).not.toBe(0)
  })
})

// sp1-backfill-created-by.js and rename-location-level.js share the _all_docs/_bulk_docs shape.
// `conflictOnce`: that id's first write answers 409 and its stored copy moves on (`latest` is what a
// re-read then returns). `rowError`: that id's write fails with an error that is neither a refusal nor a conflict.
function bulkCouch (group, docs, { refuse = null, conflictOnce = null, latest = null, rowError = null } = {}) {
  let conflicted = false
  return ({ req, url, body, send }) => {
    if (req.method === 'GET' && conflictOnce && url.pathname === `/${group}/${conflictOnce}`) {
      return send(200, latest)
    }
    if (url.pathname === '/_up') { return send(200, { status: 'ok' }) }
    if (url.pathname === `/${group}/_design/responsesByFormId/_view/responsesByFormId`) {
      return send(200, { rows: docs.filter(d => d.form && d.form.id === 'user-profile').map(d => ({ id: d._id, key: 'user-profile', value: true })) })
    }
    if (url.pathname === `/${group}/_all_docs`) {
      const start = url.searchParams.get('startkey')
      const limit = Number(url.searchParams.get('limit'))
      const from = start ? docs.findIndex(d => d._id === JSON.parse(start)) : 0
      return send(200, { rows: docs.slice(from, from + limit).map(d => ({ id: d._id, key: d._id, doc: d })) })
    }
    if (url.pathname === `/${group}/_bulk_docs`) {
      return send(201, JSON.parse(body).docs.map(d => {
        if (d._id === refuse) { return { id: d._id, error: 'forbidden', reason: 'refused by validator' } }
        if (d._id === rowError) { return { id: d._id, error: 'unknown_error', reason: 'boom' } }
        if (d._id === conflictOnce && !conflicted) { conflicted = true; return { id: d._id, error: 'conflict', reason: 'Document update conflict.' } }
        if (d._id === conflictOnce && d._rev !== latest._rev) { return { id: d._id, error: 'conflict', reason: 'stale rev' } }
        return { ok: true, id: d._id, rev: '2-b' }
      }))
    }
    send(404, { error: 'not_found', reason: url.pathname })
  }
}

describe('sp1-backfill-created-by.js --write', () => {
  const response = (id, userProfileId) => ({ _id: id, _rev: '1-a', collection: 'TangyFormResponse', form: { id: 'class-registration' }, items: [{ inputs: [{ name: 'userProfileId', value: userProfileId }] }] })
  const docs = () => [
    { _id: 'p1', _rev: '1-a', collection: 'TangyFormResponse', form: { id: 'user-profile' }, items: [] },
    response('r1', 'p1'),
    response('r2', 'p1')
  ]

  it('exits 0 when every row is written (admit case)', async () => {
    stub = await stubCouch(bulkCouch('group-t', docs()))
    const out = await run('sp1-backfill-created-by.js', ['group-t', '--write'], stub.server.address().port)
    expect(out.stdout).toContain('wrote 2 of 2 doc(s).')
    expect(out.code).toBe(0)
  })

  // Owner ruling 11-17: a refusal is permanent -- a re-run cannot change it -- so it is logged and
  // counted and the run carries on and succeeds; exiting non-zero would re-run the upgrade every boot.
  it('logs a refused row, carries on, and exits 0', async () => {
    stub = await stubCouch(bulkCouch('group-t', docs(), { refuse: 'r2' }))
    const out = await run('sp1-backfill-created-by.js', ['group-t', '--write'], stub.server.address().port)
    expect(out.stdout).toContain('r2: forbidden (refused by validator)')
    expect(out.stdout).toContain('wrote 1 of 2 doc(s).')
    expect(out.stdout).toContain('refused: 1')
    expect(out.code).toBe(0)
  })

  it('a conflict re-reads the latest revision, stamps it, and writes it', async () => {
    const latest = { ...response('r2', 'p1'), _rev: '2-other', note: 'edited meanwhile' }
    stub = await stubCouch(bulkCouch('group-t', docs(), { conflictOnce: 'r2', latest }))
    const out = await run('sp1-backfill-created-by.js', ['group-t', '--write'], stub.server.address().port)
    expect(stub.seen).toContain('GET /group-t/r2')
    expect(out.stdout).toContain('wrote 2 of 2 doc(s).')
    expect(out.code).toBe(0)
  })

  it('a conflict whose latest revision is already stamped is left alone', async () => {
    const latest = { ...response('r2', 'p1'), _rev: '2-other', createdBy: 'someone-else' }
    stub = await stubCouch(bulkCouch('group-t', docs(), { conflictOnce: 'r2', latest }))
    const out = await run('sp1-backfill-created-by.js', ['group-t', '--write'], stub.server.address().port)
    expect(stub.seen.filter(r => r === 'POST /group-t/_bulk_docs')).toHaveLength(1)
    expect(out.stdout).toContain('wrote 1 of 2 doc(s).')
    expect(out.code).toBe(0)
  })

  it('exits non-zero when a row fails for any other reason', async () => {
    stub = await stubCouch(bulkCouch('group-t', docs(), { rowError: 'r2' }))
    const out = await run('sp1-backfill-created-by.js', ['group-t', '--write'], stub.server.address().port)
    expect(out.stdout).toContain('r2: unknown_error (boom)')
    expect(out.code).not.toBe(0)
  })
})

describe('rename-location-level.js --write', () => {
  const docs = () => [
    { _id: 'a', _rev: '1-a', location: { Ward: 'w1' } },
    { _id: 'b', _rev: '1-b', location: { Ward: 'w2' } }
  ]

  it('exits 0 when every row is written (admit case)', async () => {
    stub = await stubCouch(bulkCouch('group-r', docs()))
    const out = await run('rename-location-level.js', ['group-r', 'Ward', 'Shehia', '--write'], stub.server.address().port)
    expect(out.stdout).toContain('wrote 2 of 2 doc(s).')
    expect(out.code).toBe(0)
  })

  it('exits non-zero when _bulk_docs refuses a row', async () => {
    stub = await stubCouch(bulkCouch('group-r', docs(), { refuse: 'b' }))
    const out = await run('rename-location-level.js', ['group-r', 'Ward', 'Shehia', '--write'], stub.server.address().port)
    expect(out.stdout).toContain('wrote 1 of 2 doc(s).')
    expect(out.code).not.toBe(0)
  })
})
