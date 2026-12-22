/**
 * Per-user lockout at issue() and refresh() (shared lockoutSignal()): 'locked' drains and keeps
 * local data (wipe:false); 'blocked' drains and wipes (wipe:true); 'unconfirmed' stays upload-only.
 */

const stores = { devices: new Map(), group: new Map(), groups: new Map() }

jest.mock('pouchdb', () => function FakePouch (url) {
  const name = String(url).split('/').pop()
  const store = name.endsWith('-devices') ? stores.devices : (name === 'groups' ? stores.groups : stores.group)
  return {
    async get (id) {
      if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return store.get(id)
    },
    async put (doc) { store.set(doc._id, doc); return { ok: true } },
    async allDocs () { return { rows: Array.from(stores.devices.values()).map(doc => ({ id: doc._id, doc })) } },
    async query () { return { rows: [] } }
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('../device-credential', () => ({
  credentialIsForGroup: jest.requireActual('../device-credential').credentialIsForGroup,
  issueDeviceCredential: () => ({ accessToken: 'a', refreshToken: 'r', accessExpiresAt: 'z' }),
  refreshDeviceAccessToken: () => ({ accessToken: 'a2', accessExpiresAt: 'z2' }),
  verifyDeviceRefreshToken: (token) => (token === 'refresh-dev-1-p1' ? { deviceId: 'dev-1', userProfileId: 'p1', groupId: 'group-test' } : { userProfileId: 'p1', groupId: 'group-test' })
}))
jest.mock('./group-accounts.js', () => ({
  provisionConsentedAccount: async () => ({ ok: true }),
  recordAccountOptOut: async () => true,
  readAccountConsentState: async () => ({ hasActiveAccount: true, optedOut: false }),
  verifyAccountPassword: jest.fn(async () => ({ ok: false })),
  changeAccountPassword: async () => ({ ok: false }),
  normalizeUsername: (u) => String(u || '').toLowerCase()
}))

const GROUP = 'group-test'
const { issue, refresh, accountLogin, lockoutSignal } = require('./device-credential-issue.js')
const groupAccounts = require('./group-accounts.js')

function profile (id, teacherNo) {
  return { _id: id, form: { id: 'user-profile' }, items: [{ inputs: [{ name: 'teacher_no', value: teacherNo }] }] }
}

/** Seed the server-only trust store for a user. */
function setTrust (userProfileId, state) {
  stores.devices.set(`user-trust:${userProfileId}`, {
    _id: `user-trust:${userProfileId}`, type: 'user-trust', userProfileId, syncTrustState: state
  })
}

async function callIssue (deviceId, body) {
  let status = 200, payload
  const res = { status (c) { status = c; return this }, send (b) { payload = b; return this } }
  await issue({ params: { groupId: GROUP, deviceId }, body }, res)
  return { status, payload }
}

async function callRefresh (deviceId, body) {
  let status = 200, payload
  const res = { status (c) { status = c; return this }, send (b) { payload = b; return this } }
  await refresh({ params: { groupId: GROUP, deviceId }, body }, res)
  return { status, payload }
}

async function callLogin (deviceId, body) {
  let status = 200, payload
  const res = { status (c) { status = c; return this }, send (b) { payload = b; return this } }
  await accountLogin({ params: { groupId: GROUP, deviceId }, body }, res)
  return { status, payload }
}

beforeEach(() => {
  stores.devices.clear(); stores.group.clear(); stores.groups.clear()
  // No registration lock configured: trust comes straight from the store when present.
  stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: {} } })
  stores.group.set('p1', profile('p1', '990001'))
})

describe('lockoutSignal (the shared 423 body)', () => {
  it('maps each state', () => {
    expect(lockoutSignal('locked')).toEqual({ error: 'user_locked', drainAllowed: false, wipe: false })
    expect(lockoutSignal('blocked')).toEqual({ error: 'user_blocked', drainAllowed: false, wipe: true })
    expect(lockoutSignal('trusted')).toBeNull()
    expect(lockoutSignal('unconfirmed')).toBeNull()
    expect(lockoutSignal(undefined)).toBeNull()
  })
})

describe('issue() enforces per-user lockout', () => {
  it('LOCKED → 423 user_locked, no drain, no wipe, no credential', async () => {
    setTrust('p1', 'locked')
    const { status, payload } = await callIssue('dev-1', { username: 'salma', userProfileId: 'p1' })
    expect(status).toBe(423)
    expect(payload).toEqual({ error: 'user_locked', drainAllowed: false, wipe: false })
    expect(payload.accessToken).toBeUndefined()
  })

  it('BLOCKED → 423 user_blocked, no drain, wipe, no credential', async () => {
    setTrust('p1', 'blocked')
    const { status, payload } = await callIssue('dev-1', { username: 'salma', userProfileId: 'p1' })
    expect(status).toBe(423)
    expect(payload).toEqual({ error: 'user_blocked', drainAllowed: false, wipe: true })
    expect(payload.accessToken).toBeUndefined()
  })

  it('REGRESSION: unconfirmed still issues a credential to her own device (upload-only)', async () => {
    setTrust('p1', 'unconfirmed')
    const { status, payload } = await callIssue('dev-1', { username: 'salma', userProfileId: 'p1', refreshToken: 'refresh-dev-1-p1' })
    expect(status).toBe(200)
    expect(payload.trustState).toBe('unconfirmed')
    expect(payload.accessToken).toBe('a')
  })

  it('REGRESSION: trusted still issues a credential', async () => {
    setTrust('p1', 'trusted')
    // The device must present its refresh token to prove it holds her credential; re-issuing an
    // existing identity to a device with nothing is the takeover path. Asserts only that the lockout
    // gate does not refuse a trusted user.
    const { status, payload } = await callIssue('dev-1', { username: 'salma', userProfileId: 'p1', refreshToken: 'refresh-dev-1-p1' })
    expect(status).toBe(200)
    expect(payload.trustState).toBe('trusted')
    expect(payload.accessToken).toBe('a')
  })
})

describe('refresh() enforces per-user lockout on an already-onboarded device', () => {
  it('LOCKED → 423 user_locked (device goes dark on its next refresh)', async () => {
    setTrust('p1', 'locked')
    stores.devices.set('dev-1', { _id: 'dev-1', deviceId: 'dev-1', type: 'improved-device', authorizedUsers: [{ userProfileId: 'p1', username: 'salma', trustState: 'locked' }] })
    const { status, payload } = await callRefresh('dev-1', { refreshToken: 'refresh-dev-1-p1' })
    expect(status).toBe(423)
    expect(payload).toEqual({ error: 'user_locked', drainAllowed: false, wipe: false })
  })

  it('BLOCKED → 423 user_blocked with wipe', async () => {
    setTrust('p1', 'blocked')
    stores.devices.set('dev-1', { _id: 'dev-1', deviceId: 'dev-1', type: 'improved-device', authorizedUsers: [{ userProfileId: 'p1', username: 'salma', trustState: 'blocked' }] })
    const { status, payload } = await callRefresh('dev-1', { refreshToken: 'refresh-dev-1-p1' })
    expect(status).toBe(423)
    expect(payload).toEqual({ error: 'user_blocked', drainAllowed: false, wipe: true })
  })

  it('REGRESSION: a trusted user refreshes normally', async () => {
    setTrust('p1', 'trusted')
    stores.devices.set('dev-1', { _id: 'dev-1', deviceId: 'dev-1', type: 'improved-device', authorizedUsers: [{ userProfileId: 'p1', username: 'salma', trustState: 'trusted' }] })
    const { status, payload } = await callRefresh('dev-1', { refreshToken: 'refresh-dev-1-p1' })
    expect(status).toBe(200)
    expect(payload.accessToken).toBe('a2')
  })
})

// Mirrors the live curl cycle in the session: cross-device sign-in (buildAccountSession) must gate on
// the same lockout signal, so a blocked/locked user cannot re-enter through account/login either.
describe('accountLogin() (cross-device sign-in) enforces per-user lockout', () => {
  beforeEach(() => {
    groupAccounts.verifyAccountPassword.mockResolvedValue({
      ok: true, account: { userProfileId: 'p1', mustChangePassword: false }
    })
  })

  it('LOCKED → 423 user_locked, no session', async () => {
    setTrust('p1', 'locked')
    const { status, payload } = await callLogin('dev-1', { username: 'salma', password: 'pw' })
    expect(status).toBe(423)
    expect(payload).toEqual({ error: 'user_locked', drainAllowed: false, wipe: false })
    expect(payload.accessToken).toBeUndefined()
  })

  it('BLOCKED → 423 user_blocked with wipe, no session', async () => {
    setTrust('p1', 'blocked')
    const { status, payload } = await callLogin('dev-1', { username: 'salma', password: 'pw' })
    expect(status).toBe(423)
    expect(payload).toEqual({ error: 'user_blocked', drainAllowed: false, wipe: true })
    expect(payload.accessToken).toBeUndefined()
  })

  it('REGRESSION: a trusted user signs in and gets a session', async () => {
    setTrust('p1', 'trusted')
    const { status, payload } = await callLogin('dev-1', { username: 'salma', password: 'pw' })
    expect(status).toBe(200)
    expect(payload.ok).toBe(true)
    expect(payload.trustState).toBe('trusted')
    expect(payload.accessToken).toBe('a')
  })

  it('bad password → 401, lockout never consulted', async () => {
    groupAccounts.verifyAccountPassword.mockResolvedValueOnce({ ok: false })
    setTrust('p1', 'blocked')
    const { status, payload } = await callLogin('dev-1', { username: 'salma', password: 'wrong' })
    expect(status).toBe(401)
    expect(payload.error).toBe('invalid_credentials')
  })

  it('admin temp password → 409 must_change_password (before the lockout gate)', async () => {
    groupAccounts.verifyAccountPassword.mockResolvedValueOnce({
      ok: true, account: { userProfileId: 'p1', mustChangePassword: true }
    })
    setTrust('p1', 'trusted')
    const { status, payload } = await callLogin('dev-1', { username: 'salma', password: 'temp' })
    expect(status).toBe(409)
    expect(payload.error).toBe('must_change_password')
  })
})
