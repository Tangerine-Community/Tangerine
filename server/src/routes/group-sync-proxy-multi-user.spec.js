/**
 * Two users, one group database: the same request from two devices must return different documents
 * (a filter that read the wrong session or cached one scope passes every single-user test).
 * Each test runs one request as each teacher and compares.
 */
const A = 'user-profile-teacher-a'
const B = 'user-profile-teacher-b'
const STRANGER = 'user-profile-stranger'
/** Somebody else entirely — the author of the records neither teacher wrote. */
const AUTHOR = 'user-profile-author'

let axiosCalls = []
let upstreamResponse = { status: 200, data: { ok: true } }
jest.mock('axios', () => {
  const fn = jest.fn((config) => { axiosCalls.push(config); return Promise.resolve(upstreamResponse) })
  fn.post = jest.fn((url, data, config) => {
    axiosCalls.push({ method: 'POST', url, data, ...config })
    return Promise.resolve(upstreamResponse)
  })
  fn.put = jest.fn(() => Promise.resolve({ status: 201, data: { ok: true } }))
  fn.get = jest.fn(() => Promise.resolve({ status: 200, data: { _rev: '1-x' } }))
  return fn
})

let trustDoc = null
jest.mock('../db.js', () => jest.fn().mockImplementation(() => ({
  get: () => (trustDoc ? Promise.resolve(trustDoc) : Promise.reject({ status: 404 })),
  put: (doc) => { trustDoc = doc; return Promise.resolve({ ok: true }) }
})))

/**
 * Scope resolution stub keyed by profile id, so each user gets her own axes: teacher A pulls
 * school-a reading records; teacher B is upload-only (own and assigned records only).
 */
jest.mock('../security/pull-scope.js', () => {
  const actual = jest.requireActual('../security/pull-scope.js')
  const READING = { id: 'reading', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } }
  const base = (userProfileId) => ({
    createdByUserId: userProfileId,
    userProfileId,
    collectedAtLocations: [],
    syncCreatedByMe: true,
    formInfos: [READING]
  })
  return {
    ...actual,
    resolveSyncDetails: async (groupId, userProfileId) => (
      userProfileId === 'user-profile-teacher-a'
        ? {
          ...base(userProfileId),
          pullOwnRecordsOnly: false,
          deviceSyncLocations: [{ value: [{ level: 'School', value: 'school-a' }] }]
        }
        : { ...base(userProfileId), pullOwnRecordsOnly: true, deviceSyncLocations: [] }
    )
  }
})

const route = require('./group-sync-proxy.js')

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}
function mkReq (method, couchPath, userProfileId, over = {}) {
  return { method, params: { groupId: 'group-demo', 0: couchPath }, query: {}, body: {}, userProfileId, ...over }
}

/** One request, run as each teacher in turn. */
async function asEach (method, couchPath, over = {}) {
  const out = {}
  for (const who of [A, B, STRANGER]) {
    const res = mkRes()
    await route(mkReq(method, couchPath, who, over), res)
    out[who] = res
  }
  return out
}

const doc = (id, over = {}) => ({ _id: id, collection: 'TangyFormResponse', form: { id: 'reading' }, ...over })

/** The group holds all four. Not one of them is visible to everybody. */
const CORPUS = [
  doc('written-by-a', { createdBy: A, location: { School: 'school-b' } }),
  doc('written-by-b', { createdBy: B, location: { School: 'school-b' } }),
  doc('at-school-a', { createdBy: AUTHOR, location: { School: 'school-a' } }),
  doc('assigned-to-b', { createdBy: AUTHOR, location: { School: 'school-b' }, accessUserIds: [B] })
]

const idsIn = (res) => (res.body.results || []).map(r => r.id).sort()

beforeEach(() => {
  axiosCalls = []
  trustDoc = { _id: 'user-trust:any', syncTrustState: 'trusted' }
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:password@couchdb:5984/'
  require('../security/hot-path-cache.js').resetHotPathCache()
  upstreamResponse = {
    status: 200,
    data: { last_seq: '99-abc', results: CORPUS.map((d, i) => ({ seq: `${i}-x`, id: d._id, doc: d })) }
  }
})

describe('the same changes feed, two devices', () => {

  it('hands each teacher a different set out of one corpus', async () => {
    const res = await asEach('GET', '/_changes')
    // A: her own record wherever it is, plus everything at the school she is assigned to.
    expect(idsIn(res[A])).toEqual(['at-school-a', 'written-by-a'])
    // B: upload-only — what she wrote, plus what is assigned to her. Never A's, never the school's.
    expect(idsIn(res[B])).toEqual(['assigned-to-b', 'written-by-b'])
  })

  it('leaks nothing to a device whose session matches no axis', async () => {
    const res = await asEach('GET', '/_changes')
    expect(idsIn(res[STRANGER])).toEqual([])
    // And the refusal is silent: the device is told the feed is empty, not that documents exist.
    expect(res[STRANGER].statusCode).toBe(200)
  })

  it('asks CouchDB with the SERVER\'s selector for whoever is asking, not one cached selector', async () => {
    await asEach('GET', '/_changes')
    const selectors = axiosCalls.map(c => JSON.stringify((c.data || {}).selector || {}))
    expect(new Set(selectors).size).toBeGreaterThan(1)
  })

  it('does not let a device widen the feed by sending its own selector', async () => {
    const res = await asEach('POST', '/_changes', { body: { selector: {} } })
    expect(idsIn(res[B])).toEqual(['assigned-to-b', 'written-by-b'])
  })
})

describe('one document, asked for by the wrong device', () => {

  beforeEach(() => { upstreamResponse = { status: 200, data: doc('written-by-a', { createdBy: A, location: { School: 'school-b' } }) } })

  it('answers the owner with the document and everybody else with not_found', async () => {
    const res = await asEach('GET', '/written-by-a')
    expect(res[A].body._id).toBe('written-by-a')
    expect(res[B].body).toEqual(expect.objectContaining({ error: 'not_found' }))
    expect(res[STRANGER].body).toEqual(expect.objectContaining({ error: 'not_found' }))
  })

  it('is indistinguishable from a document that does not exist', async () => {
    const missing = await asEach('GET', '/no-such-doc')
    const refused = await asEach('GET', '/written-by-a')
    expect(refused[B].body.error).toBe(missing[B].body.error)
    expect(refused[B].statusCode).toBe(missing[B].statusCode)
  })
})

describe('_bulk_get, which is how a device asks for many documents by id', () => {

  beforeEach(() => {
    upstreamResponse = {
      status: 200,
      data: { results: CORPUS.map(d => ({ id: d._id, docs: [{ ok: d }] })) }
    }
  })

  it('replaces every out-of-scope document with a not-found, per requester', async () => {
    const res = await asEach('POST', '/_bulk_get', { body: { docs: CORPUS.map(d => ({ id: d._id })) } })
    const delivered = (r) => r.body.results
      .filter(row => row.docs.some(d => d.ok))
      .map(row => row.id).sort()

    expect(delivered(res[A])).toEqual(['at-school-a', 'written-by-a'])
    expect(delivered(res[B])).toEqual(['assigned-to-b', 'written-by-b'])
    expect(delivered(res[STRANGER])).toEqual([])
    // The row is still there for every id asked about — a shorter list would itself say which
    // documents exist.
    expect(res[STRANGER].body.results.length).toBe(CORPUS.length)
  })
})
