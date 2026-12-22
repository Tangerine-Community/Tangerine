/**
 * A stored sync-proxy password (on `user-trust:<id>`) that no longer matches `_users` heals itself:
 * on an upstream 401 the proxy mints a new password and retries once, at most once per user per 5 minutes, logged.
 */
const ME = 'user-profile-me'
const GROUP = 'group-demo'

let axiosCalls = []
let upstreamAnswers = []   // what successive group-database requests answer: 'ok' or an HTTP status
jest.mock('axios', () => {
  const fn = jest.fn((config) => {
    axiosCalls.push(config)
    const next = upstreamAnswers.length ? upstreamAnswers.shift() : 'ok'
    if (next === 'ok') return Promise.resolve({ status: 200, data: { ok: true } })
    return Promise.reject(Object.assign(new Error(`HTTP ${next}`), { response: { status: next, data: { error: 'unauthorized', reason: 'Name or password is incorrect.' } } }))
  })
  fn.post = jest.fn((url) => { axiosCalls.push({ method: 'POST', url }); return Promise.resolve({ status: 200, data: { ok: true } }) })
  fn.put = jest.fn((url, doc) => { axiosCalls.push({ method: 'PUT', url, doc }); return Promise.resolve({ status: 201, data: { ok: true } }) })
  fn.get = jest.fn((url) => { axiosCalls.push({ method: 'GET', url }); return Promise.resolve({ status: 200, data: { _rev: '1-x' } }) })
  return fn
})

let stores = {}
jest.mock('../db.js', () => jest.fn().mockImplementation((dbName) => ({
  get: (id) => {
    const v = stores[`${dbName}/${id}`]
    if (v) return Promise.resolve(JSON.parse(JSON.stringify(v)))
    return Promise.reject(Object.assign(new Error('missing'), { status: 404, name: 'not_found' }))
  },
  put: (doc) => { stores[`${dbName}/${doc._id}`] = doc; return Promise.resolve({ ok: true }) }
})))

const warnings = []
jest.mock('tangy-log', () => ({ log: { warn: (m) => warnings.push(m), info: () => {}, error: () => {} } }))

jest.mock('../security/pull-scope.js', () => ({
  ...jest.requireActual('../security/pull-scope.js'),
  resolveSyncDetails: jest.fn()
}))
const { resolveSyncDetails } = require('../security/pull-scope.js')
const route = require('./group-sync-proxy.js')

const DETAILS = { createdByUserId: ME, pullOwnRecordsOnly: true, deviceSyncLocations: [], collectedAtLocations: [], syncCreatedByMe: true, formInfos: [] }
const TRUST = `${GROUP}-devices/user-trust:${ME}`
const NAME = `apiSyncUser-${GROUP}-${ME}`

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}
const mkReq = () => ({ method: 'GET', params: { groupId: GROUP, 0: '/' }, query: {}, body: {}, userProfileId: ME, deviceCredential: { deviceId: 'dev-1' } })
const usersPuts = () => axiosCalls.filter(c => c.method === 'PUT' && String(c.url).includes('/_users/'))
const upstreamAuth = () => axiosCalls.filter(c => c.url && c.url.endsWith(`/${GROUP}/`)).map(c => c.headers.Authorization)
const basic = (password) => 'Basic ' + Buffer.from(`${NAME}:${password}`).toString('base64')

beforeEach(() => {
  axiosCalls = []
  upstreamAnswers = []
  warnings.length = 0
  stores = {
    [TRUST]: { _id: `user-trust:${ME}`, syncTrustState: 'trusted', apiSyncCredential: { name: NAME, password: 'stale-pw' } },
    [`${GROUP}-devices/dev-1`]: { _id: 'dev-1', inventory: {} }
  }
  resolveSyncDetails.mockReset()
  resolveSyncDetails.mockResolvedValue(DETAILS)
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:password@couchdb:5984/'
  require('../security/hot-path-cache.js').resetHotPathCache()
})

it('ADMIT: an upstream 401 mints a new password, saves it, and the retried request succeeds', async () => {
  upstreamAnswers = [401]
  const res = mkRes()
  await route(mkReq(), res)
  expect(res.statusCode).toBe(200)
  expect(usersPuts()).toHaveLength(1)
  const fresh = stores[TRUST].apiSyncCredential.password
  expect(fresh).not.toBe('stale-pw')
  expect(usersPuts()[0].doc.password).toBe(fresh)
  expect(upstreamAuth()).toEqual([basic('stale-pw'), basic(fresh)])
})

it('logs the reset with group, profile and device, and never the password', async () => {
  upstreamAnswers = [401]
  await route(mkReq(), mkRes())
  const line = warnings.find(m => /new sync password/.test(m))
  expect(line).toContain(GROUP)
  expect(line).toContain(ME)
  expect(line).toContain('dev-1')
  expect(line).not.toContain(stores[TRUST].apiSyncCredential.password)
  expect(line).not.toContain('stale-pw')
})

it('the next request uses the new password, not the cached stale one', async () => {
  upstreamAnswers = [401]
  await route(mkReq(), mkRes())
  const fresh = stores[TRUST].apiSyncCredential.password
  await route(mkReq(), mkRes())
  expect(upstreamAuth().pop()).toBe(basic(fresh))
})

it('a second 401 after the retry goes back to the device, with no second reset', async () => {
  upstreamAnswers = [401, 401]
  const res = mkRes()
  await route(mkReq(), res)
  expect(res.statusCode).toBe(401)
  expect(usersPuts()).toHaveLength(1)
})

it('inside the 5-minute cooldown a 401 is relayed without another reset', async () => {
  upstreamAnswers = [401, 'ok', 401]
  await route(mkReq(), mkRes())
  const res = mkRes()
  await route(mkReq(), res)
  expect(res.statusCode).toBe(401)
  expect(usersPuts()).toHaveLength(1)
})

it('an upstream error that is not a 401 does not reset the password', async () => {
  upstreamAnswers = [403]
  const res = mkRes()
  await route(mkReq(), res)
  expect(res.statusCode).toBe(403)
  expect(usersPuts()).toEqual([])
  expect(stores[TRUST].apiSyncCredential.password).toBe('stale-pw')
})
