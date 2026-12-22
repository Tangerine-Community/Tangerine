/**
 * A spent once-only code must not bind a new device: it grants trust only as an idempotent retry
 * from the same device already bound to this user; any other device is refused.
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
      // Keyed token lookup on the devices store. A fake that answered `{rows:[]}` here would model a
      // view that exists and holds nothing, which is not the same as one that has never been pushed.
      if (view === 'userTrustByToken') { return { rows: Array.from(store.values()).filter(d => d.type === 'user-trust' && String(d.registrationToken || '').trim() && (options.key === undefined || String(d.registrationToken).trim() === options.key)).map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d })) } }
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
  verifyDeviceRefreshToken: (token) => {
    const parts = String(token || '').split(':')
    return parts.length === 3 && parts[0] === 'refresh' ? { deviceId: parts[1], userProfileId: parts[2], groupId: 'group-test' } : null
  }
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

/** A CONSUMED once-only minted code owned by `userProfileId`. */
function spentCode (userProfileId, code) {
  stores.devices.set(`user-trust:${userProfileId}`, {
    _id: `user-trust:${userProfileId}`, type: 'user-trust', userProfileId,
    registrationToken: code, registrationTokenActive: false, registrationTokenRevoked: false,
    syncTrustState: 'trusted' // she is already trusted from her first device — the old shortcut
  })
}

async function registerOn (deviceId, body) {
  let status = 200
  let payload
  const res = { status (c) { status = c; return this }, send (b) { payload = b; return this } }
  await issue({ params: { groupId: GROUP, deviceId }, body }, res)
  return { status, payload }
}

beforeEach(() => {
  stores.devices.clear(); stores.group.clear(); stores.groups.clear()
  stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationClaimField: 'teacher_no' } } })
})

describe('a spent once-only code presented on a DIFFERENT device (the attacker)', () => {
  it('is REFUSED and sent to sign in — it cannot mint a trusted credential', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    spentCode('p1', '990001')

    // A brand-new device (never bound to p1) types the used slip and even asks for the old shortcut.
    const { status, payload } = await registerOn('attacker-device', {
      username: 'mallory', userProfileId: 'p1', claimCode: '990001', secondDevice: true
    })

    expect(status).toBe(403)
    expect(payload.error).toBe('claim_already_used_sign_in')
    // No credential was minted for the attacker.
    expect(payload.accessToken).toBeUndefined()
  })
})

describe('a spent once-only code on the SAME device that already holds the user (idempotent retry)', () => {
  it('still succeeds — a dropped network after the first consume must not lock the teacher out', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    spentCode('p1', '990001')
    // She registered here already, so this device holds her credential and can present its refresh
    // token. The device DOCUMENT recording her is not the proof -- any device can write that record
    // for any profile id, which is finding 33.
    stores.devices.set('her-device', {
      _id: 'her-device', deviceId: 'her-device', type: 'improved-device',
      authorizedUsers: [{ userProfileId: 'p1', username: 'salma', trustState: 'trusted' }]
    })

    const { status, payload } = await registerOn('her-device', {
      username: 'salma', userProfileId: 'p1', claimCode: '990001', refreshToken: 'refresh:her-device:p1'
    })

    expect(status).toBe(200)
    expect(payload.trustState).toBe('trusted')
    expect(payload.accessToken).toBe('a')
  })
})

// Audit run-1 #19: the retry branch above wrote 'trusted' without reading the current trust, so a
// blocked or locked teacher undid the block with her spent slip and her tablet's old refresh token.
describe.each([['blocked', 'user_blocked'], ['locked', 'user_locked']])('a %s teacher retrying her spent code on her own device', (state, error) => {
  it('stays ' + state + ' and gets no credential', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    spentCode('p1', '990001')
    stores.devices.get('user-trust:p1').syncTrustState = state
    stores.devices.set('her-device', {
      _id: 'her-device', deviceId: 'her-device', type: 'improved-device',
      authorizedUsers: [{ userProfileId: 'p1', username: 'salma', trustState: 'trusted' }]
    })

    const { status, payload } = await registerOn('her-device', {
      username: 'salma', userProfileId: 'p1', claimCode: '990001', refreshToken: 'refresh:her-device:p1'
    })

    expect(status).toBe(423)
    expect(payload.error).toBe(error)
    expect(payload.accessToken).toBeUndefined()
    expect(stores.devices.get('user-trust:p1').syncTrustState).toBe(state)
  })
})
