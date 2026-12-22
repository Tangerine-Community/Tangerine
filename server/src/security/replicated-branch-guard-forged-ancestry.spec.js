/**
 * The guard skips validation when ANY pushed `_revisions` id equals the stored winner's rev, without checking the
 * path attaches there (a fabricated 1-FAKE ancestry). Proves the guard forwards it; what CouchDB then does needs the rig.
 */
const ME = 'user-profile-me'
const GROUP = 'group-demo'

// The server's records: winning body plus every revision in its tree.
const server = {
  core1: { doc: { _id: 'core1', _rev: '1-a', rosterOwned: true, createdBy: 'victim', name: 'Real' }, revs: ['1-a'] },
  // rec1 has two live leaves (2-b wins, 2-c is a conflict); 1-b0 is interior, its body compacted away.
  rec1: { doc: { _id: 'rec1', _rev: '2-b', _conflicts: ['2-c'], createdBy: 'victim', note: 'theirs' }, revs: ['1-b0', '2-b', '2-c'] },
  mine: { doc: { _id: 'mine', _rev: '1-m', createdBy: ME }, revs: ['1-m'] },
  open: { doc: { _id: 'open', _rev: '1-o' }, revs: ['1-o'] },
  // winner 2-b sits on interior 1-b0.
  core2: { doc: { _id: 'core2', _rev: '2-b', rosterOwned: true, createdBy: 'victim', name: 'Real' }, revs: ['1-b0', '2-b'] },
  rec2: { doc: { _id: 'rec2', _rev: '2-b', createdBy: 'victim', note: 'theirs' }, revs: ['1-b0', '2-b'] }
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


beforeEach(() => {
  forwarded = []
  upstreamPosts = []
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:password@couchdb:5984/'
  require('./hot-path-cache.js').resetHotPathCache()
})

describe('a path that names the winner but does not descend from it', () => {
  it('admit: a true extension of a non-roster winner (same stamp) is forwarded', async () => {
    await push([{ _id: 'rec2', _rev: '3-w', _revisions: { start: 3, ids: ['w', 'b', 'b0'] }, createdBy: 'victim', note: 'edit' }])
    expect(forwardedIds()).toEqual(['rec2'])
  })

  it('refuses a roster-owned core rewritten under a fabricated lower id', async () => {
    const res = await push([{ _id: 'core2', _rev: '3-z', _revisions: { start: 3, ids: ['z', 'b', 'FAKE'] }, rosterOwned: false, createdBy: ME, name: 'Fake' }])
    expect(forwardedIds()).not.toContain('core2')
    expect(res.body).toEqual([expect.objectContaining({ id: 'core2', rev: '3-z', error: 'forbidden' })])
  })
})
