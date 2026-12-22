/**
 * Door C (claim-by-field) admits only a profile an administrator has minted a code for.
 * A matching profile with no minted code is refused as `invalid`, the same answer as a code matching nothing (no oracle).
 * Unminted duplicates are not candidates, so the minted profile resolves unambiguously.
 */

const stores = { devices: new Map(), group: new Map(), groups: new Map() }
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
    async allDocs () { return { rows: Array.from(store.values()).map(doc => ({ id: doc._id, doc })) } },
    async query (view, options = {}) {
      if (view === 'userTrustByToken') {
        if (state.viewMissing) { const e = new Error('missing'); e.status = 404; throw e }
        return {
          rows: Array.from(store.values())
            .filter(d => d.type === 'user-trust' && String(d.registrationToken || '').trim())
            .filter(d => options.key === undefined || String(d.registrationToken).trim() === options.key)
            .map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d }))
        }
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
        return {
          rows: Array.from(store.values())
            .filter(doc => doc.form && doc.form.id === 'user-profile')
            .map(doc => ({ id: doc._id, key: doc._id, value: doc }))
        }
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
const { resolveClaim } = require('./device-credential-issue.js')

/** A user-profile response carrying `phone`, the configured claim field. */
function profile (id, phone) {
  return { _id: id, form: { id: 'user-profile' }, items: [{ inputs: [{ name: 'phone', value: phone }] }] }
}

/** An administrator mints a personal code for this profile. */
function mint (userProfileId, token, extra = {}) {
  stores.devices.set(`user-trust:${userProfileId}`, {
    _id: `user-trust:${userProfileId}`,
    type: 'user-trust',
    userProfileId,
    registrationToken: token,
    registrationTokenActive: true,
    ...extra
  })
}

/** A trust document with NO code on it -- the state every imported user starts in. */
function trustWithoutCode (userProfileId) {
  stores.devices.set(`user-trust:${userProfileId}`, {
    _id: `user-trust:${userProfileId}`, type: 'user-trust', userProfileId, syncTrustState: 'unconfirmed'
  })
}

beforeEach(() => {
  stores.devices.clear()
  stores.group.clear()
  stores.groups.clear()
  state.viewMissing = false
  stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationClaimField: 'phone' } } })
})

describe('a claim-by-field code on a MINTED profile', () => {
  it('ADMITS her', async () => {
    // The admit case, on its own. A gate that refused everything would satisfy every refusal
    // assertion below and none of this one.
    stores.group.set('p1', profile('p1', '0700000003'))
    mint('p1', 'BH7W4HBW')

    const claim = await resolveClaim(GROUP, undefined, '0700000003')

    expect(claim.result).toBe('ok')
    expect(claim.door).toBe('field')
    expect(claim.profile._id).toBe('p1')
  })

  it('is CLOSED once the minted code has been spent — one latch, both doors', async () => {
    // A spent token closes the field door too (the claim field is not a secret); an admin re-opens by
    // re-minting or claim-reuse. See readClaimConsumed in device-credential-issue.js.
    stores.group.set('p1', profile('p1', '0700000003'))
    mint('p1', 'BH7W4HBW', { registrationTokenActive: false })

    expect((await resolveClaim(GROUP, undefined, '0700000003')).result).toBe('consumed')
  })

  it('does NOT treat a profile-only token as a minted code (finding 124)', async () => {
    // Finding 124: "has this profile been minted?" is read ONLY from the server-only store. A token on
    // the client-writable profile is one a self-registered user can plant, so it no longer opens the
    // field door. Genuine legacy codes are moved into the store by the upgrade backfill.
    stores.group.set('p1', { ...profile('p1', '0700000003'), registrationToken: 'LEGACY99' })

    expect((await resolveClaim(GROUP, undefined, '0700000003')).result).toBe('invalid')
  })

  it('admits once a legacy token has been migrated into the store', async () => {
    stores.group.set('p1', { ...profile('p1', '0700000003'), registrationToken: 'LEGACY99' })
    mint('p1', 'LEGACY99')

    expect((await resolveClaim(GROUP, undefined, '0700000003')).result).toBe('ok')
  })
})

describe('a claim-by-field code on a profile nobody minted', () => {
  it('is REFUSED', async () => {
    // The defect. Before this, configuring `registrationClaimField` made every profile carrying a
    // value claimable, and a claim lands `trusted`.
    stores.group.set('p1', profile('p1', '0700000003'))
    trustWithoutCode('p1')

    expect((await resolveClaim(GROUP, undefined, '0700000003')).result).toBe('invalid')
  })

  it('is refused when the profile has no trust document at all', async () => {
    stores.group.set('p1', profile('p1', '0700000003'))

    expect((await resolveClaim(GROUP, undefined, '0700000003')).result).toBe('invalid')
  })

  it('answers EXACTLY as it does for a value matching nobody, and discloses no profile', async () => {
    // No oracle. A different answer here would confirm a correct phone number to a caller holding
    // only the site-wide upload token.
    stores.group.set('p1', profile('p1', '0700000003'))
    trustWithoutCode('p1')

    const unminted = await resolveClaim(GROUP, undefined, '0700000003')
    const nobody = await resolveClaim(GROUP, undefined, '0799999999')

    expect(unminted).toEqual(nobody)
    expect(unminted.profile).toBeUndefined()
  })
})

describe('a duplicate profile created with the wrong phone', () => {
  it('no longer makes the real teacher ambiguous, because it was never minted', async () => {
    // The 37-teacher incident. Two profiles carried one phone, so both were refused `ambiguous`.
    // An unminted duplicate is not a candidate, so the minted profile resolves.
    stores.group.set('real', profile('real', '0700000003'))
    stores.group.set('typo', profile('typo', '0700000003'))
    mint('real', 'BH7W4HBW')

    const claim = await resolveClaim(GROUP, undefined, '0700000003')

    expect(claim.result).toBe('ok')
    expect(claim.profile._id).toBe('real')
  })

  it('is STILL ambiguous when an admin has minted codes for both', async () => {
    // Minting narrows the candidates; it does not licence guessing between two real ones. The server
    // cannot know which of them is standing there.
    stores.group.set('a', profile('a', '0700000003'))
    stores.group.set('b', profile('b', '0700000003'))
    mint('a', 'AAAAAAAA')
    mint('b', 'BBBBBBBB')

    expect((await resolveClaim(GROUP, undefined, '0700000003')).result).toBe('ambiguous')
  })
})

describe('Door B is untouched', () => {
  it('still resolves a personal QR token', async () => {
    stores.group.set('p1', profile('p1', '0700000003'))
    mint('p1', 'BH7W4HBW')

    const claim = await resolveClaim(GROUP, 'BH7W4HBW', undefined)

    expect(claim.result).toBe('ok')
    expect(claim.door).toBe('qr')
    expect(claim.profile._id).toBe('p1')
  })
})
