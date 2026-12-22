/**
 * The manifest route answers an outage with 503 and a malformed cursor with 400, never a
 * wrong-scope `manifest: true` or a silent restart from page 1.
 */
const ME = 'profile-me'
const GROUP = 'group-demo'
process.env.T_COUCHDB_ENDPOINT = 'http://admin:secret@couchdb:5984/'

jest.mock('axios', () => ({ get: jest.fn(async () => ({ data: { rows: [{ id: 'doc-1', value: 'f' }], update_seq: '5-abc' } })) }))
jest.mock('tangy-log', () => ({ log: { warn: () => {}, error: () => {}, info: () => {} } }))
jest.mock('../security/pull-scope.js', () => ({
  ...jest.requireActual('../security/pull-scope.js'),
  resolveSyncDetails: jest.fn()
}))
const { resolveSyncDetails } = require('../security/pull-scope.js')
const { unavailable } = require('../util/couch-docs.js')
const route = require('./group-sync-manifest.js')

const DETAILS = { createdByUserId: ME, pullOwnRecordsOnly: true, deviceSyncLocations: [], collectedAtLocations: [], syncCreatedByMe: true, formInfos: [] }

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}
const mkReq = (query = {}) => ({ params: { groupId: GROUP }, query, userProfileId: ME, deviceCredential: { deviceId: 'dev-1' } })
const cursor = (k, d) => Buffer.from(JSON.stringify({ k, d }), 'utf8').toString('base64')

beforeEach(() => { resolveSyncDetails.mockReset(); resolveSyncDetails.mockResolvedValue(DETAILS) })

describe('manifest failures', () => {
  it('ADMIT: no cursor answers a manifest', async () => {
    const res = mkRes()
    await route(mkReq(), res)
    expect(res.statusCode).toBe(200)
    expect(res.body.manifest).toBe(true)
    expect(res.body.ids).toContain('doc-1')
  })

  it('ADMIT: a well-formed cursor answers a manifest', async () => {
    const res = mkRes()
    await route(mkReq({ cursor: cursor(0, 'doc-0') }), res)
    expect(res.statusCode).toBe(200)
    expect(res.body.manifest).toBe(true)
  })

  it('a scope outage is a 503, never manifest:true', async () => {
    resolveSyncDetails.mockRejectedValue(unavailable('sync_scope_unavailable', new Error('403')))
    const res = mkRes()
    await route(mkReq(), res)
    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({ error: 'sync_scope_unavailable' })
  })

  it.each([
    ['not base64 json', 'not-a-cursor!!'],
    ['wrong shape', cursor('x', 1)],
    ['negative key', cursor(-1, 'a')]
  ])('a malformed cursor (%s) is a 400, not a silent restart', async (_, raw) => {
    const res = mkRes()
    await route(mkReq({ cursor: raw }), res)
    expect(res.statusCode).toBe(400)
    expect(res.body.manifest).toBe(false)
  })
})
