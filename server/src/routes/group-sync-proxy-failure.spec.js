/**
 * The sync proxy answers a CouchDB outage with 503 and never rotates a credential because of one
 * (a failed trust-doc read must not read as "no credential stored").
 */
const ME = 'user-profile-me'
const GROUP = 'group-demo'

let axiosCalls = []
jest.mock('axios', () => {
  const ok = { status: 200, data: { ok: true } }
  const fn = jest.fn((config) => { axiosCalls.push(config); return Promise.resolve(ok) })
  fn.post = jest.fn((url, data, config) => { axiosCalls.push({ method: 'POST', url }); return Promise.resolve(ok) })
  fn.put = jest.fn((url) => { axiosCalls.push({ method: 'PUT', url }); return Promise.resolve({ status: 201, data: { ok: true } }) })
  fn.get = jest.fn((url) => { axiosCalls.push({ method: 'GET', url }); return Promise.resolve({ status: 200, data: { _rev: '1-x' } }) })
  return fn
})

let stores = {}   // `<db>/<id>` -> doc | Error
jest.mock('../db.js', () => jest.fn().mockImplementation((dbName) => ({
  get: (id) => {
    const v = stores[`${dbName}/${id}`]
    if (v instanceof Error) return Promise.reject(v)
    if (v) return Promise.resolve(v)
    return Promise.reject(Object.assign(new Error('missing'), { status: 404, name: 'not_found' }))
  },
  put: (doc) => { stores[`${dbName}/${doc._id}`] = doc; return Promise.resolve({ ok: true }) }
})))

const errors = []
jest.mock('tangy-log', () => ({ log: { warn: () => {}, info: () => {}, error: (m) => errors.push(m) } }))

jest.mock('../security/pull-scope.js', () => ({
  ...jest.requireActual('../security/pull-scope.js'),
  resolveSyncDetails: jest.fn()
}))
const { resolveSyncDetails } = require('../security/pull-scope.js')
const { unavailable } = require('../util/couch-docs.js')
const route = require('./group-sync-proxy.js')

const DETAILS = { createdByUserId: ME, pullOwnRecordsOnly: true, deviceSyncLocations: [], collectedAtLocations: [], syncCreatedByMe: true, formInfos: [] }
const TRUST = `${GROUP}-devices/user-trust:${ME}`

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}
const mkReq = () => ({ method: 'GET', params: { groupId: GROUP, 0: '/' }, query: {}, body: {}, userProfileId: ME, deviceCredential: { deviceId: 'dev-1' } })
const usersPuts = () => axiosCalls.filter(c => c.method === 'PUT' && String(c.url).includes('/_users/'))
const flush = () => new Promise(resolve => setImmediate(resolve))

beforeEach(() => {
  axiosCalls = []
  errors.length = 0
  stores = {
    [TRUST]: { _id: `user-trust:${ME}`, syncTrustState: 'trusted', apiSyncCredential: { name: `apiSyncUser-${GROUP}-${ME}`, password: 'stored-pw' } },
    [`${GROUP}-devices/dev-1`]: { _id: 'dev-1', inventory: {} }
  }
  resolveSyncDetails.mockReset()
  resolveSyncDetails.mockResolvedValue(DETAILS)
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:password@couchdb:5984/'
  require('../security/hot-path-cache.js').resetHotPathCache()
})

describe('sync proxy failures', () => {
  it('ADMIT: replicates with the STORED credential and stamps the device', async () => {
    const res = mkRes()
    await route(mkReq(), res)
    await flush()
    expect(res.statusCode).toBe(200)
    expect(usersPuts()).toEqual([])
    const upstream = axiosCalls.find(c => c.url && c.url.endsWith(`/${GROUP}/`))
    expect(upstream.headers.Authorization).toBe('Basic ' + Buffer.from(`apiSyncUser-${GROUP}-${ME}:stored-pw`).toString('base64'))
    expect(typeof stores[`${GROUP}-devices/dev-1`].inventory.apiSyncLastSeen).toBe('number')
  })

  it('a refused trust-store read (403) is a 503 and does NOT rotate the _users password', async () => {
    resolveSyncDetails.mockResolvedValue(DETAILS)
    stores[TRUST] = Object.assign(new Error('forbidden'), { status: 403 })
    const res = mkRes()
    await route(mkReq(), res)
    expect(res.statusCode).toBe(503)
    expect(usersPuts()).toEqual([])
  })

  it('a scope outage is a 503 and nothing goes upstream', async () => {
    resolveSyncDetails.mockRejectedValue(unavailable('sync_scope_unavailable', new Error('403')))
    const res = mkRes()
    await route(mkReq(), res)
    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({ error: 'sync_scope_unavailable' })
    expect(axiosCalls).toEqual([])
  })

  it('a device-stamp read failure is logged at error level, and the sync still succeeds', async () => {
    stores[`${GROUP}-devices/dev-1`] = Object.assign(new Error('boom'), { status: 500 })
    const res = mkRes()
    await route(mkReq(), res)
    await flush()
    expect(res.statusCode).toBe(200)
    expect(errors.some(m => /dev-1/.test(m))).toBe(true)
  })
})
