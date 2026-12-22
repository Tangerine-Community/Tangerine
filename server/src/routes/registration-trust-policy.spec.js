/**
 * Policy: trusted is granted by a personal code (per-user QR or claim-by-field) and nothing else.
 * Self-registration with a shared entry code lands `unconfirmed` (upload-only); `defaultTrust` can quarantine, never elevate.
 * Closed registration means closed: code-less registration is refused and public config reports `codeRequired: true`.
 */

const stores = { devices: new Map(), group: new Map(), groups: new Map() }
// Set to make every read of the group metadata fail the way a busy CouchDB does (not a 404).
const failures = { groupsRead: false }

jest.mock('pouchdb', () => function FakePouch (url) {
  const name = String(url).split('/').pop()
  const store = name.endsWith('-devices') ? stores.devices : (name === 'groups' ? stores.groups : stores.group)
  return {
    async get (id) {
      if (name === 'groups' && failures.groupsRead) { const e = new Error('timeout'); e.status = 500; throw e }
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
  issueDeviceCredential: ({ trustState }) => ({ accessToken: 'a', refreshToken: 'r', accessExpiresAt: 'z', mintedTrust: trustState }),
  refreshDeviceAccessToken: () => ({}),
  verifyDeviceRefreshToken: () => ({})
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
const { issue, precheckCode, registrationConfig } = require('./device-credential-issue.js')

const config = (improvedSync) => stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync } })

function call (handler, body, params = {}) {
  let status = 200
  let payload = null
  const res = {
    status (code) { status = code; return this },
    send (data) { payload = data; return this }
  }
  return handler({ params: { groupId: GROUP, deviceId: 'device-1', ...params }, body }, res)
    .then(() => ({ status, body: payload }))
}

const register = (body) => call(issue, body)

beforeEach(() => {
  stores.devices.clear()
  stores.group.clear()
  stores.groups.clear()
  failures.groupsRead = false
})

describe('a shared entry code admits, it does not vouch', () => {
  it('lands a valid-entry-code registration UNCONFIRMED, not trusted', async () => {
    config({ entryCode: 'SCHOOL2026', reusableEntryCode: true, registrationMode: 'open', defaultTrust: 'trusted' })
    const result = await register({ username: 'newcomer', userProfileId: 'p-new', entryCode: 'SCHOOL2026' })
    expect(result.status).toBe(200)
    expect(result.body.trustState).toBe('unconfirmed')
  })

  it('ignores a configured defaultTrust of trusted, because it can only quarantine', async () => {
    config({ entryCode: 'SCHOOL2026', reusableEntryCode: true, defaultTrust: 'trusted' })
    await register({ username: 'newcomer', userProfileId: 'p-new', entryCode: 'SCHOOL2026' })
    expect(stores.devices.get('user-trust:p-new').syncTrustState).toBe('unconfirmed')
  })

  it('lands a code-less open registration unconfirmed, as before', async () => {
    const result = await register({ username: 'newcomer', userProfileId: 'p-new' })
    expect(result.status).toBe(200)
    expect(result.body.trustState).toBe('unconfirmed')
  })

  it('tells the precheck screen that a correct code means pending, not accepted-and-trusted', async () => {
    config({ entryCode: 'SCHOOL2026', reusableEntryCode: true, defaultTrust: 'trusted' })
    const result = await call(precheckCode, { entryCode: 'SCHOOL2026' })
    expect(result.body.result).toBe('accepted')
    expect(result.body.trust).toBe('pending')
  })
})

describe('a personal code is the only thing that grants trust', () => {
  it('lands a valid personal QR claim TRUSTED', async () => {
    config({ registrationMode: 'closed' })
    stores.devices.set('user-trust:p1', {
      _id: 'user-trust:p1', type: 'user-trust', userProfileId: 'p1',
      registrationToken: 'QR12345', registrationTokenActive: true
    })
    stores.group.set('p1', { _id: 'p1', form: { id: 'user-profile' } })
    const result = await register({ username: 'teacher', userProfileId: 'p1', claimToken: 'QR12345' })
    expect(result.status).toBe(200)
    expect(result.body.trustState).toBe('trusted')
  })

  it('grants trust on a personal code even when the group requires an entry code', async () => {
    // The personal code is the stronger claim, so it bypasses the group lock — unchanged behaviour.
    config({ entryCode: 'SCHOOL2026', reusableEntryCode: true, registrationMode: 'closed' })
    stores.devices.set('user-trust:p1', {
      _id: 'user-trust:p1', type: 'user-trust', userProfileId: 'p1',
      registrationToken: 'QR12345', registrationTokenActive: true
    })
    stores.group.set('p1', { _id: 'p1', form: { id: 'user-profile' } })
    const result = await register({ username: 'teacher', userProfileId: 'p1', claimToken: 'QR12345' })
    expect(result.status).toBe(200)
    expect(result.body.trustState).toBe('trusted')
  })
})

describe('closed registration is closed, and says so', () => {
  it('refuses a code-less registration when the mode is closed, even with no code configured', async () => {
    // Closed with nothing to present means there is no self-registration door at all. Accepting these
    // as "pending" would quietly keep the door open and leave an admin a queue to reject.
    config({ registrationMode: 'closed' })
    const result = await register({ username: 'newcomer', userProfileId: 'p-new' })
    expect(result.status).toBe(403)
    expect(result.body.error).toBe('registration_code_required')
  })

  it('refuses a wrong code when the mode is closed', async () => {
    config({ registrationMode: 'closed', entryCode: 'SCHOOL2026', reusableEntryCode: true })
    const result = await register({ username: 'newcomer', userProfileId: 'p-new', entryCode: 'NOPE' })
    expect(result.status).toBe(403)
  })

  it('reports codeRequired so the wizard hides the way past it', async () => {
    config({ registrationMode: 'closed' })
    const result = await call(registrationConfig, {})
    expect(result.body.codeRequired).toBe(true)
  })

  it('never requires a code in an Open group, even with an entry code configured', async () => {
    config({ registrationMode: 'open', entryCode: 'SCHOOL2026', reusableEntryCode: true })
    const result = await call(registrationConfig, {})
    expect(result.body.codeRequired).toBe(false)
  })

  it('admits a code-less registration in an Open group that has an entry code, landing unconfirmed', async () => {
    config({ registrationMode: 'open', entryCode: 'SCHOOL2026', reusableEntryCode: true })
    const result = await register({ username: 'newcomer', userProfileId: 'p-new' })
    expect(result.status).toBe(200)
    expect(result.body.trustState).toBe('unconfirmed')
  })

  it('reports invalid from the precheck for a wrong code typed in an Open group', async () => {
    config({ registrationMode: 'open', entryCode: 'SCHOOL2026', reusableEntryCode: true })
    const result = await call(precheckCode, { entryCode: 'NOPE' })
    expect(result.body.result).toBe('invalid')
  })

  it('reports pending from the precheck when nothing is typed in an Open group', async () => {
    config({ registrationMode: 'open', entryCode: 'SCHOOL2026', reusableEntryCode: true })
    const result = await call(precheckCode, {})
    expect(result.body.result).toBe('pending')
  })

  it('still requires a code in a Closed group', async () => {
    config({ registrationMode: 'closed', entryCode: 'SCHOOL2026', reusableEntryCode: true })
    const result = await call(registrationConfig, {})
    expect(result.body.codeRequired).toBe(true)
  })

  it('reports defaultTrust as pending, because that is what self-registration now gets', async () => {
    config({ registrationMode: 'open', entryCode: 'SCHOOL2026', reusableEntryCode: true, defaultTrust: 'trusted' })
    const result = await call(registrationConfig, {})
    expect(result.body.defaultTrust).toBe('pending')
  })

  it('reports the password policy and recipe the server will enforce for this group', async () => {
    const oldPolicy = process.env.T_PASSWORD_POLICY
    const oldRecipe = process.env.T_PASSWORD_RECIPE
    process.env.T_PASSWORD_POLICY = '.{12,}'
    process.env.T_PASSWORD_RECIPE = 'twelve or more'
    try {
      const result = await call(registrationConfig, {})
      expect(result.body.passwordPolicy).toBe('.{12,}')
      expect(result.body.passwordRecipe).toBe('twelve or more')
    } finally {
      if (oldPolicy === undefined) delete process.env.T_PASSWORD_POLICY; else process.env.T_PASSWORD_POLICY = oldPolicy
      if (oldRecipe === undefined) delete process.env.T_PASSWORD_RECIPE; else process.env.T_PASSWORD_RECIPE = oldRecipe
    }
  })

  it('keeps an unconfigured group open and code-less, so a fresh install still registers', async () => {
    const result = await call(registrationConfig, {})
    expect(result.body.codeRequired).toBe(false)
    expect(result.body.defaultTrust).toBe('pending')
  })

  it('admits the valid group code on a closed group, landing unconfirmed', async () => {
    config({ registrationMode: 'closed', entryCode: 'SCHOOL2026', reusableEntryCode: true })
    const result = await register({ username: 'newcomer', userProfileId: 'p-new', entryCode: 'school2026' })
    expect(result.status).toBe(200)
    expect(result.body.trustState).toBe('unconfirmed')
  })

  it('reports invalid from the precheck for a wrong code on a closed group', async () => {
    config({ registrationMode: 'closed', entryCode: 'SCHOOL2026', reusableEntryCode: true })
    const result = await call(precheckCode, { entryCode: 'NOPE' })
    expect(result.body.result).toBe('invalid')
  })

  it('keeps an open group code-less when its configured code is not reusable', async () => {
    config({ registrationMode: 'open', entryCode: 'SCHOOL2026', reusableEntryCode: false })
    const result = await call(registrationConfig, {})
    expect(result.body.codeRequired).toBe(false)
    expect((await register({ username: 'newcomer', userProfileId: 'p-new' })).status).toBe(200)
  })

  it('reports code_required from the precheck when the mode is closed and nothing is presented', async () => {
    config({ registrationMode: 'closed' })
    const result = await call(precheckCode, {})
    expect(result.body.result).toBe('code_required')
  })
})

describe('a failed settings read is not an open group', () => {
  // A read error used to come back as "no settings", and no settings means open: the wizard was told
  // to offer "I don't have a code" and the issuer admitted a code-less registration as pending, on a
  // group configured closed. Only a missing group doc is "no settings".
  beforeEach(() => {
    config({ registrationMode: 'closed' })
    failures.groupsRead = true
  })

  it('does not report the group open or code-less', async () => {
    const result = await call(registrationConfig, {})
    expect(result.status).toBe(503)
    expect(result.body.ok).toBe(false)
    expect(result.body.codeRequired).toBeUndefined()
  })

  it('does not admit a code-less registration', async () => {
    const result = await register({ username: 'newcomer', userProfileId: 'p-new' })
    expect(result.status).toBe(500)
    expect(stores.devices.has('user-trust:p-new')).toBe(false)
  })

  it('does not tell the precheck screen the registration will land pending', async () => {
    const result = await call(precheckCode, {})
    expect(result.status).toBe(500)
  })

  it('reads the closed group as closed again once the read succeeds', async () => {
    failures.groupsRead = false
    const result = await call(registrationConfig, {})
    expect(result.status).toBe(200)
    expect(result.body.codeRequired).toBe(true)
  })
})
