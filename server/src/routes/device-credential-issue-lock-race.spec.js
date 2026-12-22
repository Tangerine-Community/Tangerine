/**
 * An admin lock landing between issue()'s trust read and writeUserTrust must not be overwritten with 'trusted'.
 * The fake devices DB simulates it: the trust row is 'unconfirmed' for issue()'s read and 'locked' on the next read (mutateDoc's).
 */
const stores = { devices: new Map(), group: new Map(), groups: new Map() }
// jest.mock factories may only touch variables named mock*; this one is read lazily at call time.
let mockLock = null

jest.mock('pouchdb', () => function FakePouch (url) {
  const name = String(url).split('/').pop()
  const store = name.endsWith('-devices') ? stores.devices : (name === 'groups' ? stores.groups : stores.group)
  return {
    async get (id) {
      if (mockLock && store === stores.devices && id === mockLock.id) {
        if (mockLock.reads-- <= 0 && !mockLock.fired) { mockLock.fired = true; store.set(id, { ...store.get(id), syncTrustState: 'locked' }) }
      }
      if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return store.get(id)
    },
    async put (doc) { store.set(doc._id, doc); return { ok: true } },
    async allDocs () { return { rows: Array.from(stores.devices.values()).map(doc => ({ id: doc._id, doc })) } },
    async query (view, options = {}) {
      if (view === 'userTrustByToken') { return { rows: Array.from(store.values()).filter(d => d.type === 'user-trust' && String(d.registrationToken || '').trim() && (options.key === undefined || String(d.registrationToken).trim() === options.key)).map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d })) } }
      if (view === 'profileByFieldValue') {
        const [field, value] = options.key
        return { rows: Array.from(stores.group.values()).filter(p => p.form && p.form.id === 'user-profile' && p.items.some(i => i.inputs.some(n => n.name === field && n.value === value))).map(p => ({ id: p._id, value: p })) }
      }
      if (view !== 'responsesByFormId') { return { rows: [] } }
      return {
        rows: Array.from(stores.group.values())
          .filter(doc => doc.form && doc.form.id === options.key)
          .map(doc => ({ id: doc._id, doc }))
      }
    }
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('../device-credential', () => ({
  credentialIsForGroup: jest.requireActual('../device-credential').credentialIsForGroup,
  issueDeviceCredential: () => ({ accessToken: 'a', refreshToken: 'r', accessExpiresAt: 'z' }),
  refreshDeviceAccessToken: () => ({}),
  verifyDeviceRefreshToken: () => null
}))
jest.mock('./group-accounts.js', () => ({
  provisionConsentedAccount: async () => ({ ok: true }),
  recordAccountOptOut: async () => true,
  readAccountConsentState: async () => ({ hasActiveAccount: true, optedOut: false }),
  verifyAccountPassword: async () => ({ ok: false }),
  changeAccountPassword: async () => ({ ok: false }),
  normalizeUsername: (u) => String(u || '').toLowerCase()
}))

const GROUP = 'group-test'
const { issue } = require('./device-credential-issue.js')

function profile (id, teacherNo) {
  return { _id: id, form: { id: 'user-profile' }, items: [{ inputs: [{ name: 'teacher_no', value: teacherNo }] }] }
}
function trustDoc (userProfileId, fields) {
  stores.devices.set(`user-trust:${userProfileId}`, { _id: `user-trust:${userProfileId}`, type: 'user-trust', userProfileId, ...fields })
}
async function registerOn (deviceId, body) {
  let status = 200
  let payload
  const res = { status (c) { status = c; return this }, send (b) { payload = b; return this } }
  await issue({ params: { groupId: GROUP, deviceId }, body }, res)
  return { status, payload }
}
const reusable = { registrationToken: 'REUSE123', registrationTokenActive: true, registrationTokenReusable: true, registrationTokenRevoked: false }

beforeEach(() => {
  stores.devices.clear(); stores.group.clear(); stores.groups.clear(); mockLock = null
  stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationClaimField: 'teacher_no', registrationClaimMultiUse: true } } })
  stores.group.set('p1', profile('p1', '990001'))
})

describe('an admin lock landing between the trust read and the trust write', () => {
  it('admit: no concurrent lock -> trusted, 200', async () => {
    trustDoc('p1', { ...reusable, syncTrustState: 'unconfirmed' })
    const { status, payload } = await registerOn('new-device', { username: 'salma', userProfileId: 'p1', claimToken: 'REUSE123' })
    expect(status).toBe(200)
    expect(payload.trustState).toBe('trusted')
    expect(stores.devices.get('user-trust:p1').syncTrustState).toBe('trusted')
  })

  it('is not overwritten with trusted; issue answers 423', async () => {
    trustDoc('p1', { ...reusable, syncTrustState: 'unconfirmed' })
    mockLock = { id: 'user-trust:p1', reads: 1 }
    const { status, payload } = await registerOn('new-device', { username: 'salma', userProfileId: 'p1', claimToken: 'REUSE123' })
    expect(mockLock.fired).toBe(true) // the race really happened
    expect(stores.devices.get('user-trust:p1').syncTrustState).toBe('locked')
    expect(status).toBe(423)
    expect(payload.accessToken).toBeUndefined()
  })
})
