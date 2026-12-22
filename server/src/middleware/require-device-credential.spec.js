/**
 * The gate for server-mediated sync. Every case here is a hole if it fails: this middleware is the
 * only thing standing between a request and one user's records.
 */
// Keyed by `<dbName>/<docId>`, not docId alone: the trust store is per group, and a name-blind mock cannot see cross-group access.
let trustDocs = {}
jest.mock('../db.js', () => jest.fn().mockImplementation((dbName) => ({
  get: (id) => Object.prototype.hasOwnProperty.call(trustDocs, `${dbName}/${id}`)
    ? Promise.resolve(trustDocs[`${dbName}/${id}`])
    : Promise.reject({ status: 404 })
})))
jest.mock('../device-credential', () => ({ ...jest.requireActual('../device-credential'), verifyDeviceAccessToken: jest.fn() }))

const { verifyDeviceAccessToken } = require('../device-credential')
const requireDeviceCredential = require('./require-device-credential.js')

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}
function mkReq (overrides = {}) {
  return {
    params: { groupId: 'group-demo' },
    query: {},
    headers: {},
    header (name) { return this.headers[String(name).toLowerCase()] },
    ...overrides
  }
}
const bearer = (t = 'x') => ({ headers: { authorization: `Bearer ${t}` } })

describe('requireDeviceCredential', () => {
  beforeEach(() => {
    verifyDeviceAccessToken.mockReset()
    trustDocs = { 'group-demo-devices/user-trust:me': { _id: 'user-trust:me', syncTrustState: 'trusted' } }
  })

  it('refuses a request with no credential', async () => {
    const res = mkRes()
    const next = jest.fn()
    await requireDeviceCredential(mkReq(), res, next)
    expect(res.statusCode).toBe(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('refuses a Basic credential — this axis is the signed device token only', async () => {
    const res = mkRes()
    const next = jest.fn()
    await requireDeviceCredential(mkReq({ headers: { authorization: 'Basic dXNlcjpwYXNz' } }), res, next)
    expect(res.statusCode).toBe(401)
    expect(next).not.toHaveBeenCalled()
  })

  it('refuses a token that does not verify', async () => {
    verifyDeviceAccessToken.mockReturnValue(null)
    const res = mkRes()
    await requireDeviceCredential(mkReq(bearer()), res, jest.fn())
    expect(res.statusCode).toBe(401)
  })

  it('refuses a token whose verification throws', async () => {
    verifyDeviceAccessToken.mockImplementation(() => { throw new Error('bad signature') })
    const res = mkRes()
    await requireDeviceCredential(mkReq(bearer()), res, jest.fn())
    expect(res.statusCode).toBe(401)
  })

  it('refuses a token that carries no user identity', async () => {
    verifyDeviceAccessToken.mockReturnValue({ deviceId: 'device-1' })
    const res = mkRes()
    await requireDeviceCredential(mkReq(bearer()), res, jest.fn())
    expect(res.statusCode).toBe(401)
  })

  it('refuses a user with no trust record at all', async () => {
    verifyDeviceAccessToken.mockReturnValue({ userProfileId: 'stranger', groupId: 'group-demo' })
    const res = mkRes()
    await requireDeviceCredential(mkReq(bearer()), res, jest.fn())
    expect(res.statusCode).toBe(401)
    expect(res.body.error).toBe('user_not_trusted')
  })

  it.each([['locked', 423], ['blocked', 423], ['unconfirmed', 401]])('refuses a %s user with %i', async (trustState, status) => {
    trustDocs['group-demo-devices/user-trust:me'] = { syncTrustState: trustState }
    verifyDeviceAccessToken.mockReturnValue({ userProfileId: 'me', groupId: 'group-demo' })
    const res = mkRes()
    await requireDeviceCredential(mkReq(bearer()), res, jest.fn())
    expect(res.statusCode).toBe(status)
  })

  it('refuses a group id that could widen the path it sits in', async () => {
    verifyDeviceAccessToken.mockReturnValue({ userProfileId: 'me' })
    const res = mkRes()
    await requireDeviceCredential(mkReq({ ...bearer(), params: { groupId: '../_users' } }), res, jest.fn())
    expect(res.statusCode).toBe(400)
  })

  it('refuses a user trusted in ANOTHER group', async () => {
    // Holds only because the group id in the path names the trust store; group-independent trust reads would grant cross-group access.
    verifyDeviceAccessToken.mockReturnValue({ userProfileId: 'me' })
    const res = mkRes()
    let called = false
    await requireDeviceCredential(
      mkReq({ ...bearer(), params: { groupId: 'group-somewhere-else' } }),
      res,
      () => { called = true })
    expect(called).toBe(false)
    expect(res.statusCode).toBe(401)
  })

  it('passes a trusted user through and puts the identity on the request', async () => {
    verifyDeviceAccessToken.mockReturnValue({ userProfileId: 'me', deviceId: 'device-1', groupId: 'group-demo' })
    const req = mkReq(bearer())
    const next = jest.fn()
    await requireDeviceCredential(req, mkRes(), next)
    expect(next).toHaveBeenCalled()
    expect(req.userProfileId).toBe('me')
    expect(req.deviceCredential.deviceId).toBe('device-1')
  })

  it('takes identity from the TOKEN, never from the request', async () => {
    verifyDeviceAccessToken.mockReturnValue({ userProfileId: 'me', groupId: 'group-demo' })
    const req = mkReq({ ...bearer(), query: { userProfileId: 'someone-else' }, body: { userProfileId: 'someone-else' } })
    await requireDeviceCredential(req, mkRes(), jest.fn())
    expect(req.userProfileId).toBe('me')
  })

  it('refuses a credential issued for ANOTHER group even though the user is trusted here', async () => {
    // Audit run-1 P1 #4: one secret signs for every group, so the token itself must name its group.
    verifyDeviceAccessToken.mockReturnValue({ userProfileId: 'me', deviceId: 'device-1', groupId: 'group-a' })
    const next = jest.fn()
    const res = mkRes()
    await requireDeviceCredential(mkReq(bearer()), res, next)
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(401)
    expect(res.body.error).toBe('credential_not_for_group')
  })

  it('admits a pre-claim (group-less) credential this group issued to this device', async () => {
    trustDocs['group-demo-devices/device-1'] = { _id: 'device-1', authorizedUsers: [{ userProfileId: 'me', issuedAt: 1 }] }
    verifyDeviceAccessToken.mockReturnValue({ userProfileId: 'me', deviceId: 'device-1' })
    const next = jest.fn()
    await requireDeviceCredential(mkReq(bearer()), mkRes(), next)
    expect(next).toHaveBeenCalled()
  })

  it('refuses a pre-claim credential this group never issued, even though the user is trusted here', async () => {
    verifyDeviceAccessToken.mockReturnValue({ userProfileId: 'me', deviceId: 'device-1' })
    const next = jest.fn()
    const res = mkRes()
    await requireDeviceCredential(mkReq(bearer()), res, next)
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(401)
  })
})
