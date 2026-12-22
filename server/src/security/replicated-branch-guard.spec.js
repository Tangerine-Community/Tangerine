/**
 * A `new_edits: false` push whose rev path shares no revision becomes a new branch and reaches
 * `_design/roster-guard` with `oldDoc = null`. The proxy must find such branches first and run the
 * validator against the existing record. Drives the real route with CouchDB stubbed as a rev tree.
 */
const ME = 'user-profile-me'
const GROUP = 'group-demo'

// The server's records: winning body plus every revision in its tree.
const server = {
  core1: { doc: { _id: 'core1', _rev: '1-a', rosterOwned: true, createdBy: 'victim', name: 'Real' }, revs: ['1-a'] },
  // rec1 has two live leaves (2-b wins, 2-c is a conflict); 1-b0 is interior, its body compacted away.
  rec1: { doc: { _id: 'rec1', _rev: '2-b', _conflicts: ['2-c'], createdBy: 'victim', note: 'theirs' }, revs: ['1-b0', '2-b', '2-c'] },
  mine: { doc: { _id: 'mine', _rev: '1-m', createdBy: ME }, revs: ['1-m'] },
  open: { doc: { _id: 'open', _rev: '1-o' }, revs: ['1-o'] }
}

let forwarded = []
let upstreamPosts = []
jest.mock('axios', () => {
  const answer = (url, data) => {
    if (url.endsWith('/_all_docs')) {
      return { status: 200, data: { rows: data.keys.map(id => server[id] ? { id, key: id, value: { rev: server[id].doc._rev }, doc: server[id].doc } : { key: id, error: 'not_found' }) } }
    }
    if (url.endsWith('/_revs_diff')) {
      const out = {}
      for (const id of Object.keys(data)) {
        const missing = data[id].filter(rev => !(server[id] && server[id].revs.includes(rev)))
        if (missing.length) { out[id] = { missing } }
      }
      return { status: 200, data: out }
    }
    return { status: 200, data: { ok: true } }
  }
  const fn = jest.fn((config) => {
    if (config.url.endsWith('/_bulk_docs')) { forwarded.push(config.data); return Promise.resolve({ status: 201, data: [] }) }
    return Promise.resolve({ status: 200, data: { ok: true } })
  })
  fn.post = jest.fn((url, data) => { upstreamPosts.push(url); return Promise.resolve(answer(url, data)) })
  fn.put = jest.fn(() => Promise.resolve({ status: 201, data: { ok: true } }))
  fn.get = jest.fn(() => Promise.resolve({ status: 200, data: { _rev: '1-x' } }))
  return fn
})

jest.mock('../db.js', () => jest.fn().mockImplementation(() => ({
  get: () => Promise.resolve({ _id: `user-trust:${ME}`, syncTrustState: 'trusted' }),
  put: () => Promise.resolve({ ok: true })
})))

jest.mock('./pull-scope.js', () => ({
  ...jest.requireActual('./pull-scope.js'),
  resolveSyncDetails: async (groupId, userProfileId) => ({
    createdByUserId: userProfileId, pullOwnRecordsOnly: true, deviceSyncLocations: [], collectedAtLocations: [], syncCreatedByMe: true, formInfos: []
  })
}))

const route = require('../routes/group-sync-proxy.js')

function push (docs, newEdits = false) {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  const body = newEdits === 'absent' ? { docs } : { new_edits: newEdits, docs }
  return route({ method: 'POST', params: { groupId: GROUP, 0: '/_bulk_docs' }, query: {}, body, userProfileId: ME }, res).then(() => res)
}
// A branch that shares nothing with the server's tree: one revision, generation 50.
const disjoint = (id, body) => ({ _id: id, _rev: '50-z', _revisions: { start: 50, ids: ['z'] }, ...body })
const forwardedIds = () => forwarded.flatMap(b => b.docs.map(d => d._id))

beforeEach(() => {
  forwarded = []
  upstreamPosts = []
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:password@couchdb:5984/'
  require('./hot-path-cache.js').resetHotPathCache()
})

describe('a new_edits:false branch disjoint from the stored record is judged against that record', () => {
  it('refuses a roster-owned core rewritten as a fresh branch', async () => {
    const res = await push([disjoint('core1', { rosterOwned: false, createdBy: ME, name: 'Fake' })])
    expect(forwardedIds()).not.toContain('core1')
    expect(res.statusCode).toBe(201)
    expect(res.body).toEqual([expect.objectContaining({ id: 'core1', rev: '50-z', error: 'forbidden' })])
  })

  it('refuses another user\'s record re-attributed as a fresh branch', async () => {
    const res = await push([disjoint('rec1', { createdBy: ME, note: 'stolen' })])
    expect(forwardedIds()).not.toContain('rec1')
    expect(res.body[0]).toEqual(expect.objectContaining({ id: 'rec1', error: 'forbidden' }))
  })

  it('refuses a branch rooted at an interior revision (CouchDB has no body for it after compaction)', async () => {
    const res = await push([{ _id: 'rec1', _rev: '2-y', _revisions: { start: 2, ids: ['y', 'b0'] }, createdBy: ME, note: 'stolen' }])
    expect(forwardedIds()).toEqual([])
    expect(res.body).toEqual([expect.objectContaining({ id: 'rec1', rev: '2-y', error: 'forbidden' })])
  })

  it('cannot hide a disjoint branch behind a second copy of the same id that shares an ancestor', async () => {
    const res = await push([
      disjoint('rec1', { createdBy: ME, note: 'stolen' }),
      { _id: 'rec1', _rev: '3-y', _revisions: { start: 3, ids: ['y', 'b', 'b0'] }, createdBy: 'victim', note: 'relayed' }
    ])
    expect(forwarded.flatMap(b => b.docs.map(d => d._rev))).toEqual(['3-y'])
    expect(res.body).toEqual([expect.objectContaining({ id: 'rec1', rev: '50-z', error: 'forbidden' })])
  })

  it('in a mixed batch drops only the refused document and forwards the rest', async () => {
    const res = await push([
      disjoint('core1', { rosterOwned: false, name: 'Fake' }),
      { _id: 'new1', _rev: '1-n', _revisions: { start: 1, ids: ['n'] }, createdBy: ME }
    ])
    expect(forwardedIds()).toEqual(['new1'])
    expect(forwarded[0].new_edits).toBe(false)
    expect(res.body.map(r => r.id)).toEqual(['core1'])
  })
})

describe('admits what replication legitimately sends', () => {
  it('a document the server does not have yet, however many local edits it carries', async () => {
    await push([{ _id: 'new1', _rev: '3-c', _revisions: { start: 3, ids: ['c', 'b', 'a'] }, createdBy: ME }])
    expect(forwardedIds()).toEqual(['new1'])
  })

  it('a branch extending a live leaf, winner or conflict, is left to CouchDB, which hands the guard that leaf', async () => {
    await push([
      { _id: 'rec1', _rev: '3-w', _revisions: { start: 3, ids: ['w', 'b', 'b0'] }, createdBy: 'victim', note: 'on the winner' },
      { _id: 'rec1', _rev: '3-v', _revisions: { start: 3, ids: ['v', 'c', 'b0'] }, createdBy: 'victim', note: 'on the conflict' }
    ])
    expect(forwarded.flatMap(b => b.docs.map(d => d._rev))).toEqual(['3-w', '3-v'])
  })

  it('an offline edit rooted at an interior revision that keeps the stamp (judged against the winner)', async () => {
    await push([{ _id: 'rec1', _rev: '2-y', _revisions: { start: 2, ids: ['y', 'b0'] }, createdBy: 'victim', note: 'relayed edit' }])
    expect(forwardedIds()).toEqual(['rec1'])
  })

  it('a disjoint branch the guard would allow anyway: my own record, an unstamped record', async () => {
    await push([disjoint('mine', { createdBy: ME, n: 2 }), disjoint('open', { note: 'x' })])
    expect(forwardedIds()).toEqual(['mine', 'open'])
  })

  it('a normal push (new_edits absent) goes straight through with no extra reads', async () => {
    await push([{ _id: 'mine', _rev: '1-m', createdBy: ME }], 'absent')
    expect(forwardedIds()).toEqual(['mine'])
    expect(upstreamPosts).toEqual([])
  })
})
