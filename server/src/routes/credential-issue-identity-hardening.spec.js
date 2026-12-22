/**
 * "Already trusted" is not an authenticator: `issue()` must not hand tokens to a caller who merely names a trusted user's
 * `username` and `userProfileId` (profile ids are not secret). Trust is re-issued only to a device that already holds a
 * binding for that user; everyone else registers through a door (QR, claim-by-field) or the central account.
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
  issueDeviceCredential: ({ userProfileId, trustState }) => ({ accessToken: `token-for-${userProfileId}`, refreshToken: 'r', accessExpiresAt: 'z', mintedTrust: trustState }),
  refreshDeviceAccessToken: () => ({}),
  // A refresh token is `refresh:<deviceId>:<userProfileId>` here; see
  // credential-issue-binding-artefact.spec.js for why the device record stopped being proof.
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
const VICTIM = 'user-profile-victim'
const { issue } = require('./device-credential-issue.js')

const trusted = (userProfileId, extra = {}) => stores.devices.set(`user-trust:${userProfileId}`, {
  _id: `user-trust:${userProfileId}`, type: 'user-trust', userProfileId, syncTrustState: 'trusted', ...extra
})

/** A device document that already records this user — the legitimate retry case. */
const deviceBoundTo = (deviceId, userProfileId) => stores.devices.set(deviceId, {
  _id: deviceId, deviceId, type: 'improved-device',
  authorizedUsers: [{ username: 'victim', userProfileId, trustState: 'trusted' }]
})

const groupConfig = (improvedSync) => stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync } })

async function issueOn (deviceId, body) {
  let status = 200
  let payload = null
  const res = {
    status (code) { status = code; return this },
    send (data) { payload = data; return this }
  }
  await issue({ params: { groupId: GROUP, deviceId }, body }, res)
  return { status, body: payload }
}

beforeEach(() => {
  stores.devices.clear()
  stores.group.clear()
  stores.groups.clear()
})

describe('a pre-existing trusted user cannot be re-issued to a stranger device', () => {
  it('refuses the takeover: no claim, no code, someone else profile id', async () => {
    trusted(VICTIM)
    const result = await issueOn('attacker-device', { username: 'victim', userProfileId: VICTIM })
    expect(result.status).toBe(403)
    expect(result.body.accessToken).toBeUndefined()
  })

  it('says what to do instead, rather than failing opaquely', async () => {
    trusted(VICTIM)
    const result = await issueOn('attacker-device', { username: 'victim', userProfileId: VICTIM })
    expect(result.body.error).toBe('sign_in_required')
  })

  it('is not bypassed by knowing the group entry code', async () => {
    // The entry code is a GROUP secret printed on a handout. It admits a new registration; it must
    // never confer another user's identity.
    groupConfig({ entryCode: 'SCHOOL2026', reusableEntryCode: true, registrationMode: 'closed' })
    trusted(VICTIM)
    const result = await issueOn('attacker-device', { username: 'victim', userProfileId: VICTIM, entryCode: 'SCHOOL2026' })
    expect(result.status).toBe(403)
  })

  it('is not bypassed by the legacy secondDevice flag', async () => {
    trusted(VICTIM)
    const result = await issueOn('attacker-device', { username: 'victim', userProfileId: VICTIM, secondDevice: true })
    expect(result.status).toBe(403)
  })

  it('ignores trust stamped on the client-writable profile: with no store record she registers unconfirmed', async () => {
    stores.group.set(VICTIM, { _id: VICTIM, form: { id: 'user-profile' }, syncTrustState: 'trusted' })
    const result = await issueOn('attacker-device', { username: 'victim', userProfileId: VICTIM })
    expect(result.body.trustState).not.toBe('trusted')
    expect(stores.devices.get(`user-trust:${VICTIM}`).syncTrustState).not.toBe('trusted')
  })

  it('does not leak whether the profile exists', async () => {
    // An unknown profile in a group with no entry code registers as new; a known trusted one is
    // refused. Those must not be distinguishable in a way that turns this into a profile oracle...
    // and they are not: the refusal names the remedy, not the reason.
    trusted(VICTIM)
    const known = await issueOn('attacker-device', { username: 'victim', userProfileId: VICTIM })
    expect(known.body.error).toBe('sign_in_required')
    expect(JSON.stringify(known.body)).not.toContain('trusted')
  })
})

describe('the flows that must keep working', () => {
  it('allows the idempotent retry from the device that already holds her credential', async () => {
    // "Holds her credential" means it can present the refresh token minted with it. The device
    // document merely RECORDING her proved nothing: any device can write that record for any profile
    // id (finding 33).
    trusted(VICTIM)
    deviceBoundTo('her-device', VICTIM)
    const result = await issueOn('her-device', { username: 'victim', userProfileId: VICTIM, refreshToken: `refresh:her-device:${VICTIM}` })
    expect(result.status).toBe(200)
    expect(result.body.accessToken).toBe(`token-for-${VICTIM}`)
    expect(result.body.trustState).toBe('trusted')
  })

  it('allows a first registration, which has no trust on record yet', async () => {
    const result = await issueOn('new-device', { username: 'newcomer', userProfileId: 'user-profile-new' })
    expect(result.status).toBe(200)
    expect(result.body.accessToken).toBeTruthy()
  })

  it('allows a first registration that presents the group entry code', async () => {
    groupConfig({ entryCode: 'SCHOOL2026', reusableEntryCode: true, registrationMode: 'closed' })
    const result = await issueOn('new-device', { username: 'newcomer', userProfileId: 'user-profile-new', entryCode: 'SCHOOL2026' })
    expect(result.status).toBe(200)
    // Unconfirmed, not trusted: a shared group code admits, it does not vouch. See
    // registration-trust-policy.spec.js.
    expect(result.body.trustState).toBe('unconfirmed')
  })

  it('still refuses a first registration with no code when the group requires one', async () => {
    groupConfig({ entryCode: 'SCHOOL2026', reusableEntryCode: true, registrationMode: 'closed' })
    const result = await issueOn('new-device', { username: 'newcomer', userProfileId: 'user-profile-new' })
    expect(result.status).toBe(403)
    expect(result.body.error).toBe('registration_code_required')
  })

  it('refuses an UNCONFIRMED user on a stranger device: approving her later would arm that credential', async () => {
    trusted(VICTIM, { syncTrustState: 'unconfirmed' })
    const result = await issueOn('attacker-device', { username: 'victim', userProfileId: VICTIM })
    expect(result.status).toBe(403)
    expect(result.body.error).toBe('sign_in_required')
    expect(result.body.accessToken).toBeUndefined()
  })

  it('treats a stored state it does not know as an existing unconfirmed user: stranger device refused, record kept', async () => {
    trusted(VICTIM, { syncTrustState: 'Trusted' })
    const result = await issueOn('attacker-device', { username: 'victim', userProfileId: VICTIM })
    expect(result.status).toBe(403)
    expect(result.body.error).toBe('sign_in_required')
    expect(stores.devices.get(`user-trust:${VICTIM}`).syncTrustState).toBe('Trusted')
  })

  it('ADMIT: a stored state it does not know re-issues to her own device as unconfirmed, never trusted', async () => {
    trusted(VICTIM, { syncTrustState: 'bogus' })
    const result = await issueOn('her-device', { username: 'victim', userProfileId: VICTIM, refreshToken: `refresh:her-device:${VICTIM}` })
    expect(result.status).toBe(200)
    expect(result.body.trustState).toBe('unconfirmed')
  })

  it('re-issues an UNCONFIRMED user to her own device, which presents its refresh token', async () => {
    trusted(VICTIM, { syncTrustState: 'unconfirmed' })
    const result = await issueOn('her-device', { username: 'victim', userProfileId: VICTIM, refreshToken: `refresh:her-device:${VICTIM}` })
    expect(result.status).toBe(200)
    expect(result.body.trustState).toBe('unconfirmed')
  })

  it('keeps refusing a locked user, on any device', async () => {
    trusted(VICTIM, { syncTrustState: 'locked' })
    deviceBoundTo('her-device', VICTIM)
    const result = await issueOn('her-device', { username: 'victim', userProfileId: VICTIM })
    expect(result.status).toBe(423)
  })

  it('keeps the claim door open: a valid personal QR still binds a new device', async () => {
    groupConfig({ registrationMode: 'closed' })
    stores.devices.set(`user-trust:${VICTIM}`, {
      _id: `user-trust:${VICTIM}`, type: 'user-trust', userProfileId: VICTIM,
      syncTrustState: 'trusted', registrationToken: 'QR12345', registrationTokenActive: true
    })
    stores.group.set(VICTIM, { _id: VICTIM, form: { id: 'user-profile' } })
    const result = await issueOn('her-new-device', { username: 'victim', userProfileId: VICTIM, claimToken: 'QR12345' })
    expect(result.status).toBe(200)
    expect(result.body.accessToken).toBeTruthy()
  })
})
