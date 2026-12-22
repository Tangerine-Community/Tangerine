/**
 * What resolving a registration token costs in reads of the device store: ONE keyed lookup on both doors
 * (a typed code is tried as a minted token first), never a full scan of `{groupId}-devices`, and the admit case still admits
 * when the view has never been pushed.
 */

const stores = { devices: new Map(), group: new Map(), groups: new Map() }
const queries = []
const allDocsCalls = []
const state = { viewMissing: false }

jest.mock('pouchdb', () => function FakePouch (url) {
  const name = String(url).split('/').pop()
  const isDevices = name.endsWith('-devices')
  const store = isDevices ? stores.devices : (name === 'groups' ? stores.groups : stores.group)
  return {
    async get (id) {
      if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return store.get(id)
    },
    async put (doc) { store.set(doc._id, doc); return { ok: true } },
    async allDocs () {
      allDocsCalls.push(isDevices ? 'devices' : 'group')
      return { rows: Array.from(store.values()).map(doc => ({ id: doc._id, doc })) }
    },
    async query (view, options = {}) {
      queries.push({ view, options, db: isDevices ? 'devices' : 'group' })
      // The new doc-carrying devices view: keyed by the token, value is the trust doc.
      if (view === 'userTrustByToken') {
        if (state.viewMissing) { const e = new Error('missing'); e.status = 404; throw e }
        const rows = Array.from(store.values())
          .filter(d => d.type === 'user-trust' && String(d.registrationToken || '').trim())
          .filter(d => options.key === undefined || String(d.registrationToken).trim() === options.key)
          .map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d }))
        return { rows }
      }
      // Door C's keyed lookup. A fake answering `{rows: []}` here would model a view that EXISTS
      // AND IS EMPTY -- the code only falls back on a 404, so the claim would resolve `invalid`.
      // FIRST input with a name wins, blank/null/object values emit nothing: mirrors group-views.js.
      if (view === 'profileByFieldValue') {
        const pbfvRows = []
        for (const pbfvDoc of Array.from(store.values()).filter(d => d.form && d.form.id === 'user-profile')) {
          const pbfvSeen = []
          for (const pbfvItem of (pbfvDoc.items || [])) {
            for (const pbfvInput of (pbfvItem.inputs || [])) {
              if (!pbfvInput || !pbfvInput.name || pbfvSeen.indexOf(pbfvInput.name) !== -1) { continue }
              pbfvSeen.push(pbfvInput.name)
              if (pbfvInput.value === null || pbfvInput.value === undefined || typeof pbfvInput.value === 'object') { continue }
              const pbfvValue = String(pbfvInput.value).trim()
              if (!pbfvValue) { continue }
              if (options.key === undefined || (options.key[0] === pbfvInput.name && options.key[1] === pbfvValue)) {
                pbfvRows.push({ id: pbfvDoc._id, key: [pbfvInput.name, pbfvValue], value: pbfvDoc })
              }
            }
          }
        }
        return { rows: pbfvRows }
      }
      // The legacy door: a token still sitting on the profile as a plain field. Keyed, because a typed
      // claim-by-field code is tried as a token BEFORE it is tried as a field value.
      if (view === 'profileByRegistrationToken') {
        return {
          rows: Array.from(store.values())
            .filter(d => d.form && d.form.id === 'user-profile' && String(d.registrationToken || '').trim())
            .filter(d => options.key === undefined || String(d.registrationToken).trim() === options.key)
            .map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d }))
        }
      }
      if (view === 'userProfiles') {
        const profiles = Array.from(store.values()).filter(doc => doc.form && doc.form.id === 'user-profile')
        return { rows: profiles.map(doc => ({ id: doc._id, key: doc._id, value: doc })) }
      }
      return { rows: [] }
    }
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('../device-credential', () => ({
  issueDeviceCredential: async () => ({}), refreshDeviceAccessToken: async () => ({}), verifyDeviceRefreshToken: async () => ({})
}))
jest.mock('./group-accounts.js', () => ({
  provisionConsentedAccount: async () => ({ ok: true }),
  recordAccountOptOut: async () => true,
  readAccountConsentState: async () => ({}),
  verifyAccountPassword: async () => ({ ok: false }),
  changeAccountPassword: async () => ({ ok: false }),
  normalizeUsername: (u) => String(u || '').toLowerCase()
}))

const GROUP = 'group-test'
const { resolveTokenOwner } = require('./device-credential-issue.js')

function profile (id, teacherNo) {
  return { _id: id, form: { id: 'user-profile' }, items: [{ inputs: [{ name: 'teacher_no', value: teacherNo }] }] }
}

function mintFor (userProfileId, token, extra = {}) {
  stores.devices.set(`user-trust:${userProfileId}`, {
    _id: `user-trust:${userProfileId}`,
    type: 'user-trust',
    userProfileId,
    registrationToken: token,
    registrationTokenActive: true,
    registrationTokenRevoked: false,
    ...extra
  })
}

/** Every read of the device store, however it was spelled. */
function deviceScans () { return allDocsCalls.filter(c => c === 'devices') }
function tokenLookups () { return queries.filter(q => q.view === 'userTrustByToken') }

beforeEach(() => {
  stores.devices.clear()
  stores.group.clear()
  stores.groups.clear()
  queries.length = 0
  allDocsCalls.length = 0
  state.viewMissing = false
  stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationClaimField: 'teacher_no' } } })
})

describe('resolving a minted token', () => {
  it('ADMITS its owner', async () => {
    // The admit case on its own. A resolver that returned null for everything would satisfy every
    // "is refused" assertion ever written and none of this one.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    const owner = await resolveTokenOwner(GROUP, 'abcdef0123456789')

    expect(owner).toBeTruthy()
    expect(owner.userProfileId).toBe('p1')
    expect(owner.active).toBe(true)
    expect(owner.revoked).toBe(false)
  })

  it('reads the device store with a KEYED lookup, never a full scan', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')
    mintFor('p2', 'ffffffffffffffff')

    await resolveTokenOwner(GROUP, 'abcdef0123456789')

    expect(deviceScans()).toHaveLength(0)
    expect(tokenLookups()).toHaveLength(1)
    expect(tokenLookups()[0].options.key).toBe('abcdef0123456789')
  })

  it('carries the token STATE through the view, not just the owner', async () => {
    // The row VALUE has to be the whole trust doc. A keys-only view would force a second read per row.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'spent-token', { registrationTokenActive: false, registrationTokenReusable: true })

    const owner = await resolveTokenOwner(GROUP, 'spent-token')

    expect(owner.active).toBe(false)
    expect(owner.reusable).toBe(true)
  })

  it('reports a revoked token as revoked', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'dead-token', { registrationTokenRevoked: true })

    expect((await resolveTokenOwner(GROUP, 'dead-token')).revoked).toBe(true)
  })
})

describe('a code that is not a minted token', () => {
  it('still costs no full scan of the device store', async () => {
    // This is the common case at a site whose claim codes are staff numbers: the typed code is tried
    // as a token first and matches nothing. That miss used to cost a whole-store read.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    const owner = await resolveTokenOwner(GROUP, '990001')

    expect(owner).toBeNull()
    expect(deviceScans()).toHaveLength(0)
  })
})

describe('when the view has never been pushed', () => {
  it('STILL admits the token owner, off the fallback scan', async () => {
    // Load-bearing. Nothing pushes views on deploy, so a group that has never had
    // scripts/push-all-groups-views.js run must not answer `invalid` to every QR claim -- that is an
    // admit case failing while every refusal test still passes.
    state.viewMissing = true
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    const owner = await resolveTokenOwner(GROUP, 'abcdef0123456789')

    expect(owner).toBeTruthy()
    expect(owner.userProfileId).toBe('p1')
    expect(deviceScans()).toHaveLength(1)
  })
})

// The server-only store is the sole authority: a code living only on a client-writable profile resolves
// to nothing (legacy tokens are moved into the store by `backfillLegacyTokens`).
describe('the legacy profile-token path (finding 124)', () => {
  it('does NOT resolve a token that only the profile carries', async () => {
    stores.group.set('p1', { ...profile('p1', '990001'), registrationToken: 'legacy-token' })

    expect(await resolveTokenOwner(GROUP, 'legacy-token')).toBeNull()
  })

  it('never reads the group-DB profile view when resolving a token', async () => {
    stores.group.set('p1', { ...profile('p1', '990001'), registrationToken: 'planted' })

    await resolveTokenOwner(GROUP, 'planted')

    expect(queries.filter(q => q.view === 'profileByRegistrationToken')).toHaveLength(0)
  })

  it('resolves a legacy token once the backfill has moved it into the store', async () => {
    stores.group.set('p1', { ...profile('p1', '990001'), registrationToken: 'legacy-token' })
    mintFor('p1', 'legacy-token')

    const owner = await resolveTokenOwner(GROUP, 'legacy-token')

    expect(owner).toBeTruthy()
    expect(owner.userProfileId).toBe('p1')
  })
})

describe('backfillLegacyTokens (finding 124 migration)', () => {
  const { backfillLegacyTokens } = require('./device-credential-issue.js')

  it('moves a profile-only token into the store and strips the profile, then it resolves', async () => {
    stores.group.set('p1', { ...profile('p1', '990001'), registrationToken: 'legacy-token' })
    stores.group.set('p2', profile('p2', '990002')) // no token -- skipped

    const result = await backfillLegacyTokens(GROUP)

    expect(result).toEqual({ migrated: 1, failed: 0 })
    expect(stores.group.get('p1').registrationToken).toBeUndefined()
    const owner = await resolveTokenOwner(GROUP, 'legacy-token')
    expect(owner.userProfileId).toBe('p1')
  })

  it('is idempotent -- a second run finds nothing to migrate', async () => {
    stores.group.set('p1', { ...profile('p1', '990001'), registrationToken: 'legacy-token' })
    await backfillLegacyTokens(GROUP)
    expect(await backfillLegacyTokens(GROUP)).toEqual({ migrated: 0, failed: 0 })
  })
})
