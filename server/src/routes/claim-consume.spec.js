/**
 * What spends a single-use registration code: the consume must key on what the code resolved to
 * (`door: 'qr'`), not on whether it arrived in the `claimToken` field, or a typed code stays live.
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
      // Doc-carrying view (key = doc id, value = whole doc) for Door C's keyed lookup; `{rows: []}` would model an existing empty view
      // (fallback only on 404). First named input wins and blank/null/object values emit nothing, as in group-views.js.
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
      if (view === 'userProfiles') { return { rows: Array.from(store.values()).filter(doc => doc.form && doc.form.id === 'user-profile').map(doc => ({ id: doc._id, key: doc._id, value: doc })) } }
      // Keyed token lookup on the devices store. A fake that answered `{rows:[]}` here would model a
      // view that exists and holds nothing, which is not the same as one that has never been pushed.
      if (view === 'userTrustByToken') { return { rows: Array.from(store.values()).filter(d => d.type === 'user-trust' && String(d.registrationToken || '').trim() && (options.key === undefined || String(d.registrationToken).trim() === options.key)).map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d })) } }
      if (view !== 'responsesByFormId') { return { rows: [] } }
      return {
        rows: Array.from(store.values())
          .filter(doc => doc.form && doc.form.id === options.key)
          .map(doc => ({ id: doc._id, doc }))
      }
    }
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('../device-credential', () => ({
  issueDeviceCredential: async () => ({ accessToken: 'a', refreshToken: 'r' }),
  refreshDeviceAccessToken: async () => ({}),
  verifyDeviceRefreshToken: async () => ({})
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
const DEVICE = 'device-1'
const { issue } = require('./device-credential-issue.js')

function profile (id, teacherNo) {
  return { _id: id, form: { id: 'user-profile' }, items: [{ inputs: [{ name: 'teacher_no', value: teacherNo }] }] }
}

function setConfig (config) {
  stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: Object.assign({ registrationClaimField: 'teacher_no' }, config) } })
}

function mintFor (userProfileId, token, extra = {}) {
  stores.devices.set(`user-trust:${userProfileId}`, Object.assign({
    _id: `user-trust:${userProfileId}`,
    type: 'user-trust',
    userProfileId,
    registrationToken: token,
    registrationTokenActive: true,
    registrationTokenRevoked: false
  }, extra))
}

function tokenState (userProfileId) {
  const doc = stores.devices.get(`user-trust:${userProfileId}`)
  return doc && doc.registrationTokenActive
}

/** Run `issue` and hand back the status it answered with. */
async function register (body) {
  let status = 200
  const res = {
    status (code) { status = code; return this },
    send () { return this }
  }
  await issue({ params: { groupId: GROUP, deviceId: DEVICE }, body }, res)
  return status
}

beforeEach(() => {
  stores.devices.clear()
  stores.group.clear()
  stores.groups.clear()
  setConfig({})
})

describe('a minted code typed in by hand', () => {
  it('is SPENT by a successful registration, exactly as a scanned one is', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', '990001')

    const status = await register({ username: 'salma', userProfileId: 'p1', claimCode: '990001' })

    expect(status).toBe(200)
    // THE REGRESSION. `true` here means the slip still works for whoever finds it, and the codes
    // screen reports her as never having registered.
    expect(tokenState('p1')).toBe(false)
  })

  it('is spent when scanned too, so neither door is a way around the other', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'RANDOMCODE')

    const status = await register({ username: 'salma', userProfileId: 'p1', claimToken: 'RANDOMCODE' })

    expect(status).toBe(200)
    expect(tokenState('p1')).toBe(false)
  })

  it('stays live when the code was minted reusable, whichever way it arrived', async () => {
    // Reusable exists for one teacher who legitimately onboards several devices. It is a property of
    // the CODE, so it must not depend on how she presented it.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', '990001', { registrationTokenReusable: true })

    await register({ username: 'salma', userProfileId: 'p1', claimCode: '990001' })

    expect(tokenState('p1')).toBe(true)
  })

  it('is refused, and NOT spent, when the code belongs to someone else', async () => {
    // The claim must resolve to the profile being registered. Spending it here would let anyone burn
    // a colleague's code by typing it against their own profile.
    stores.group.set('p1', profile('p1', '990001'))
    stores.group.set('p2', profile('p2', '990002'))
    mintFor('p1', '990001')

    const status = await register({ username: 'bakari', userProfileId: 'p2', claimCode: '990001' })

    expect(status).toBe(403)
    expect(tokenState('p1')).toBe(true)
  })
})

describe('the claim-by-field door', () => {
  it('marks the registration consumed, which closes the QR door as well', async () => {
    // One latch: a profile that has registered is closed to both doors until an admin re-opens it. The token's own
    // `active` flag is token lifecycle state (codes screen, re-mint/revoke), not the gate.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01')

    const status = await register({ username: 'salma', userProfileId: 'p1', claimCode: '990001' })

    expect(status).toBe(200)
    expect(stores.devices.get('user-trust:p1').claimFieldConsumed).toBe(true)
  })

  it('leaves the field re-claimable when the group allows multi-use', async () => {
    setConfig({ registrationClaimMultiUse: true })
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01')

    await register({ username: 'salma', userProfileId: 'p1', claimCode: '990001' })

    expect(stores.devices.get('user-trust:p1').claimFieldConsumed).toBeFalsy()
  })

  it('REFUSES her when no code was ever minted for her profile', async () => {
    // The gate. Configuring `registrationClaimField` names what teachers type; it does not open the
    // door for every profile carrying a value. See claim-field-requires-minted-code.spec.js.
    stores.group.set('p1', profile('p1', '990001'))

    const status = await register({ username: 'salma', userProfileId: 'p1', claimCode: '990001' })

    expect(status).toBe(403)
  })
})

describe('ONE latch: a registration closes both doors', () => {
  // The defect this pins, proven on the rig 2026-09-21: two single-use ledgers that never consulted
  // each other. Whichever door a teacher came through, the OTHER one stayed open, so knowing her
  // staff number bought a second trusted device on a profile that had already registered.

  it('closes the FIELD door after she registered with her QR token', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01')

    expect(await register({ username: 'salma', userProfileId: 'p1', claimToken: 'MINTED01' })).toBe(200)
    // Her staff number is not a secret. Once she has registered, it must not buy a second device.
    expect(await register({ username: 'salma2', userProfileId: 'p1', claimCode: '990001' })).toBe(403)
  })

  it('closes the QR door after she registered by field', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01')

    expect(await register({ username: 'salma', userProfileId: 'p1', claimCode: '990001' })).toBe(200)
    expect(await register({ username: 'salma2', userProfileId: 'p1', claimToken: 'MINTED01' })).toBe(403)
  })

  it('counts a registration that predates the latch, read off the spent token', async () => {
    // Every teacher already registered through Door B carries `registrationTokenActive: false` and no
    // latch. Reading only the latch would re-open the field door for the entire existing fleet on the
    // day this ships -- which is the hole, applied to everyone at once.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01', { registrationTokenActive: false })

    expect(await register({ username: 'salma', userProfileId: 'p1', claimCode: '990001' })).toBe(403)
  })

  it('re-opens BOTH doors when an admin mints a fresh token', async () => {
    // Re-minting is an admin deliberately handing this teacher a new code. It has to work, or the
    // only recovery path for a lost device is dead. See mintUserToken in improved-devices.js.
    const { writeUserToken } = require('./device-credential-issue.js')
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01')
    expect(await register({ username: 'salma', userProfileId: 'p1', claimCode: '990001' })).toBe(200)

    await writeUserToken(GROUP, 'p1', { token: 'MINTED02', active: true, reusable: false, revoked: false })

    expect(await register({ username: 'salma2', userProfileId: 'p1', claimToken: 'MINTED02' })).toBe(200)
  })

  it('MARKS IT CLAIMED whichever door admitted her — the write, not just the refusal', async () => {
    // The refusal tests above would still pass if the latch were never written and something else
    // happened to refuse. Pin the write itself, on the QR door: Door C already has its own assertion
    // further up, and this is the path that used to write only the token flag.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01')

    expect(await register({ username: 'salma', userProfileId: 'p1', claimToken: 'MINTED01' })).toBe(200)

    const trust = stores.devices.get('user-trust:p1')
    expect(trust.claimFieldConsumed).toBe(true)     // the shared latch
    expect(trust.registrationTokenActive).toBe(false) // token lifecycle, still kept for the codes screen
  })

  it('refuses BOTH doors when both flags are already set', async () => {
    // The states are independent, so all four combinations reach the gate. Spent-token-only and
    // latch-only are covered above; this is both at once — a teacher who registered, was re-opened,
    // and registered again.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01', { registrationTokenActive: false, claimFieldConsumed: true })

    expect(await register({ username: 'salma', userProfileId: 'p1', claimCode: '990001' })).toBe(403)
    expect(await register({ username: 'salma', userProfileId: 'p1', claimToken: 'MINTED01' })).toBe(403)
  })

  it('refuses the QR door on a latch alone, with the token still active', async () => {
    // The mirror of the legacy case: she registered by field, so the latch is set but her token was
    // never spent. Door B must ask the latch, not only its own flag.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01', { claimFieldConsumed: true })

    expect(await register({ username: 'salma', userProfileId: 'p1', claimToken: 'MINTED01' })).toBe(403)
  })

  it('leaves a REUSABLE token working after a field registration', async () => {
    // Reusable is an explicit admin opt-out of single use, on the token. The latch must not override
    // it -- that teacher is meant to onboard several devices.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01', { registrationTokenReusable: true })

    expect(await register({ username: 'salma', userProfileId: 'p1', claimCode: '990001' })).toBe(200)
    expect(await register({ username: 'salma2', userProfileId: 'p1', claimToken: 'MINTED01' })).toBe(200)
  })

  it('leaves the FIELD door open after a QR registration when the group allows multi-use', async () => {
    // The group-wide opt-out, the mirror of reusable. Same reasoning.
    setConfig({ registrationClaimMultiUse: true })
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01')

    expect(await register({ username: 'salma', userProfileId: 'p1', claimToken: 'MINTED01' })).toBe(200)
    expect(await register({ username: 'salma2', userProfileId: 'p1', claimCode: '990001' })).toBe(200)
  })
})
