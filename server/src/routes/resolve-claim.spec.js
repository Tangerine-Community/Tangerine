/**
 * `resolveClaim`: what a typed registration code resolves to.
 * 1. A typed code is tried as a minted (single-use, revocable) token first, so a guessable claim can be replaced invisibly.
 * 2. An ambiguous claim-by-field code is refused, never resolved to whichever profile is first.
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
      // The doc-carrying view (key = doc id, value = whole doc) for Door C's keyed lookup; mirrors group-views.js
      // (first named input wins). A fake answering `{rows: []}` would model an existing empty view, not a 404.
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

function setClaimField (field) {
  stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationClaimField: field } } })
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

beforeEach(() => {
  stores.devices.clear()
  stores.group.clear()
  stores.groups.clear()
  setClaimField('teacher_no')
})

describe('a typed code that is a minted token', () => {
  it('resolves to its owner', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    const claim = await resolveClaim(GROUP, undefined, 'abcdef0123456789')

    expect(claim.result).toBe('ok')
    expect(claim.profile._id).toBe('p1')
  })

  it('is refused once revoked, which a profile field could never be', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789', { registrationTokenRevoked: true })

    expect((await resolveClaim(GROUP, undefined, 'abcdef0123456789')).result).toBe('revoked')
  })

  it('reports a spent single-use code as consumed rather than valid', async () => {
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789', { registrationTokenActive: false })

    const claim = await resolveClaim(GROUP, undefined, 'abcdef0123456789')

    expect(claim.result).toBe('consumed')
  })

  it('wins over a profile field that happens to hold the same value', async () => {
    // Contrived, but it fixes the precedence: the minted secret is the stronger claim, so it decides.
    stores.group.set('p1', profile('p1', 'abcdef0123456789'))
    stores.group.set('p2', profile('p2', 'x'))
    mintFor('p2', 'abcdef0123456789')

    expect((await resolveClaim(GROUP, undefined, 'abcdef0123456789')).profile._id).toBe('p2')
  })
})

describe('the claim-by-field path', () => {
  it('resolves a unique field value on a profile an admin has MINTED a code for', async () => {
    // A claim by profile field with no code minted must not admit: minting is what opens the door
    // (see claim-field-requires-minted-code.spec.js).
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'MINTED01')

    const claim = await resolveClaim(GROUP, undefined, '990001')

    expect(claim.result).toBe('ok')
    expect(claim.door).toBe('field')
  })

  it('REFUSES a value shared by two MINTED profiles instead of picking the first', async () => {
    // THE SILENT BREACH. Before this, one of these two claimed the other's profile and synced her
    // records, with nothing logged and nothing to notice it by. Minting narrows the candidates but
    // never licences a guess between two real ones.
    stores.group.set('p1', profile('p1', '990001'))
    stores.group.set('p2', profile('p2', '990001'))
    mintFor('p1', 'MINTED01')
    mintFor('p2', 'MINTED02')

    const claim = await resolveClaim(GROUP, undefined, '990001')

    expect(claim.result).toBe('ambiguous')
    expect(claim.profile).toBeUndefined()
  })

  it('discloses no profile when the code matches nothing', async () => {
    stores.group.set('p1', profile('p1', '990001'))

    const claim = await resolveClaim(GROUP, undefined, '990002')

    expect(claim.result).toBe('invalid')
    expect(claim.profile).toBeUndefined()
  })

  it('refuses everything when no claim field is configured and the code is not a token', async () => {
    setClaimField('')
    stores.group.set('p1', profile('p1', '990001'))

    expect((await resolveClaim(GROUP, undefined, '990001')).result).toBe('invalid')
  })

  it('still admits a minted code when no claim field is configured', async () => {
    // LOAD-BEARING: this is the posture after the guessable door is switched off. If turning the claim
    // field off also killed minted codes, closing the hole would lock every new teacher out.
    setClaimField('')
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    expect((await resolveClaim(GROUP, undefined, 'abcdef0123456789')).result).toBe('ok')
  })
})

describe('nothing presented', () => {
  it('is invalid', async () => {
    expect((await resolveClaim(GROUP, '', '')).result).toBe('invalid')
  })
})

describe('an Open group', () => {
  function setOpen () {
    stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationMode: 'open', registrationClaimField: 'teacher_no' } } })
  }

  it('resolves a valid personal QR token', async () => {
    setOpen()
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    const claim = await resolveClaim(GROUP, 'abcdef0123456789', undefined)
    expect(claim.result).toBe('ok')
    expect(claim.profile._id).toBe('p1')
  })

  it('resolves a minted token typed as a code', async () => {
    setOpen()
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    expect((await resolveClaim(GROUP, undefined, 'abcdef0123456789')).result).toBe('ok')
  })

  it('resolves a matching claim-by-field value', async () => {
    setOpen()
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    expect((await resolveClaim(GROUP, undefined, '990001')).result).toBe('ok')
  })

  it('still refuses an unknown code', async () => {
    setOpen()
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    expect((await resolveClaim(GROUP, undefined, 'nope-nope')).result).toBe('invalid')
  })

  it('resolves a personal QR token when the group has no sync settings at all', async () => {
    stores.groups.clear()
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    expect((await resolveClaim(GROUP, 'abcdef0123456789', undefined)).result).toBe('ok')
  })

  it('still resolves the same token once the group is Closed', async () => {
    stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationMode: 'closed', registrationClaimField: 'teacher_no' } } })
    stores.group.set('p1', profile('p1', '990001'))
    mintFor('p1', 'abcdef0123456789')

    const claim = await resolveClaim(GROUP, 'abcdef0123456789', undefined)
    expect(claim.result).toBe('ok')
    expect(claim.profile._id).toBe('p1')
  })
})
