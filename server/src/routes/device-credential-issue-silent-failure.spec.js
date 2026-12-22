/**
 * Silent failures in device-credential-issue.js the outage spec does not reach: unreadable tokens/profiles must not read as
 * "none" (only a 404 is "no token", else 503), a failed opt-out save must not be ignored, and accountChangePassword must not 500 on an outage.
 * Harness copied from device-credential-issue-outage.spec.js.
 */
const stores = { devices: new Map(), group: new Map(), groups: new Map() }
let mockFaults = []
let mockOptOutResult = { ok: true }
let mockConsent = { hasActiveAccount: false, optedOut: false }
let mockProvision = { ok: true }
let mockProvisionArgs = null
let mockChangePassword = async () => ({ ok: true, account: { userProfileId: 'p1' } })

function mockTakeFault (op, id) {
  const f = mockFaults.find(x => x.op === op && x.id === id && x.times !== 0)
  if (!f) return null
  if (typeof f.times === 'number') f.times--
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
      store.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true }
    },
    async allDocs () { return { rows: Array.from(store.values()).map(doc => ({ id: doc._id, doc })) } },
    async query (view, options = {}) {
      if (view === 'userTrustByToken') { return { rows: Array.from(store.values()).filter(d => d.type === 'user-trust' && String(d.registrationToken || '').trim() && (options.key === undefined || String(d.registrationToken).trim() === options.key)).map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d })) } }
      if (view !== 'responsesByFormId') { return { rows: [] } }
      return { rows: Array.from(stores.group.values()).filter(doc => doc.form && doc.form.id === options.key).map(doc => ({ id: doc._id, doc })) }
    }
  }
})
jest.mock('tangy-log', () => ({ log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() } }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('../reconcile-on-sync', () => ({ onSyncSession () {} }))
jest.mock('../device-credential', () => ({
  credentialIsForGroup: jest.requireActual('../device-credential').credentialIsForGroup,
  issueDeviceCredential: () => ({ accessToken: 'a', refreshToken: 'r', accessExpiresAt: 'z' }),
  refreshDeviceAccessToken: () => ({ accessToken: 'a2', accessExpiresAt: 'z2' }),
  verifyDeviceRefreshToken: () => null
}))
jest.mock('./group-accounts.js', () => ({
  provisionConsentedAccount: async (...args) => { mockProvisionArgs = args; return mockProvision },
  recordAccountOptOut: async () => mockOptOutResult,
  readAccountConsentState: async () => mockConsent,
  verifyAccountPassword: async () => ({ ok: true, account: { userProfileId: 'p1' } }),
  changeAccountPassword: (...args) => mockChangePassword(...args),
  normalizeUsername: (u) => String(u || '').toLowerCase()
}))

const { log } = require('tangy-log')
const { unavailable } = require('../util/couch-docs.js')
const GROUP = 'group-test'
const TRUST = 'user-trust:p1'
const dci = require('./device-credential-issue.js')

function profile (id, extra) { return Object.assign({ _id: id, form: { id: 'user-profile' }, items: [{ inputs: [] }] }, extra) }
function trustDoc (fields) { stores.devices.set(TRUST, { _id: TRUST, type: 'user-trust', userProfileId: 'p1', ...fields }) }
function fail (op, id, times = 1) { mockFaults.push({ op, id, times }) }
async function call (handler, deviceId, body) {
  let status = 200
  let payload
  const res = { status (c) { status = c; return this }, send (b) { payload = b; return this } }
  await handler({ params: { groupId: GROUP, deviceId }, body }, res)
  return { status, payload }
}
const register = (body) => call(dci.issue, 'dev-1', { username: 'salma', userProfileId: 'p1', ...body })
const logged = (fn, text) => fn.mock.calls.some(args => String(args[0]).includes(text))

beforeEach(() => {
  stores.devices.clear(); stores.group.clear(); stores.groups.clear()
  mockFaults = []; mockOptOutResult = { ok: true }; mockConsent = { hasActiveAccount: false, optedOut: false }
  mockProvision = { ok: true }
  mockChangePassword = async () => ({ ok: true, account: { userProfileId: 'p1' } })
  jest.clearAllMocks()
  stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: {} } })
  stores.group.set('p1', profile('p1'))
})

describe('readUserToken: only a 404 is "no token"', () => {
  it('ADMIT: reads a minted token; a user with no trust doc has none', async () => {
    trustDoc({ registrationToken: 'QR1', registrationTokenActive: true })
    expect(await dci.readUserToken(GROUP, 'p1')).toMatchObject({ token: 'QR1', active: true, revoked: false })
    expect(await dci.readUserToken(GROUP, 'p-none')).toBeNull()
  })

  it('a failed read throws 503 trust_lookup_failed, so user-block reports failed, not none', async () => {
    trustDoc({ registrationToken: 'QR1', registrationTokenActive: true })
    fail('get', TRUST)
    await expect(dci.readUserToken(GROUP, 'p1')).rejects.toMatchObject({ status: 503, code: 'trust_lookup_failed' })
  })
})

describe('migrateLegacyProfileToken: an unreadable profile is not a token-less one', () => {
  it('ADMIT: migrates a legacy token off the profile', async () => {
    stores.group.set('p1', profile('p1', { registrationToken: 'OLD1' }))
    expect(await dci.migrateLegacyProfileToken(GROUP, 'p1')).toMatchObject({ token: 'OLD1' })
    expect(stores.devices.get(TRUST).registrationToken).toBe('OLD1')
  })

  it('a missing profile has no legacy token', async () => {
    expect(await dci.migrateLegacyProfileToken(GROUP, 'p-none')).toBeNull()
  })

  it('a failed profile read throws 503 profile_lookup_failed', async () => {
    stores.group.set('p1', profile('p1', { registrationToken: 'OLD1' }))
    fail('get', 'p1')
    await expect(dci.migrateLegacyProfileToken(GROUP, 'p1')).rejects.toMatchObject({ status: 503, code: 'profile_lookup_failed' })
  })
})

describe('profileExistsInGroup: refusal bookkeeping does not skip in silence', () => {
  it('ADMIT: a blocked user is refused 423 and the refused attempt is recorded on the device', async () => {
    trustDoc({ syncTrustState: 'blocked' })
    const { status } = await register({})
    expect(status).toBe(423)
    expect(stores.devices.get('dev-1')).toBeTruthy()
  })

  it('an unreadable profile still refuses 423, and the skipped bookkeeping reaches the log', async () => {
    trustDoc({ syncTrustState: 'blocked' })
    fail('get', 'p1', 50)
    const { status } = await register({})
    expect(status).toBe(423)
    expect(stores.devices.get('dev-1')).toBeUndefined()
    expect(logged(log.warn, 'profile_lookup_failed')).toBe(true)
  })
})

describe('issue: an opt-out that does not land is acted on', () => {
  const live = { registrationToken: 'ONCE1', registrationTokenActive: true, registrationTokenReusable: false }

  it('ADMIT: a trusted user with no account and no opt-out is offered one', async () => {
    trustDoc(live)
    const { status, payload } = await register({ claimToken: 'ONCE1' })
    expect(status).toBe(200)
    expect(payload.accountProvisioning.offer).toBe(true)
  })

  it('a failed opt-out is logged as an error and the same reply does NOT offer the account', async () => {
    trustDoc(live)
    mockOptOutResult = { ok: false, reason: 'accounts_read_failed' }
    const { status, payload } = await register({ claimToken: 'ONCE1', accountOptOut: true })
    expect(status).toBe(200)
    expect(payload.accountProvisioning.offer).toBe(false)
    expect(logged(log.error, 'opt-out NOT recorded')).toBe(true)
  })
})

describe('accountChangePassword: an outage is 503', () => {
  it('ADMIT: a successful change completes the session', async () => {
    const { status, payload } = await call(dci.accountChangePassword, 'dev-1', { username: 'salma', currentPassword: 'a', newPassword: 'b' })
    expect(status).toBe(200)
    expect(payload.accessToken).toBe('a')
  })

  it('an unreadable account store answers 503 accounts_read_failed, not 500', async () => {
    mockChangePassword = async () => { throw unavailable('accounts_read_failed', new Error('down')) }
    const { status, payload } = await call(dci.accountChangePassword, 'dev-1', { username: 'salma', currentPassword: 'a', newPassword: 'b' })
    expect(status).toBe(503)
    expect(payload.error).toBe('accounts_read_failed')
  })
})

// Finding 121 (b). A name clash for a teacher who registered with a personal code is never "was that
// you?": the code already proved who she is, so somebody else holds the name. The server knows the code
// was spent on her trust document; the tablet does not, so the clash says so.
describe('issue: a username clash says whether the profile was claimed with a code', () => {
  const live = { registrationToken: 'ONCE1', registrationTokenActive: true, registrationTokenReusable: false }

  it('a clash on a claimed profile carries claimed: true', async () => {
    trustDoc(live)
    mockProvision = { ok: false, reason: 'username_taken', profileUsername: null }
    const { payload } = await register({ claimToken: 'ONCE1', accountPassword: 'Salma#Pass2026' })
    expect(payload.accountProvision.reason).toBe('username_taken')
    expect(payload.accountProvision.claimed).toBe(true)
  })

  it('ADMIT: a clash on a profile no code was spent on carries claimed: false', async () => {
    // A first registration: no trust on record, so the group's entry door leaves her unconfirmed.
    mockProvision = { ok: false, reason: 'username_taken', profileUsername: null }
    const { payload } = await register({ accountPassword: 'Salma#Pass2026' })
    expect(payload.accountProvision.reason).toBe('username_taken')
    expect(payload.accountProvision.claimed).toBe(false)
  })
})

// run-5 #8. Replacing an admin/import temp password needs a caller that PROVED the profile. The flag
// follows the trust the issue ended with: a personal code claim proves her; an entry-code registration
// (unconfirmed) does not.
describe('issue: only a proved caller may replace a temp password', () => {
  it('ADMIT: a personal-code claim (ends trusted) passes mayRotateTempPassword: true', async () => {
    trustDoc({ registrationToken: 'ONCE1', registrationTokenActive: true, registrationTokenReusable: false })
    const { payload } = await register({ claimToken: 'ONCE1', accountPassword: 'Salma#Pass2026' })
    expect(payload.trustState).toBe('trusted')
    expect(mockProvisionArgs[5]).toEqual({ mayRotateTempPassword: true })
  })

  it('an unconfirmed registration passes mayRotateTempPassword: false', async () => {
    // A first registration: no trust on record, so the group's entry door leaves her unconfirmed.
    const { payload } = await register({ accountPassword: 'Attacker#Pass1' })
    expect(payload.trustState).toBe('unconfirmed')
    expect(mockProvisionArgs[5]).toEqual({ mayRotateTempPassword: false })
  })
})

// run-5 #17. A server-owned id is never a user. `roster-import-service-account` is the createdBy of every
// imported record, so a device bound to it would pull all of them once an admin activated it.
describe('issue: a server-owned id can never become a user', () => {
  it('ADMIT: an ordinary profile id still registers', async () => {
    const { status } = await register({})
    expect(status).toBe(200)
  })

  it.each(['roster-import-service-account', 'module-registry', 'digest:abc'])('%s is refused 400 and no trust doc is written', async (id) => {
    stores.group.set(id, profile(id))
    const { status, payload } = await call(dci.issue, 'dev-1', { username: 'x', userProfileId: id, entryCode: 'any' })
    expect(status).toBe(400)
    expect(payload.error).toBe('invalid_user_profile_id')
    expect(stores.devices.has(`user-trust:${id}`)).toBe(false)
  })
})
