/**
 * A CouchDB read or write that fails is not a missing document: only a 404 means "missing"; any other
 * failure answers 503 (the client retries later; a 401/403 would drop the credential or pending claim).
 * The fake PouchDB lets a test fail one `get`/`put`/`query` on one document, once or every time.
 */
const stores = { devices: new Map(), group: new Map(), groups: new Map(), accounts: new Map() }
// jest.mock factories may only touch variables named mock*; read lazily at call time.
let mockFaults = []
let mockRefreshPayload = null
// One-shot side effect run when a document is saved: stands in for another request landing mid-flight.
let mockPutHooks = {}

function mockTakeFault (op, id) {
  const f = mockFaults.find(x => x.op === op && x.id === id && x.times !== 0)
  if (!f) return null
  // `skip`: let the first N matching calls through, so a test can fail a LATER write to the same doc.
  if (f.skip > 0) { f.skip--; return null }
  if (typeof f.times === 'number') f.times--
  f.fired = (f.fired || 0) + 1
  return Object.assign(new Error('couch unavailable'), { status: f.status || 500 })
}

jest.mock('pouchdb', () => function FakePouch (url) {
  const name = String(url).split('/').pop()
  const store = name.endsWith('-devices') ? stores.devices : (name === 'groups' ? stores.groups : stores.group)
  return {
    async get (id) {
      const fault = mockTakeFault('get', id)
      if (fault) throw fault
      if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return JSON.parse(JSON.stringify(store.get(id)))
    },
    async put (doc) {
      const fault = mockTakeFault('put', doc._id)
      if (fault) throw fault
      const hook = mockPutHooks[doc._id]
      if (hook) { delete mockPutHooks[doc._id]; hook() }
      store.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true }
    },
    async allDocs () { return { rows: Array.from(store.values()).map(doc => ({ id: doc._id, doc })) } },
    async query (view, options = {}) {
      const fault = mockTakeFault('query', view)
      if (fault) throw fault
      if (view === 'userTrustByToken') { return { rows: Array.from(store.values()).filter(d => d.type === 'user-trust' && String(d.registrationToken || '').trim() && (options.key === undefined || String(d.registrationToken).trim() === options.key)).map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d })) } }
      if (view === 'profileByFieldValue') {
        const [field, value] = options.key
        return { rows: Array.from(stores.group.values()).filter(p => p.form && p.form.id === 'user-profile' && p.items.some(i => i.inputs.some(n => n.name === field && n.value === value))).map(p => ({ id: p._id, value: p })) }
      }
      if (view !== 'responsesByFormId') { return { rows: [] } }
      return { rows: Array.from(stores.group.values()).filter(doc => doc.form && doc.form.id === options.key).map(doc => ({ id: doc._id, doc })) }
    }
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} } }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('../reconcile-on-sync', () => ({ onSyncSession () {} }))
jest.mock('../device-credential', () => ({
  credentialIsForGroup: jest.requireActual('../device-credential').credentialIsForGroup,
  issueDeviceCredential: () => ({ accessToken: 'a', refreshToken: 'r', accessExpiresAt: 'z' }),
  refreshDeviceAccessToken: () => ({ accessToken: 'a2', accessExpiresAt: 'z2' }),
  verifyDeviceRefreshToken: () => mockRefreshPayload
}))
jest.mock('./group-accounts.js', () => ({
  provisionConsentedAccount: async () => ({ ok: true }),
  recordAccountOptOut: async () => true,
  readAccountConsentState: async () => ({ hasActiveAccount: true, optedOut: false }),
  verifyAccountPassword: async () => ({ ok: true, account: { userProfileId: 'p1' } }),
  changeAccountPassword: async () => ({ ok: false }),
  normalizeUsername: (u) => String(u || '').toLowerCase()
}))

const GROUP = 'group-test'
const TRUST = 'user-trust:p1'
const { issue, refresh, accountLogin } = require('./device-credential-issue.js')

function profile (id, teacherNo) {
  return { _id: id, form: { id: 'user-profile' }, items: [{ inputs: [{ name: 'teacher_no', value: teacherNo }] }] }
}
function trustDoc (fields) {
  stores.devices.set(TRUST, { _id: TRUST, type: 'user-trust', userProfileId: 'p1', ...fields })
}
function fail (op, id, times, skip) { const f = { op, id, times, skip }; mockFaults.push(f); return f }

async function call (handler, deviceId, body) {
  let status = 200
  let payload
  const res = { status (c) { status = c; return this }, send (b) { payload = b; return this } }
  await handler({ params: { groupId: GROUP, deviceId }, body }, res)
  return { status, payload }
}
const register = (deviceId, body) => call(issue, deviceId, { username: 'salma', userProfileId: 'p1', ...body })

beforeEach(() => {
  stores.devices.clear(); stores.group.clear(); stores.groups.clear()
  mockFaults = []; mockRefreshPayload = null; mockPutHooks = {}
  // An open group with a claim field, single-use claims.
  stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationClaimField: 'teacher_no' } } })
  stores.group.set('p1', profile('p1', '990001'))
})

describe('issue: a failed trust read is not "no trust on record"', () => {
  it('ADMIT: an open group registers a user with no trust record', async () => {
    const { status, payload } = await register('dev-1', {})
    expect(status).toBe(200)
    expect(payload.accessToken).toBe('a')
  })

  it('a blocked user whose trust read fails gets 503, no credential, and stays blocked', async () => {
    trustDoc({ syncTrustState: 'blocked' })
    fail('get', TRUST, 1) // only the first read fails; the write that would follow would succeed
    const { status, payload } = await register('dev-1', {})
    expect(status).toBe(503)
    expect(payload.error).toBe('trust_lookup_failed')
    expect(payload.accessToken).toBeUndefined()
    expect(stores.devices.get(TRUST).syncTrustState).toBe('blocked')
  })

  it('a locked user whose trust read keeps failing gets 503, not a new registration', async () => {
    trustDoc({ syncTrustState: 'locked' })
    fail('get', TRUST)
    const { status, payload } = await register('dev-1', {})
    expect(status).toBe(503)
    expect(payload.accessToken).toBeUndefined()
    expect(stores.devices.get(TRUST).syncTrustState).toBe('locked')
  })

  it('ADMIT: a blocked user whose trust read works still gets the 423 lockout', async () => {
    trustDoc({ syncTrustState: 'blocked' })
    const { status } = await register('dev-1', {})
    expect(status).toBe(423)
  })
})

describe('issue: a spent code stays spent when its latch cannot be read', () => {
  const liveToken = { registrationToken: 'ONCE1', registrationTokenActive: true, registrationTokenReusable: false }

  it('ADMIT: a live once-only code registers and is spent', async () => {
    trustDoc({ ...liveToken })
    const { status, payload } = await register('dev-1', { claimToken: 'ONCE1' })
    expect(status).toBe(200)
    expect(payload.trustState).toBe('trusted')
    expect(stores.devices.get(TRUST).registrationTokenActive).toBe(false)
    expect(stores.devices.get(TRUST).claimFieldConsumed).toBe(true)
  })

  it('a registered profile (latch set) whose latch read fails is refused with 503, not admitted', async () => {
    trustDoc({ ...liveToken, syncTrustState: 'trusted', claimFieldConsumed: true })
    fail('get', TRUST, 1)
    const { status, payload } = await register('other-device', { claimToken: 'ONCE1' })
    expect(status).toBe(503)
    expect(payload.accessToken).toBeUndefined()
  })

  it('a claim-by-field code whose minted-code check fails is 503, not counted as a wrong guess', async () => {
    trustDoc({ ...liveToken })
    fail('get', TRUST, 1)
    const { status, payload } = await register('dev-1', { claimCode: '990001' })
    expect(status).toBe(503)
    expect(stores.devices.get(TRUST).claimFailures).toBeUndefined()
    expect(payload.accessToken).toBeUndefined()
  })

  it('a token lookup that fails is 503, not "invalid code"', async () => {
    trustDoc({ ...liveToken })
    fail('query', 'userTrustByToken')
    const { status, payload } = await register('dev-1', { claimToken: 'ONCE1' })
    expect(status).toBe(503)
    expect(payload.error).not.toBe('invalid_claim')
  })
})

describe('issue: a trust save that did not land is not "trusted"', () => {
  const liveToken = { registrationToken: 'ONCE1', registrationTokenActive: true, registrationTokenReusable: false }

  it('503, the code is NOT spent, and a retry after the outage succeeds', async () => {
    trustDoc({ ...liveToken })
    fail('put', TRUST, 1) // the save fails (mutateDoc retries only a 409 conflict)
    const first = await register('dev-1', { claimToken: 'ONCE1' })
    expect(first.status).toBe(503)
    expect(first.payload.error).toBe('trust_write_failed')
    expect(first.payload.accessToken).toBeUndefined()
    expect(stores.devices.get(TRUST).registrationTokenActive).toBe(true)
    expect(stores.devices.get(TRUST).claimFieldConsumed).toBeUndefined()

    const retry = await register('dev-1', { claimToken: 'ONCE1' })
    expect(retry.status).toBe(200)
    expect(retry.payload.trustState).toBe('trusted')
    expect(stores.devices.get(TRUST).syncTrustState).toBe('trusted')
    expect(stores.devices.get(TRUST).registrationTokenActive).toBe(false)
  })

  it('an admin-admitted device whose trust save fails gets 503 and keeps its admission', async () => {
    trustDoc({ syncTrustState: 'trusted' })
    stores.devices.set('dev-1', { _id: 'dev-1', authorizedUsers: [{ userProfileId: 'p1', adminAdmittedAt: 1, issuedAt: null }] })
    fail('put', TRUST, 5)
    const { status, payload } = await register('dev-1', {})
    expect(status).toBe(503)
    expect(payload.error).toBe('trust_write_failed')
    expect(stores.devices.get('dev-1').authorizedUsers[0].adminAdmittedAt).toBe(1)
  })

  it('a new registration whose first trust save fails gets 503, not a credential the store disagrees with', async () => {
    fail('put', TRUST, 5)
    const { status, payload } = await register('dev-1', {})
    expect(status).toBe(503)
    expect(payload.accessToken).toBeUndefined()
  })
})

describe('issue: a device row that cannot be read is not a new device', () => {
  it('a locked device whose row read fails gets 503 and its lock is not overwritten', async () => {
    trustDoc({ syncTrustState: 'unconfirmed' })
    stores.devices.set('dev-1', { _id: 'dev-1', locked: true, authorizedUsers: [] })
    fail('get', 'dev-1')
    const { status, payload } = await register('dev-1', {})
    expect(status).toBe(503)
    expect(payload.accessToken).toBeUndefined()
    expect(stores.devices.get('dev-1').locked).toBe(true)
  })

  it('a code-locked group: an admission that cannot be read is 503, not "code required"', async () => {
    stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationCode: 'SECRET', registrationOpen: false } } })
    stores.devices.set('dev-1', { _id: 'dev-1', authorizedUsers: [{ userProfileId: 'p1', adminAdmittedAt: 1 }] })
    fail('get', 'dev-1')
    const { status, payload } = await register('dev-1', {})
    expect(status).toBe(503)
    expect(payload.error).not.toBe('registration_code_required')
  })
})

describe('refresh: an outage is 503, never a fresh token for a locked user', () => {
  beforeEach(() => {
    mockRefreshPayload = { type: 'refresh', deviceId: 'dev-1', userProfileId: 'p1', groupId: GROUP }
    stores.devices.set('dev-1', { _id: 'dev-1', authorizedUsers: [{ userProfileId: 'p1', issuedAt: 1 }] })
  })

  it('ADMIT: a trusted user with a valid refresh token gets a new access token', async () => {
    trustDoc({ syncTrustState: 'trusted' })
    const { status, payload } = await call(refresh, 'dev-1', { refreshToken: 'r' })
    expect(status).toBe(200)
    expect(payload.accessToken).toBe('a2')
  })

  it('a locked user whose trust read fails gets 503, not a token', async () => {
    trustDoc({ syncTrustState: 'locked' })
    fail('get', TRUST)
    const { status, payload } = await call(refresh, 'dev-1', { refreshToken: 'r' })
    expect(status).toBe(503)
    expect(payload.error).toBe('trust_lookup_failed')
    expect(payload.accessToken).toBeUndefined()
  })

  it('a device row that cannot be read is 503, not 500', async () => {
    trustDoc({ syncTrustState: 'trusted' })
    fail('get', 'dev-1')
    const { status, payload } = await call(refresh, 'dev-1', { refreshToken: 'r' })
    expect(status).toBe(503)
    expect(payload.error).toBe('device_lookup_failed')
  })
})

describe('account login: an outage is 503', () => {
  it('ADMIT: a trusted user signs in', async () => {
    trustDoc({ syncTrustState: 'trusted' })
    const { status } = await call(accountLogin, 'dev-2', { username: 'salma', password: 'pw' })
    expect(status).toBe(200)
  })

  it('a locked user whose trust read fails gets 503, not an unconfirmed session', async () => {
    trustDoc({ syncTrustState: 'locked' })
    fail('get', TRUST)
    const { status, payload } = await call(accountLogin, 'dev-2', { username: 'salma', password: 'pw' })
    expect(status).toBe(503)
    expect(payload.accessToken).toBeUndefined()
  })
})

/**
 * A claim is idempotent: the tablet sends one random key per claim, and the code is spent last in one
 * write recording device + key (`claimConsumedBy`). Failures before the spend leave the code live; a
 * lost reply is recovered by the same device and key; any other device or key is refused.
 */
describe('issue: a claim is idempotent (one key per claim, spent last)', () => {
  const liveToken = { registrationToken: 'ONCE1', registrationTokenActive: true, registrationTokenReusable: false }
  const claimQr = (key) => ({ claimToken: 'ONCE1', ...(key ? { idempotencyKey: key } : {}) })

  it('ADMIT: a live once-only code registers, is spent, and records who spent it', async () => {
    trustDoc({ ...liveToken })
    const { status, payload } = await register('dev-1', claimQr('k1'))
    expect(status).toBe(200)
    expect(payload.accessToken).toBe('a')
    const d = stores.devices.get(TRUST)
    expect(d.registrationTokenActive).toBe(false)
    expect(d.claimFieldConsumed).toBe(true)
    expect(d.claimConsumedBy).toEqual(expect.objectContaining({ deviceId: 'dev-1', idempotencyKey: 'k1' }))
  })

  it('a device-row write that fails after trust is saved leaves the code LIVE, and the retry succeeds', async () => {
    trustDoc({ ...liveToken })
    fail('put', 'dev-1', 1)
    const first = await register('dev-1', claimQr('k1'))
    expect(first.status).not.toBe(200)
    expect(first.payload.accessToken).toBeUndefined()
    expect(stores.devices.get(TRUST).registrationTokenActive).toBe(true)
    expect(stores.devices.get(TRUST).claimFieldConsumed).toBeUndefined()

    const retry = await register('dev-1', claimQr('k1'))
    expect(retry.status).toBe(200)
    expect(stores.devices.get(TRUST).registrationTokenActive).toBe(false)
  })

  it('the spend write itself failing is 503, leaves the code live, and the retry succeeds', async () => {
    trustDoc({ ...liveToken })
    // Writes in order: trust save, the one-time scope pin (resolveUserSync), then the spend, which fails.
    fail('put', TRUST, 1, 2)
    const first = await register('dev-1', claimQr('k1'))
    expect(first.status).toBe(503)
    expect(first.payload.error).toBe('trust_write_failed')
    expect(first.payload.accessToken).toBeUndefined()
    expect(stores.devices.get(TRUST).registrationTokenActive).toBe(true)
    expect(stores.devices.get(TRUST).claimFieldConsumed).toBeUndefined()

    const retry = await register('dev-1', claimQr('k1'))
    expect(retry.status).toBe(200)
    expect(stores.devices.get(TRUST).registrationTokenActive).toBe(false)
  })

  it('a reply lost after the spend: the same device with the same key gets the credential again', async () => {
    trustDoc({ ...liveToken })
    expect((await register('dev-1', claimQr('k1'))).status).toBe(200)
    const retry = await register('dev-1', claimQr('k1'))
    expect(retry.status).toBe(200)
    expect(retry.payload.accessToken).toBe('a')
    expect(retry.payload.trustState).toBe('trusted')
  })

  it('the same key from a DIFFERENT device is refused: the slip is still spent', async () => {
    trustDoc({ ...liveToken })
    await register('dev-1', claimQr('k1'))
    const other = await register('dev-2', claimQr('k1'))
    expect(other.status).toBe(403)
    expect(other.payload.error).toBe('claim_already_used_sign_in')
    expect(other.payload.accessToken).toBeUndefined()
  })

  it('the same device with a different key, or none, is refused', async () => {
    trustDoc({ ...liveToken })
    await register('dev-1', claimQr('k1'))
    expect((await register('dev-1', claimQr('k2'))).status).toBe(403)
    expect((await register('dev-1', claimQr())).status).toBe(403)
  })

  it('a retry after the 24 h window is refused', async () => {
    trustDoc({ ...liveToken })
    await register('dev-1', claimQr('k1'))
    stores.devices.get(TRUST).claimConsumedBy.at = Date.now() - 25 * 60 * 60 * 1000
    const late = await register('dev-1', claimQr('k1'))
    expect(late.status).toBe(403)
    expect(late.payload.accessToken).toBeUndefined()
  })

  it('a retry restores what she had, never more: a lock written since the spend stands', async () => {
    trustDoc({ ...liveToken })
    await register('dev-1', claimQr('k1'))
    stores.devices.get(TRUST).syncTrustState = 'locked'
    const retry = await register('dev-1', claimQr('k1'))
    expect(retry.status).toBe(423)
    expect(retry.payload.accessToken).toBeUndefined()
  })

  it('claim-by-field: the same device and key recover a lost reply; another device is refused', async () => {
    trustDoc({ ...liveToken }) // minting a code is what opens the field door
    expect((await register('dev-1', { claimCode: '990001', idempotencyKey: 'f1' })).status).toBe(200)
    expect(stores.devices.get(TRUST).claimFieldConsumed).toBe(true)
    const retry = await register('dev-1', { claimCode: '990001', idempotencyKey: 'f1' })
    expect(retry.status).toBe(200)
    expect(retry.payload.accessToken).toBe('a')
    const other = await register('dev-2', { claimCode: '990001', idempotencyKey: 'f1' })
    expect(other.status).toBe(403)
    expect(other.payload.error).toBe('claim_already_used')
  })

  it('two devices racing on one live code: the one whose spend lands second gets no credential', async () => {
    trustDoc({ ...liveToken })
    // dev-1 spends the code while dev-2's request is already past the code check.
    mockPutHooks['dev-2'] = () => {
      const d = stores.devices.get(TRUST)
      stores.devices.set(TRUST, { ...d, registrationTokenActive: false, claimFieldConsumed: true, claimConsumedBy: { deviceId: 'dev-1', idempotencyKey: 'k1', at: Date.now() } })
    }
    const late = await register('dev-2', claimQr('k2'))
    expect(late.status).toBe(403)
    expect(late.payload.error).toBe('claim_already_used_sign_in')
    expect(late.payload.accessToken).toBeUndefined()
    expect(stores.devices.get(TRUST).claimConsumedBy.deviceId).toBe('dev-1')
  })
})

/**
 * `readUserSync`: only a 404 means "no scope on record"; any other failure is 503 `trust_lookup_failed`,
 * so a CouchDB blip cannot pin the profile's legacy scope over an administrator's.
 */
describe('resolveUserSync: a failed scope read is not "no scope on record"', () => {
  const { resolveUserSync } = require('./device-credential-issue.js')
  const ADMIN_SCOPE = [{ path: [{ level: 'school', value: 'S1' }] }]
  const LEGACY_SCOPE = [{ path: [{ level: 'region', value: 'R9' }] }]
  beforeEach(() => {
    trustDoc({ syncScope: ADMIN_SCOPE })
    stores.group.set('p1', { ...profile('p1', '990001'), syncScope: LEGACY_SCOPE })
  })

  it('ADMIT: the stored admin scope is what is delivered', async () => {
    const sync = await resolveUserSync(GROUP, 'p1')
    expect(sync.syncScope).toEqual(ADMIN_SCOPE)
  })

  it('a failed read is 503 and the admin scope is NOT overwritten by the legacy one', async () => {
    fail('get', TRUST, 1)
    await expect(resolveUserSync(GROUP, 'p1')).rejects.toMatchObject({ status: 503, code: 'trust_lookup_failed' })
    expect(stores.devices.get(TRUST).syncScope).toEqual(ADMIN_SCOPE)
  })

  it('ADMIT: no trust doc at all still migrates the legacy scope', async () => {
    stores.devices.delete(TRUST)
    const sync = await resolveUserSync(GROUP, 'p1')
    expect(sync.syncScope).toEqual(LEGACY_SCOPE)
  })
})

describe('claim/resolve: an outage is 503, not "invalid code"', () => {
  const { claimResolve } = require('./device-credential-issue.js')
  const liveToken = { registrationToken: 'ONCE1', registrationTokenActive: true, registrationTokenReusable: false }

  it('ADMIT: a live once-only code resolves to its profile', async () => {
    trustDoc({ ...liveToken })
    const { status, payload } = await call(claimResolve, undefined, { qrToken: 'ONCE1' })
    expect(status).toBe(200)
    expect(payload.result).toBe('ok')
    expect(payload.userProfileId).toBe('p1')
  })

  it('a token lookup that fails is 503 and discloses no profile', async () => {
    trustDoc({ ...liveToken })
    fail('query', 'userTrustByToken')
    const { status, payload } = await call(claimResolve, undefined, { qrToken: 'ONCE1' })
    expect(status).toBe(503)
    expect(payload.result).toBeUndefined()
    expect(payload.profile).toBeUndefined()
  })
})

describe('issue: a claim-by-field lookup that fails is 503, not a wrong guess', () => {
  it('503 claim_lookup_failed, no credential, nothing counted against her', async () => {
    trustDoc({ registrationToken: 'ONCE1', registrationTokenActive: true, registrationTokenReusable: false })
    fail('query', 'profileByFieldValue')
    const { status, payload } = await register('dev-1', { claimCode: '990001' })
    expect(status).toBe(503)
    expect(payload.error).toBe('claim_lookup_failed')
    expect(payload.accessToken).toBeUndefined()
    expect(stores.devices.get(TRUST).claimFailures).toBeUndefined()
  })
})

describe('account login: a device row that cannot be read gives no credential', () => {
  it('a locked device whose row read fails: no credential and the lock stands', async () => {
    trustDoc({ syncTrustState: 'trusted' })
    stores.devices.set('dev-2', { _id: 'dev-2', locked: true, authorizedUsers: [] })
    fail('get', 'dev-2')
    mockFaults.push({ op: 'put', id: 'dev-2', status: 409 })
    const { status, payload } = await call(accountLogin, 'dev-2', { username: 'salma', password: 'pw' })
    expect(status).not.toBe(200)
    expect(payload.accessToken).toBeUndefined()
    expect(stores.devices.get('dev-2').locked).toBe(true)
  })
})
