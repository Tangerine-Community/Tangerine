/**
 * A still-live claim must not re-trust a locked or blocked user: the 'ok' claim branch of `issue()`
 * keeps 'locked'/'blocked' and the lockout check refuses with 423.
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
  stores.devices.clear(); stores.group.clear(); stores.groups.clear()
  stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationClaimField: 'teacher_no', registrationClaimMultiUse: true } } })
  stores.group.set('p1', profile('p1', '990001'))
})

describe.each([['blocked', 'user_blocked'], ['locked', 'user_locked']])('a %s teacher presenting a still-live reusable code on a new device', (state, error) => {
  it('is refused and stays ' + state, async () => {
    trustDoc('p1', { ...reusable, syncTrustState: state })
    const { status, payload } = await registerOn('new-device', { username: 'salma', userProfileId: 'p1', claimToken: 'REUSE123' })
    expect(status).toBe(423)
    expect(payload.error).toBe(error)
    expect(payload.accessToken).toBeUndefined()
    expect(stores.devices.get('user-trust:p1').syncTrustState).toBe(state)
  })
})

describe('a blocked teacher presenting a multi-use claim-by-field code (her minted token revoked)', () => {
  it('is refused and stays blocked', async () => {
    trustDoc('p1', { registrationToken: 'MINTED99', registrationTokenActive: false, registrationTokenRevoked: true, syncTrustState: 'blocked' })
    const { status, payload } = await registerOn('new-device', { username: 'salma', userProfileId: 'p1', claimCode: '990001' })
    expect(status).toBe(423)
    expect(payload.error).toBe('user_blocked')
    expect(payload.accessToken).toBeUndefined()
    expect(stores.devices.get('user-trust:p1').syncTrustState).toBe('blocked')
  })
})

describe('admit: the same live code still works for a user who is not locked out', () => {
  it('a NEW user (no trust state yet) becomes trusted', async () => {
    trustDoc('p1', { ...reusable })
    const { status, payload } = await registerOn('new-device', { username: 'salma', userProfileId: 'p1', claimToken: 'REUSE123' })
    expect(status).toBe(200)
    expect(payload.trustState).toBe('trusted')
    expect(payload.accessToken).toBe('a')
    expect(stores.devices.get('user-trust:p1').syncTrustState).toBe('trusted')
  })

  it('an already-trusted user stays trusted', async () => {
    trustDoc('p1', { ...reusable, syncTrustState: 'trusted' })
    const { status, payload } = await registerOn('new-device', { username: 'salma', userProfileId: 'p1', claimToken: 'REUSE123' })
    expect(status).toBe(200)
    expect(payload.accessToken).toBe('a')
    expect(stores.devices.get('user-trust:p1').syncTrustState).toBe('trusted')
  })

  it('a NEW user via the claim-by-field code becomes trusted', async () => {
    trustDoc('p1', { registrationToken: 'MINTED99', registrationTokenActive: true, registrationTokenRevoked: false })
    const { status, payload } = await registerOn('new-device', { username: 'salma', userProfileId: 'p1', claimCode: '990001' })
    expect(status).toBe(200)
    expect(payload.accessToken).toBe('a')
    expect(stores.devices.get('user-trust:p1').syncTrustState).toBe('trusted')
  })
})
