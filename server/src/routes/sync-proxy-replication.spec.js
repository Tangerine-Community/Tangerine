/**
 * Admit case: a real PouchDB replication completes through the proxy's allow-list (a first pull issues a keyed `_all_docs`).
 * Drives the client's own PouchDB against a fake CouchDB and judges every request with the real allow-list; nothing is mocked.
 */
const path = require('path')
const http = require('http')
const os = require('os')
const fs = require('fs')
const express = require('express')

const { classifySyncRequest } = require('../security/sync-proxy-policy.js')
const { filterAllDocsBody, filterBulkGetBody, filterChangesBody, filterSingleDocBody } = require('../security/sync-proxy-filter.js')

// The client's PouchDB, not the server's. They are different versions (the client is pinned to a
// fork at 7.0.0-prerelease) and it is the client's replicator whose request sequence has to fit
// through the proxy. Resolved by path because it is a different package tree.
const CLIENT_POUCHDB = path.resolve(__dirname, '../../../client/node_modules/pouchdb')

const ME = 'user-profile-me'
const DETAILS = {
  createdByUserId: ME,
  pullOwnRecordsOnly: true,
  deviceSyncLocations: [],
  collectedAtLocations: [],
  syncCreatedByMe: true,
  formInfos: []
}

/**
 * A fake CouchDB that answers the handful of endpoints replication uses, wrapped in the REAL
 * allow-list and the REAL response filters — i.e. the proxy's two security decisions, without the
 * credential plumbing that `group-sync-proxy.spec.js` already covers.
 */
function startFakeCouch (docs) {
  const byId = {}
  for (const doc of docs) { byId[doc._id] = doc }
  let seq = 0
  const changes = docs.map(doc => ({ seq: ++seq, id: doc._id, changes: [{ rev: doc._rev }], doc }))

  const seen = []
  const app = express()
  app.use(express.json({ limit: '10mb' }))

  app.all('/db{/*couchPath}', (req, res) => {
    const raw = req.params.couchPath
    const sub = '/' + (Array.isArray(raw) ? raw.join('/') : String(raw == null ? '' : raw))

    const verdict = classifySyncRequest(req.method, sub, req.body)
    seen.push({ method: req.method, path: sub, body: req.body, allowed: verdict.allowed })
    if (!verdict.allowed) {
      return res.status(403).send({ error: 'forbidden', reason: 'Not a permitted replication request.' })
    }

    if (sub === '/') { return res.send({ db_name: 'demo', update_seq: seq, doc_count: docs.length }) }

    if (sub === '/_changes') {
      // Honour `since`, or the replicator is handed the same batch forever and never finishes. The
      // proxy re-issues this as a POST upstream; what matters here is that the feed advances.
      const since = Number(req.query.since || (req.body && req.body.since) || 0) || 0
      const batch = changes.filter(c => c.seq > since)
      return res.send(filterChangesBody({ results: batch, last_seq: seq, pending: 0 }, DETAILS))
    }

    if (sub === '/_all_docs') {
      // The proxy forces include_docs upstream so there is something to scope-check; mirror that.
      const keys = req.body.keys
      const rows = keys.map(k => byId[k]
        ? { id: k, key: k, value: { rev: byId[k]._rev }, doc: byId[k] }
        : { key: k, error: 'not_found' })
      return res.send(filterAllDocsBody({ total_rows: docs.length, offset: 0, rows }, DETAILS))
    }

    if (sub === '/_bulk_get') {
      const wanted = (req.body && req.body.docs) || []
      return res.send(filterBulkGetBody({
        results: wanted.map(d => ({
          id: d.id,
          docs: byId[d.id] ? [{ ok: byId[d.id] }] : [{ error: { id: d.id, error: 'not_found', reason: 'missing' } }]
        }))
      }, DETAILS))
    }

    if (/^\/_local\//.test(sub)) {
      if (req.method === 'GET') { return res.status(404).send({ error: 'not_found', reason: 'missing' }) }
      return res.send({ ok: true, id: sub.slice(1), rev: '1-checkpoint' })
    }

    if (sub === '/_revs_diff') {
      const out = {}
      for (const id of Object.keys(req.body || {})) { out[id] = { missing: req.body[id] } }
      return res.send(out)
    }

    if (sub === '/_ensure_full_commit') { return res.send({ ok: true }) }

    if (req.method === 'GET' && /^\/[^_/][^/]*$/.test(sub)) {
      const doc = byId[sub.slice(1)]
      return doc
        ? res.send(filterSingleDocBody(doc, DETAILS))
        : res.status(404).send({ error: 'not_found', reason: 'missing' })
    }

    return res.status(404).send({ error: 'not_found', reason: 'no fake handler for ' + sub })
  })

  return new Promise(resolve => {
    const server = http.createServer(app)
    server.listen(0, () => resolve({ server, seen, url: `http://127.0.0.1:${server.address().port}/db` }))
  })
}

const MINE = n => ({ _id: `mine-${n}`, _rev: `1-aaaaaa${n}`, collection: 'TangyFormResponse', createdBy: ME, form: { id: 'f' } })
const THEIRS = n => ({ _id: `theirs-${n}`, _rev: `1-bbbbbb${n}`, collection: 'TangyFormResponse', createdBy: 'user-profile-someone-else', form: { id: 'f' } })

let PouchDB
let scratchDirs = []

beforeAll(() => {
  PouchDB = require(CLIENT_POUCHDB)
})

afterAll(async () => {
  for (const dir of scratchDirs) {
    try { fs.rmSync(dir, { recursive: true, force: true }) } catch (e) { /* best effort */ }
  }
})

function freshLocalDb () {
  const dir = path.join(os.tmpdir(), `sync-proxy-replication-${process.pid}-${scratchDirs.length}-${Math.random().toString(36).slice(2)}`)
  scratchDirs.push(dir)
  return new PouchDB(dir)
}

async function replicateThrough (docs) {
  const { server, seen, url } = await startFakeCouch(docs)
  const local = freshLocalDb()
  let info = null
  let error = null
  try {
    info = await local.replicate.from(url, { batch_size: 100, batches_limit: 1, retry: false })
  } catch (e) {
    error = e
  }
  const local_docs = await local.allDocs({ include_docs: true })
  // destroy(), not close(): a LevelDB handle left open keeps the Jest worker alive after the last
  // assertion and the run hangs instead of finishing.
  await local.destroy().catch(() => {})
  await new Promise(r => server.close(r))
  return { info, error, seen, rows: local_docs.rows }
}

describe('a real first pull, driven by the CLIENT\'s own PouchDB', () => {
  jest.setTimeout(60000)

  it('completes, and every request it made was on the allow-list', async () => {
    // THE ADMIT CASE. This is the assertion the sync-proxy specs never had: not "is X refused" but
    // "can a device still sync at all". It is what would have caught the keyed `_all_docs` refusal
    // before it reached a tablet.
    const { info, error, seen } = await replicateThrough([MINE(1), MINE(2), MINE(3)])

    const refused = seen.filter(r => !r.allowed)
    expect(refused.map(r => `${r.method} ${r.path}`)).toEqual([])
    expect(error).toBeNull()
    expect(info.ok).toBe(true)
  })

  it('actually lands the in-scope documents in the local database', async () => {
    // "Replication resolved" is not "the teacher can see her class". A pull that completes having
    // written nothing looks identical to a healthy one from the status object alone.
    const { rows } = await replicateThrough([MINE(1), MINE(2), MINE(3)])
    expect(rows.map(r => r.id).sort()).toEqual(['mine-1', 'mine-2', 'mine-3'])
  })

  it('issues the keyed _all_docs that pouchdb-replication always issues before _bulk_get', async () => {
    // Pins the reason the allow-list entry exists. `getRevisionOneDocs` fetches every generation-1
    // document in one keyed `_all_docs`; on a fresh device that is every document. If a PouchDB
    // upgrade ever stops doing this the entry could go — this test is how anyone would find out.
    const { seen } = await replicateThrough([MINE(1), MINE(2)])
    const allDocs = seen.filter(r => r.path === '/_all_docs')
    expect(allDocs.length).toBeGreaterThan(0)
    for (const call of allDocs) {
      expect(call.method).toBe('POST')
      expect(Array.isArray(call.body.keys)).toBe(true)
      expect(call.body.keys.length).toBeGreaterThan(0)
    }
  })

  it('never pulls another user\'s documents, even though they were in the feed', async () => {
    // The refusal side, asserted through the same real replication rather than against the filter in
    // isolation: whatever route the replicator takes to a document, scope still decides.
    const { rows, error } = await replicateThrough([MINE(1), THEIRS(1), MINE(2), THEIRS(2)])
    expect(error).toBeNull()
    expect(rows.map(r => r.id).sort()).toEqual(['mine-1', 'mine-2'])
    expect(JSON.stringify(rows)).not.toContain('someone-else')
  })

  it('completes a pull that has nothing in it for this user', async () => {
    const { error, rows } = await replicateThrough([THEIRS(1), THEIRS(2)])
    expect(error).toBeNull()
    expect(rows).toEqual([])
  })
})
