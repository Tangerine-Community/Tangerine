/**
 * Door C resolves a claim-by-field code by key (`profileByFieldValue`, keyed on [inputName, value]), not by reading every profile.
 * The map must match `profileFieldValue` in `device-credential-issue.js`: the first input with a name wins.
 * Object or blank values emit nothing, so they can only refuse where the old path admitted.
 */

const stores = { devices: new Map(), group: new Map(), groups: new Map() }
const queries = []
const state = { keyedViewMissing: false, profileViewMissing: false, legacyTokenViewMissing: false }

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

      if (view === 'userTrustByToken') {
        return {
          rows: Array.from(store.values())
            .filter(d => d.type === 'user-trust' && String(d.registrationToken || '').trim() &&
              (options.key === undefined || String(d.registrationToken).trim() === options.key))
            .map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d }))
        }
      }

      // A view that has never been pushed 404s. A fake answering `{rows: []}` would model a view
      // that EXISTS AND IS EMPTY -- which is how four sibling specs passed while the real thing was
      // refusing every teacher in a group that had not had the script run.
      if (view === 'profileByFieldValue') {
        if (state.keyedViewMissing) { const e = new Error('missing'); e.status = 404; throw e }
        const rows = []
        for (const doc of profiles) {
          for (const emitted of mapProfile(doc)) {
            if (options.key === undefined ||
              (Array.isArray(options.key) && options.key[0] === emitted.key[0] && options.key[1] === emitted.key[1])) {
              rows.push({ id: doc._id, key: emitted.key, value: emitted.value })
            }
          }
        }
        return { rows }
      }

      // The legacy-token door. A claim-by-field code is tried as a token BEFORE it is tried as a
      // field value, so this fires on every staff number anyone types -- it has to be keyed too, or
      // the full profile read simply moves here.
      if (view === 'profileByRegistrationToken') {
        if (state.legacyTokenViewMissing) { const e = new Error('missing'); e.status = 404; throw e }
        return {
          rows: profiles
            .filter(d => String(d.registrationToken || '').trim() &&
              (options.key === undefined || String(d.registrationToken).trim() === options.key))
            .map(d => ({ id: d._id, key: String(d.registrationToken).trim(), value: d }))
        }
      }

      if (view === 'userProfiles') {
        if (state.profileViewMissing) { const e = new Error('missing'); e.status = 404; throw e }
        return { rows: profiles.map(doc => ({ id: doc._id, key: doc._id, value: doc })) }
      }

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
const views = require('../group-views.js')
const { resolveClaim } = require('./device-credential-issue.js')

/**
 * Run the real map function from its source text with `emit` injected, as CouchDB does.
 * This also proves the map closes over nothing in the module (a helper would silently emit nothing on the server).
 */
function mapProfile (doc) {
  const def = views.profileByFieldValue
  const src = (def && def.map ? def.map : def).toString()
  const emitted = []
  // eslint-disable-next-line no-new-func
  const run = new Function('emit', 'doc', 'return (' + src + ')(doc)')
  run((key, value) => emitted.push({ key, value }), doc)
  return emitted
}

/** The live implementation this map has to agree with, copied from device-credential-issue.js. */
function profileFieldValue (profile, fieldName) {
  if (!profile || !fieldName) { return '' }
  try {
    const inputs = (profile.items || []).reduce((acc, it) => acc.concat(it.inputs || []), [])
    const input = inputs.find(i => i && i.name === fieldName)
    if (!input || input.value == null) { return '' }
    return String(input.value).trim()
  } catch (e) { return '' }
}

function profile (id, inputs) {
  return { _id: id, form: { id: 'user-profile' }, items: [{ inputs }] }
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

/** Reads that pull the WHOLE profile set, however they were spelled. */
function fullProfileReads () {
  return queries.filter(q => q.view === 'userProfiles' ||
    (q.view === 'responsesByFormId' && q.options.key === 'user-profile'))
}

function keyedLookups () {
  return queries.filter(q => q.view === 'profileByFieldValue')
}

beforeEach(() => {
  stores.devices.clear()
  stores.group.clear()
  stores.groups.clear()
  queries.length = 0
  state.keyedViewMissing = false
  state.profileViewMissing = false
  state.legacyTokenViewMissing = false
  stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationClaimField: 'teacher_no' } } })
})

describe('the map function', () => {
  it('emits the field NAME and VALUE as a compound key, and the doc as the value', () => {
    // Keying on the pair is what removes the per-group config from the index. The doc rides along as
    // the row value for the same reason userProfiles does it: include_docs costs ~60ms a row.
    const doc = profile('p1', [{ name: 'teacher_no', value: '990001' }])

    expect(mapProfile(doc)).toEqual([{ key: ['teacher_no', '990001'], value: doc }])
  })

  it('ignores anything that is not a user-profile', () => {
    expect(mapProfile({ _id: 'r1', form: { id: 'attendance' }, items: [{ inputs: [{ name: 'teacher_no', value: '990001' }] }] })).toEqual([])
  })

  it('emits the FIRST input with a name and never a later duplicate', () => {
    // profileFieldValue is inputs.find(...). A map emitting both would make the second copy claimable
    // -- an admit the old path never gave -- or turn one match into `ambiguous`.
    const doc = profile('p1', [
      { name: 'teacher_no', value: '990001' },
      { name: 'teacher_no', value: '990002' }
    ])

    expect(mapProfile(doc).map(e => e.key)).toEqual([['teacher_no', '990001']])
  })

  it('lets an EMPTY first input hide a later one that has a value', () => {
    // The subtle half of first-wins: find() returns the empty input and profileFieldValue answers ''.
    // The later value is invisible today and must stay invisible.
    const doc = profile('p1', [
      { name: 'teacher_no', value: '' },
      { name: 'teacher_no', value: '990002' }
    ])

    expect(mapProfile(doc)).toEqual([])
    expect(profileFieldValue(doc, 'teacher_no')).toBe('')
  })

  it('trims, exactly as profileFieldValue does', () => {
    const doc = profile('p1', [{ name: 'teacher_no', value: '  990001  ' }])

    expect(mapProfile(doc)[0].key).toEqual(['teacher_no', '990001'])
    expect(profileFieldValue(doc, 'teacher_no')).toBe('990001')
  })

  it('emits a number as its string form, so a typed code can match it', () => {
    const doc = profile('p1', [{ name: 'teacher_no', value: 990001 }])

    expect(mapProfile(doc)[0].key).toEqual(['teacher_no', '990001'])
  })

  it('emits nothing for blank, null or object values -- ignored by decision, so they refuse', () => {
    // profileFieldValue would stringify an object to "[object Object]" and could match it. Owner
    // ruled these may be ignored. Narrowing only ever refuses; it cannot admit someone new.
    expect(mapProfile(profile('p1', [{ name: 'a', value: '' }, { name: 'b', value: '   ' }]))).toEqual([])
    expect(mapProfile(profile('p2', [{ name: 'a', value: null }, { name: 'b', value: undefined }]))).toEqual([])
    expect(mapProfile(profile('p3', [{ name: 'a', value: { x: 1 } }, { name: 'b', value: ['x'] }]))).toEqual([])
  })

  it('is not fooled by a field named after an Object prototype member', () => {
    // A first-wins guard written as `seen[name]` is TRUE for `constructor` before anything is seen,
    // so a field with that name would silently never be emitted.
    const doc = profile('p1', [{ name: 'constructor', value: '990001' }, { name: 'toString', value: '990002' }])

    expect(mapProfile(doc).map(e => e.key)).toEqual([['constructor', '990001'], ['toString', '990002']])
  })

  it('survives a profile with no items at all', () => {
    expect(mapProfile({ _id: 'p1', form: { id: 'user-profile' } })).toEqual([])
  })

  it('agrees with profileFieldValue across every field of a realistic profile', () => {
    // The parity assertion itself, rather than a list of cases someone has to remember to extend.
    const doc = profile('p1', [
      { name: 'first_name', value: 'AMINA' },
      { name: 'surname', value: '  TEST  ' },
      { name: 'phone', value: '0700000003' },
      { name: 'teacher_no', value: 990001 },
      { name: 'empty', value: '' },
      { name: 'phone', value: '0700000009' }
    ])
    const emitted = new Map(mapProfile(doc).map(e => [e.key[0], e.key[1]]))

    for (const name of ['first_name', 'surname', 'phone', 'teacher_no', 'empty', 'missing']) {
      const expected = profileFieldValue(doc, name)
      expect(emitted.get(name) || '').toBe(expected)
    }
  })
})

describe('a claim-by-field code', () => {
  it('ADMITS the teacher it belongs to', async () => {
    // The admit case, asserted on its own and first. A resolver that threw on every input would pass
    // every refusal test in this file and fail only this one -- which is how findings 36, 37, 40 and
    // 46 survived review.
    stores.group.set('p1', profile('p1', [{ name: 'teacher_no', value: '990001' }]))
    mintFor('p1', 'MINTED01')

    const claim = await resolveClaim(GROUP, undefined, '990001')

    expect(claim.result).toBe('ok')
    expect(claim.door).toBe('field')
    expect(claim.profile._id).toBe('p1')
  })

  it('looks the code up BY KEY and never reads the whole profile set', async () => {
    // The point of the change. 301 profiles parsed per attempt becomes one keyed row.
    stores.group.set('p1', profile('p1', [{ name: 'teacher_no', value: '990001' }]))
    stores.group.set('p2', profile('p2', [{ name: 'teacher_no', value: '990002' }]))
    stores.group.set('p3', profile('p3', [{ name: 'teacher_no', value: '990003' }]))
    mintFor('p1', 'MINTED01')

    await resolveClaim(GROUP, undefined, '990001')

    expect(fullProfileReads()).toHaveLength(0)
    expect(keyedLookups()).toHaveLength(1)
    expect(keyedLookups()[0].options.key).toEqual(['teacher_no', '990001'])
  })

  it('asks for the configured field, not a hard-coded one', async () => {
    stores.groups.set(GROUP, { _id: GROUP, config: { improvedSync: { registrationClaimField: 'phone' } } })
    stores.group.set('p1', profile('p1', [{ name: 'phone', value: '0700000003' }]))
    mintFor('p1', 'MINTED01')

    const claim = await resolveClaim(GROUP, undefined, '0700000003')

    expect(claim.result).toBe('ok')
    expect(keyedLookups()[0].options.key).toEqual(['phone', '0700000003'])
  })

  it('never asks for include_docs -- the doc rides on the row', async () => {
    stores.group.set('p1', profile('p1', [{ name: 'teacher_no', value: '990001' }]))
    mintFor('p1', 'MINTED01')

    await resolveClaim(GROUP, undefined, '990001')

    expect(keyedLookups().every(q => !q.options.include_docs)).toBe(true)
  })

  it('refuses a code that matches nothing', async () => {
    stores.group.set('p1', profile('p1', [{ name: 'teacher_no', value: '990001' }]))
    mintFor('p1', 'MINTED01')

    expect((await resolveClaim(GROUP, undefined, 'NOPECODE')).result).toBe('invalid')
  })

  it('refuses a value that lives on a DIFFERENT field', async () => {
    // The compound key is what makes this safe: her phone number must not admit her when the group
    // claims on staff number. A view keyed on the value alone would have.
    stores.group.set('p1', profile('p1', [
      { name: 'teacher_no', value: '990001' },
      { name: 'phone', value: '0700000003' }
    ]))
    mintFor('p1', 'MINTED01')

    expect((await resolveClaim(GROUP, undefined, '0700000003')).result).toBe('invalid')
  })

  it('still refuses a profile nobody minted a code for', async () => {
    // The gate from a5379819f. Keying the lookup must not smuggle the old behaviour back in.
    stores.group.set('p1', profile('p1', [{ name: 'teacher_no', value: '990001' }]))

    expect((await resolveClaim(GROUP, undefined, '990001')).result).toBe('invalid')
  })

  it('still refuses an ambiguous code, on one keyed lookup', async () => {
    stores.group.set('p1', profile('p1', [{ name: 'teacher_no', value: '990001' }]))
    stores.group.set('p2', profile('p2', [{ name: 'teacher_no', value: '990001' }]))
    mintFor('p1', 'MINTED01')
    mintFor('p2', 'MINTED02')

    const claim = await resolveClaim(GROUP, undefined, '990001')

    expect(claim.result).toBe('ambiguous')
    expect(claim.profile).toBeUndefined()
    expect(keyedLookups()).toHaveLength(1)
  })

  it('narrows an ambiguous VALUE to the one minted profile', async () => {
    // Two people share a staff number; only one was minted. Still admits her -- this is the
    // 37-teacher incident, and the keyed lookup must not regress it.
    stores.group.set('p1', profile('p1', [{ name: 'teacher_no', value: '990001' }]))
    stores.group.set('p2', profile('p2', [{ name: 'teacher_no', value: '990001' }]))
    mintFor('p1', 'MINTED01')

    const claim = await resolveClaim(GROUP, undefined, '990001')

    expect(claim.result).toBe('ok')
    expect(claim.profile._id).toBe('p1')
  })
})

describe('a minted token still short-circuits', () => {
  it('ADMITS its owner with NO profile lookup of any kind', async () => {
    stores.group.set('p1', profile('p1', [{ name: 'teacher_no', value: '990001' }]))
    mintFor('p1', 'abcdef0123456789')

    const claim = await resolveClaim(GROUP, undefined, 'abcdef0123456789')

    expect(claim.result).toBe('ok')
    expect(claim.profile._id).toBe('p1')
    expect(fullProfileReads()).toHaveLength(0)
    expect(keyedLookups()).toHaveLength(0)
  })
})

describe('a token still sitting on a profile (pre-store, legacy) — finding 124', () => {
  it('is NOT admitted from the profile field alone', async () => {
    // Finding 124: the claim path reads tokens ONLY from the server-only store. A token on the
    // client-writable profile is one a self-registered user can plant via /upload, so it no longer
    // resolves. Genuine legacy codes are moved into the store by the upgrade backfill.
    const p = profile('p1', [{ name: 'teacher_no', value: '990001' }])
    p.registrationToken = 'LEGACY99'
    stores.group.set('p1', p)

    expect((await resolveClaim(GROUP, undefined, 'LEGACY99')).result).toBe('invalid')
  })

  it('is admitted once the backfill has moved it into the store', async () => {
    const p = profile('p1', [{ name: 'teacher_no', value: '990001' }])
    p.registrationToken = 'LEGACY99'
    stores.group.set('p1', p)
    mintFor('p1', 'LEGACY99')

    const claim = await resolveClaim(GROUP, undefined, 'LEGACY99')

    expect(claim.result).toBe('ok')
    expect(claim.profile._id).toBe('p1')
  })

  it('is found BY KEY, so a typed staff number no longer scans the roster', async () => {
    // The read this removes fired on EVERY typed code, not just tokens: a field code is tried as a
    // token first. Keying Door C alone would have left it exactly where it was.
    stores.group.set('p1', profile('p1', [{ name: 'teacher_no', value: '990001' }]))
    stores.group.set('p2', profile('p2', [{ name: 'teacher_no', value: '990002' }]))
    mintFor('p1', 'MINTED01')

    await resolveClaim(GROUP, undefined, '990001')

    expect(fullProfileReads()).toHaveLength(0)
  })

  it('never reads the group-DB profile token view when resolving a code', async () => {
    // The claim path no longer has a legacy profile-token door at all, so no amount of profile data
    // resolves a token and the view is never consulted.
    const p = profile('p1', [{ name: 'teacher_no', value: '990001' }])
    p.registrationToken = 'LEGACY99'
    stores.group.set('p1', p)

    await resolveClaim(GROUP, undefined, 'LEGACY99')

    expect(queries.filter(q => q.view === 'profileByRegistrationToken')).toHaveLength(0)
  })
})

describe('a group whose profileByFieldValue view has not been pushed yet', () => {
  it('STILL ADMITS, falling back to the full read rather than locking everyone out', async () => {
    // Nothing pushes views on deploy. Without this the group answers every claim `invalid`: the
    // admit case fails while every refusal test above still passes. Slow beats locked out.
    state.keyedViewMissing = true
    stores.group.set('p1', profile('p1', [{ name: 'teacher_no', value: '990001' }]))
    mintFor('p1', 'MINTED01')

    const claim = await resolveClaim(GROUP, undefined, '990001')

    expect(claim.result).toBe('ok')
    expect(claim.profile._id).toBe('p1')
    expect(fullProfileReads().length).toBeGreaterThan(0)
  })

  it('still refuses the unminted, so the fallback is not a way round the gate', async () => {
    state.keyedViewMissing = true
    stores.group.set('p1', profile('p1', [{ name: 'teacher_no', value: '990001' }]))

    expect((await resolveClaim(GROUP, undefined, '990001')).result).toBe('invalid')
  })

  it('falls all the way back when neither view exists', async () => {
    state.keyedViewMissing = true
    state.profileViewMissing = true
    stores.group.set('p1', profile('p1', [{ name: 'teacher_no', value: '990001' }]))
    mintFor('p1', 'MINTED01')

    const claim = await resolveClaim(GROUP, undefined, '990001')

    expect(claim.result).toBe('ok')
    expect(fullProfileReads().map(q => q.view)).toContain('responsesByFormId')
  })
})
