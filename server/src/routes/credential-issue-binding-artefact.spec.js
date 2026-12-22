/**
 * A binding record an attacker wrote is not proof of a door he passed: re-issue for an already trusted profile needs the device's signed
 * REFRESH token, not mere presence of a binding. The unconfirmed issue itself must keep working (it downloads nothing).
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
    async allDocs () { return { rows: Array.from(store.values()).map(doc => ({ id: doc._id, doc })) } },
    async query () { return { rows: [] } }
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))

/**
 * A refresh token here is the string `refresh:<deviceId>:<userProfileId>`; a token for one device/profile pair must not verify as another.
 */
jest.mock('../device-credential', () => ({
  credentialIsForGroup: jest.requireActual('../device-credential').credentialIsForGroup,
  issueDeviceCredential: ({ userProfileId, trustState }) => ({
    accessToken: `token-for-${userProfileId}`, refreshToken: 'r', accessExpiresAt: 'z', mintedTrust: trustState
  }),
  refreshDeviceAccessToken: () => ({}),
  verifyDeviceRefreshToken: (token) => {
    const parts = String(token || '').split(':')
    if (parts.length !== 3 || parts[0] !== 'refresh') { return null }
    return { deviceId: parts[1], userProfileId: parts[2], groupId: 'group-test' }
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
const VICTIM = 'user-profile-victim'
const ATTACKER_DEVICE = 'attacker-device'
const HER_DEVICE = 'her-device'
const { issue } = require('./device-credential-issue.js')

const refreshFor = (deviceId, userProfileId) => `refresh:${deviceId}:${userProfileId}`

const setTrust = (userProfileId, syncTrustState) => stores.devices.set(`user-trust:${userProfileId}`, {
  _id: `user-trust:${userProfileId}`, type: 'user-trust', userProfileId, syncTrustState
})

const bindingsOn = (deviceId) => ((stores.devices.get(deviceId) || {}).authorizedUsers || [])

async function issueOn (deviceId, body) {
  let status = 200
  let payload = null
  const res = { status (code) { status = code; return this }, send (data) { payload = data; return this } }
  await issue({ params: { groupId: GROUP, deviceId }, body }, res)
  return { status, body: payload }
}

beforeEach(() => {
  stores.devices.clear()
  stores.group.clear()
  stores.groups.clear()
})

describe('the artefact attack, start to finish', () => {

  it('refuses the second issue, even though the first one was allowed and left a binding', async () => {
    // 1. The attacker pre-empts a colleague who has not registered yet. Allowed, on purpose.
    const preempt = await issueOn(ATTACKER_DEVICE, { username: 'victim', userProfileId: VICTIM })
    expect(preempt.status).toBe(200)
    expect(preempt.body.trustState).toBe('unconfirmed')

    // 2. The artefact is on his device document. This is the thing the old gate believed.
    expect(bindingsOn(ATTACKER_DEVICE).map(b => b.userProfileId)).toContain(VICTIM)

    // 3. She is activated in the ordinary way.
    setTrust(VICTIM, 'trusted')

    // 4. The move that used to work.
    const takeover = await issueOn(ATTACKER_DEVICE, { username: 'victim', userProfileId: VICTIM })
    expect(takeover.status).toBe(403)
    expect(takeover.body.error).toBe('sign_in_required')
    expect(takeover.body.accessToken).toBeUndefined()
  })

  it('refuses it on the spent-claim path too, which read the same artefact', async () => {
    // The second consumer: with a claim code already consumed, holding a binding was itself grounds
    // to grant `trusted` outright AND write that trust to the server store. Same artefact, same
    // answer, and it has to be closed in both places or the fix is decorative.
    stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationClaimField: 'teacher_no' } } })
    stores.group.set(VICTIM, { _id: VICTIM, form: { id: 'user-profile' }, items: [{ inputs: [{ name: 'teacher_no', value: '990001' }] }] })
    await issueOn(ATTACKER_DEVICE, { username: 'victim', userProfileId: VICTIM })
    // Her once-only code has since been used on her own device, and the store records that.
    const trustDoc = stores.devices.get(`user-trust:${VICTIM}`) || { _id: `user-trust:${VICTIM}`, type: 'user-trust', userProfileId: VICTIM }
    stores.devices.set(`user-trust:${VICTIM}`, { ...trustDoc, syncTrustState: 'unconfirmed', claimFieldConsumed: true })

    const result = await issueOn(ATTACKER_DEVICE, { username: 'victim', userProfileId: VICTIM, claimCode: '990001' })
    expect(result.body.trustState).not.toBe('trusted')
    expect((stores.devices.get(`user-trust:${VICTIM}`) || {}).syncTrustState).not.toBe('trusted')
  })

  it('does not let the pre-empt seed the victim\'s sync scope', async () => {
    // The other side effect that lands before any gate: `resolveUserSync` adopts the body's scope as
    // the user's stored scope when nothing is on record. Whoever gets there first chooses how much
    // of the district she can see.
    setTrust(VICTIM, 'unconfirmed')
    await issueOn(ATTACKER_DEVICE, {
      username: 'victim', userProfileId: VICTIM, syncScope: [{ level: 'Region', value: 'everything' }]
    })
    // The scope lives on the user's own trust document, which the pre-empt must leave alone.
    expect((stores.devices.get(`user-trust:${VICTIM}`) || {}).syncScope).toBeUndefined()
  })

  it('still writes the binding, because inventory was never the problem', async () => {
    // The fix removes the binding's AUTHORITY, not the binding. An admin still needs to see which
    // users have appeared on which tablet.
    await issueOn(ATTACKER_DEVICE, { username: 'victim', userProfileId: VICTIM })
    expect(bindingsOn(ATTACKER_DEVICE)).toHaveLength(1)
  })
})

describe('the renewal that must keep working, now proved by a secret instead of a record', () => {

  it('re-issues on the device holding a valid refresh token for this user', async () => {
    // Her own tablet, 24 hours later: the access token has lapsed and the client asks for another.
    // Nothing about this is interactive, and it must not become interactive.
    setTrust(VICTIM, 'trusted')
    const result = await issueOn(HER_DEVICE, {
      username: 'victim', userProfileId: VICTIM, refreshToken: refreshFor(HER_DEVICE, VICTIM)
    })
    expect(result.status).toBe(200)
    expect(result.body.trustState).toBe('trusted')
    expect(result.body.accessToken).toBe(`token-for-${VICTIM}`)
  })

  it('refuses a refresh token minted for a DIFFERENT device', async () => {
    // Copying the victim's token off her tablet is a much higher bar than knowing her profile id,
    // but the token names its device and so does the request.
    setTrust(VICTIM, 'trusted')
    const result = await issueOn(ATTACKER_DEVICE, {
      username: 'victim', userProfileId: VICTIM, refreshToken: refreshFor(HER_DEVICE, VICTIM)
    })
    expect(result.status).toBe(403)
  })

  it('refuses a refresh token for a DIFFERENT user on the attacker\'s own device', async () => {
    // The attacker always holds one valid refresh token: his own. It must not vouch for anyone else.
    setTrust(VICTIM, 'trusted')
    const result = await issueOn(ATTACKER_DEVICE, {
      username: 'victim', userProfileId: VICTIM, refreshToken: refreshFor(ATTACKER_DEVICE, 'user-profile-attacker')
    })
    expect(result.status).toBe(403)
  })

  it('refuses an unverifiable, expired or absent refresh token', async () => {
    setTrust(VICTIM, 'trusted')
    for (const refreshToken of [undefined, null, '', 'not-a-token', 42, { a: 1 }]) {
      const result = await issueOn(ATTACKER_DEVICE, { username: 'victim', userProfileId: VICTIM, refreshToken })
      expect(result.status).toBe(403)
    }
  })

  it('refuses an unconfirmed user on a new device with no token: approval would arm it', async () => {
    setTrust(VICTIM, 'unconfirmed')
    const result = await issueOn('another-device', { username: 'victim', userProfileId: VICTIM })
    expect(result.status).toBe(403)
    expect(result.body.error).toBe('sign_in_required')
  })

  it('keeps refusing a locked user even with a perfectly good refresh token', async () => {
    // Lockout is the kill switch; renewal proof is not a way around it.
    setTrust(VICTIM, 'locked')
    const result = await issueOn(HER_DEVICE, {
      username: 'victim', userProfileId: VICTIM, refreshToken: refreshFor(HER_DEVICE, VICTIM)
    })
    expect(result.status).toBe(423)
  })

  it('does NOT let a first registration seed its own scope — own-records-only until an admin authors one (finding 100)', async () => {
    // The pull scope is an admin-authored fact. A self-registrant's request-body syncScope is never
    // adopted as authoritative, even on a first run with nobody to pre-empt: registration succeeds but
    // the user is own-records-only until an admin sets a scope (improved-devices.js, roster import).
    const result = await issueOn('new-device', {
      username: 'newcomer', userProfileId: 'user-profile-new', syncScope: [{ level: 'School', value: 'school-a' }]
    })
    expect(result.status).toBe(200)
    expect((stores.devices.get('user-trust:user-profile-new') || {}).syncScope)
      .not.toEqual([{ level: 'School', value: 'school-a' }])
    expect(result.body.syncScope).toEqual([])
  })
})
