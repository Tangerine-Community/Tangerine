/**
 * What a single `resolveClaim` costs in profile reads: zero reads of the profile set, since both doors
 * resolve by key (`profileByFieldValue`, `profileByRegistrationToken`), never `include_docs` (slow per row).
 * The full read survives only as the 404 fallback for a group whose views were never pushed.
 */

const stores = { devices: new Map(), group: new Map(), groups: new Map() }
const queries = []
const state = { viewMissing: false, keyedViewMissing: false }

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
      queries.push({ view, options })
      const profiles = Array.from(store.values()).filter(doc => doc.form && doc.form.id === 'user-profile')
      // Keyed token lookup on the devices store. A fake that answered `{rows:[]}` here would model a
      // view that exists and holds nothing, which is not the same as one that has never been pushed.
      if (view === 'userTrustByToken') { return { rows: Array.from(store.values()).filter(d => d.type === 'user-trust' && String(d.registrationToken || '').trim() && (options.key === undefined || String(d.registrationToken).trim() === options.key)).map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d })) } }
      // Door C's keyed lookup, and the legacy-token door. Both must 404 rather than answer empty
      // when "not pushed" is what is being modelled -- the code falls back only on a 404.
      if (view === 'profileByFieldValue') {
        if (state.keyedViewMissing) { const e = new Error('missing'); e.status = 404; throw e }
        const rows = []
        for (const doc of profiles) {
          const seen = []
          for (const item of (doc.items || [])) {
            for (const input of (item.inputs || [])) {
              if (!input || !input.name || seen.indexOf(input.name) !== -1) { continue }
              seen.push(input.name)
              if (input.value === null || input.value === undefined || typeof input.value === 'object') { continue }
              const value = String(input.value).trim()
              if (!value) { continue }
              if (options.key === undefined || (options.key[0] === input.name && options.key[1] === value)) {
                rows.push({ id: doc._id, key: [input.name, value], value: doc })
              }
            }
          }
        }
        return { rows }
      }
      if (view === 'profileByRegistrationToken') {
        if (state.keyedViewMissing) { const e = new Error('missing'); e.status = 404; throw e }
        return {
          rows: profiles
            .filter(d => String(d.registrationToken || '').trim())
            .filter(d => options.key === undefined || String(d.registrationToken).trim() === options.key)
            .map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d }))
        }
      }
      // The doc-carrying view: key is the doc id, value is the whole doc, no include_docs needed.
      if (view === 'userProfiles') {
        // A group whose design doc has not been pushed yet answers exactly like this.
        if (state.viewMissing) { const e = new Error('missing'); e.status = 404; throw e }
        return { rows: profiles.map(doc => ({ id: doc._id, key: doc._id, value: doc })) }
      }
      // The old keys-only view still answers, so a regression shows up as an EXTRA query rather than
      // as a crash -- the count assertions below are what bite.
      if (view === 'responsesByFormId') {
        return {
          rows: Array.from(store.values())
            .filter(doc => doc.form && doc.form.id === options.key)
            .map(doc => ({ id: doc._id, key: doc.form.id, value: true, ...(options.include_docs ? { doc } : {}) }))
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

function profile (id, teacherNo) {
  return {
    _id: id,
    form: { id: 'user-profile' },
    items: [{ inputs: [{ name: 'teacher_no', value: teacherNo }] }]
  }
}

function mintFor (userProfileId, token) {
  stores.devices.set(`user-trust:${userProfileId}`, {
    _id: `user-trust:${userProfileId}`,
    type: 'user-trust',
    userProfileId,
    registrationToken: token,
    registrationTokenActive: true,
    registrationTokenRevoked: false
  })
}

/** Reads of the profile set, however they were spelled. */
function profileReads () {
  return queries.filter(q => q.view === 'userProfiles' ||
    (q.view === 'responsesByFormId' && q.options.key === 'user-profile'))
}

beforeEach(() => {
  stores.devices.clear()
  stores.group.clear()
  stores.groups.clear()
  queries.length = 0
  state.viewMissing = false
  state.keyedViewMissing = false
  stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationClaimField: 'teacher_no' } } })
})

describe('a claim-by-field code', () => {
  it('ADMITS the teacher it belongs to', async () => {
    // Admit case first, asserted on its own (a resolver that always threw would pass every refusal test).
    // Door C admits only a profile with an admin-minted code, which is not the typed staff number.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01')

    const claim = await resolveClaim(GROUP, undefined, '990001')

    expect(claim.result).toBe('ok')
    expect(claim.door).toBe('field')
    expect(claim.profile._id).toBe('p1')
  })

  it('does not read the profile set AT ALL', async () => {
    // Was twice, then once, now none. resolveTokenOwner's legacy-token fallback used to scan every
    // profile for a token a field code can never carry -- and it ran on EVERY typed code, because a
    // field code is tried as a token first -- and then Door C scanned them all again.
    stores.group.set('p1', profile('p1', '990001'))
    stores.group.set('p2', profile('p2', '990002'))
    mintFor('p1', 'MINTED01')

    await resolveClaim(GROUP, undefined, '990001')

    expect(profileReads()).toHaveLength(0)
  })

  it('never asks CouchDB for include_docs', async () => {
    // The whole 30s. Wherever a document is read, it has to come off the view btree as the row VALUE.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01')

    await resolveClaim(GROUP, undefined, '990001')

    expect(queries.every(q => !q.options.include_docs)).toBe(true)
  })
})

describe('a minted token', () => {
  it('still ADMITS its owner', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    const claim = await resolveClaim(GROUP, undefined, 'abcdef0123456789')

    expect(claim.result).toBe('ok')
    expect(claim.profile._id).toBe('p1')
  })

  it('costs NO profile read at all when the store answers', async () => {
    // The store is a single small database. A token that resolves there must never touch the group DB's
    // profile set -- the legacy scan exists only for tokens minted before the store did.
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    await resolveClaim(GROUP, undefined, 'abcdef0123456789')

    expect(profileReads()).toHaveLength(0)
  })
})

describe('an ambiguous code', () => {
  it('is still refused, on one read', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    stores.group.set('p2', profile('p2', '990001'))
    mintFor('p1', 'MINTED01')
    mintFor('p2', 'MINTED02')

    const claim = await resolveClaim(GROUP, undefined, '990001')

    expect(claim.result).toBe('ambiguous')
    expect(claim.profile).toBeUndefined()
    expect(profileReads()).toHaveLength(0)
  })
})

describe('a group whose userProfiles view has not been pushed yet', () => {
  it('STILL ADMITS, falling back to the slow read rather than refusing everyone', async () => {
    // Nothing pushes views on deploy; without the fallback a 404 turns every claim-by-field into `invalid`.
    // Both keyed views are gone too: a group missing one design doc is missing all of them.
    state.viewMissing = true
    state.keyedViewMissing = true
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01')

    const claim = await resolveClaim(GROUP, undefined, '990001')

    expect(claim.result).toBe('ok')
    expect(claim.profile._id).toBe('p1')
    expect(profileReads().map(q => q.view)).toContain('responsesByFormId')
  })
})
