/**
 * The renewal proof and the refresh endpoint are bound to the issuing group: a refresh token from group A must not prove
 * anything in group B. Group-less tokens are honoured only where B's own device row shows B issued the credential.
 */
const dbs = new Map()
const store = (name) => { if (!dbs.has(name)) dbs.set(name, new Map()); return dbs.get(name) }

jest.mock('pouchdb', () => function FakePouch (url) {
  const s = store(String(url).split('/').pop())
  return {
    async get (id) {
      if (!s.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return JSON.parse(JSON.stringify(s.get(id)))
    },
    async put (doc) { s.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true } },
    async allDocs () { return { rows: Array.from(s.values()).map(doc => ({ id: doc._id, doc })) } },
    async query () { return { rows: [] } }
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('./group-accounts.js', () => ({
  provisionConsentedAccount: async () => ({ ok: true }),
  recordAccountOptOut: async () => true,
  readAccountConsentState: async () => ({ hasActiveAccount: true, optedOut: false }),
  verifyAccountPassword: async () => ({ ok: false }),
  changeAccountPassword: async () => ({ ok: false }),
  normalizeUsername: (u) => String(u || '').toLowerCase()
}))

const { issueDeviceCredential, verifyDeviceAccessToken, verifyDeviceRefreshToken } = require('../device-credential')
const { issue, refresh } = require('./device-credential-issue.js')

const A = 'group-a'
const B = 'group-b'
const USER = 'p-teacher'
const DEVICE = 'dev-1'

const trustedIn = (group) => store(`${group}-devices`).set(`user-trust:${USER}`, {
  _id: `user-trust:${USER}`, type: 'user-trust', userProfileId: USER, syncTrustState: 'trusted'
})
const issuedInto = (group) => store(`${group}-devices`).set(DEVICE, {
  _id: DEVICE, deviceId: DEVICE, type: 'improved-device',
  authorizedUsers: [{ username: 'teacher', userProfileId: USER, trustState: 'trusted', issuedAt: 1700000000000 }]
})
const refreshTokenFor = (groupId) => issueDeviceCredential({ username: 'teacher', userProfileId: USER, deviceId: DEVICE, trustState: 'trusted', groupId }).refreshToken

async function call (handler, groupId, body) {
  let status = 200
  let payload = null
  const res = { status (c) { status = c; return this }, send (d) { payload = d; return this } }
  await handler({ params: { groupId, deviceId: DEVICE }, body, headers: {} }, res)
  return { status, body: payload }
}
const issueIn = (groupId, refreshToken) => call(issue, groupId, { username: 'teacher', userProfileId: USER, refreshToken })

beforeEach(() => { dbs.clear(); trustedIn(B) })

describe('re-issuing pre-existing trust needs a renewal proof from THIS group', () => {

  it('refuses a refresh token issued in another group', async () => {
    trustedIn(A)
    const res = await issueIn(B, refreshTokenFor(A))
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('sign_in_required')
  })

  it('admits a refresh token issued here, and the new credential names this group', async () => {
    const res = await issueIn(B, refreshTokenFor(B))
    expect(res.status).toBe(200)
    expect(verifyDeviceAccessToken(res.body.accessToken).groupId).toBe(B)
    expect(verifyDeviceRefreshToken(res.body.refreshToken).groupId).toBe(B)
  })

  it('admits a pre-claim refresh token this group issued, and re-issues it stamped with the group', async () => {
    issuedInto(B)
    const res = await issueIn(B, refreshTokenFor(undefined))
    expect(res.status).toBe(200)
    expect(verifyDeviceRefreshToken(res.body.refreshToken).groupId).toBe(B)
  })

  it('refuses a pre-claim refresh token this group never issued', async () => {
    issuedInto(A)
    const res = await issueIn(B, refreshTokenFor(undefined))
    expect(res.status).toBe(403)
  })
})

describe('the refresh endpoint', () => {
  beforeEach(() => issuedInto(B))

  it('refuses a refresh token issued in another group', async () => {
    const res = await call(refresh, B, { refreshToken: refreshTokenFor(A) })
    expect(res.status).toBe(401)
  })

  it('refreshes a token issued here into an access token that names this group', async () => {
    const res = await call(refresh, B, { refreshToken: refreshTokenFor(B) })
    expect(res.status).toBe(200)
    expect(verifyDeviceAccessToken(res.body.accessToken).groupId).toBe(B)
  })

  it('refreshes a pre-claim token this group issued into a group-bound access token', async () => {
    const res = await call(refresh, B, { refreshToken: refreshTokenFor(undefined) })
    expect(res.status).toBe(200)
    expect(verifyDeviceAccessToken(res.body.accessToken).groupId).toBe(B)
  })
})

// Audit run-1 #20: refresh() checked the lock of the device named in the URL, then minted for the
// device named in the token. A locked tablet's token, sent to an unlocked device's URL, kept working.
describe('the refresh endpoint is bound to the device in the URL', () => {
  beforeEach(() => {
    issuedInto(B)
    const locked = store(`${B}-devices`).get(DEVICE)
    store(`${B}-devices`).set(DEVICE, { ...locked, locked: true })
    store(`${B}-devices`).set('dev-2', { _id: 'dev-2', deviceId: 'dev-2', type: 'improved-device', authorizedUsers: [] })
  })

  it('still refuses the locked device at its own URL', async () => {
    const res = await call(refresh, B, { refreshToken: refreshTokenFor(B) })
    expect(res.status).toBe(423)
  })

  it('refuses the locked device token sent to another device URL', async () => {
    const res = { status (c) { this.code = c; return this }, send (d) { this.body = d; return this }, code: 200 }
    await refresh({ params: { groupId: B, deviceId: 'dev-2' }, body: { refreshToken: refreshTokenFor(B) }, headers: {} }, res)
    expect(res.code).toBe(401)
    expect(res.body).toEqual({ error: 'refresh_denied' })
  })
})
