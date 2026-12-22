/**
 * Sign-in codes in bulk: the secret is not derived from anything a stranger could present, an
 * issued code is never touched, and colliding claim values are reported.
 */

const trustStores = new Map()

jest.mock('./device-credential-issue.js', () => ({
  readImprovedSyncConfig: async () => global.__codesConfig || null,
  devicesDb: (groupId) => ({
    allDocs: async () => {
      if (global.__codesStoreBroken) { throw new Error('store unreachable') }
      const store = trustStores.get(groupId) || new Map()
      return { rows: Array.from(store.values()).map(doc => ({ id: doc._id, doc })) }
    }
  }),
  ensureDevicesDb: async () => true,
  trustDocId: (id) => `user-trust:${id}`,
  writeUserToken: async (groupId, userProfileId, patch) => {
    if (global.__codesWriteFails === userProfileId) { throw new Error('write failed') }
    if (!trustStores.has(groupId)) { trustStores.set(groupId, new Map()) }
    const store = trustStores.get(groupId)
    const doc = store.get(userProfileId) || { _id: `user-trust:${userProfileId}`, type: 'user-trust', userProfileId }
    if ('token' in patch) { doc.registrationToken = patch.token }
    if ('active' in patch) { doc.registrationTokenActive = patch.active }
    if ('reusable' in patch) { doc.registrationTokenReusable = patch.reusable }
    if ('revoked' in patch) { doc.registrationTokenRevoked = patch.revoked }
    store.set(userProfileId, doc)
  }
}))
jest.mock('../db.js', () => function FakeDB () { return {} })
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const { listRegistrationCodes, mintRegistrationCodes, exportLiveCodes } = require('./registration-codes.js')

const GROUP = 'group-test'

/** A stored `user-profile` response in the shape a real group holds. */
function profile (id, { name, firstName, lastName, teacherNo, place, placeId, rosterTeacher, locationMap, locationPath } = {}) {
  const inputs = []
  if (name !== undefined) { inputs.push({ name: 'name', value: name }) }
  if (firstName !== undefined) { inputs.push({ name: 'first_name', value: firstName }) }
  if (lastName !== undefined) { inputs.push({ name: 'last_name', value: lastName }) }
  if (teacherNo !== undefined) { inputs.push({ name: 'teacher_no', value: teacherNo }) }
  if (locationPath) { inputs.push({ name: 'location', value: locationPath }) }
  else if (place) { inputs.push({ name: 'location', value: [{ level: 'School', value: placeId || 'S1', label: place }] }) }
  const doc = { _id: id, form: { id: 'user-profile' }, items: [{ inputs }] }
  if (rosterTeacher) { doc.rosterTeacher = true }
  if (locationMap) { doc.location = locationMap }
  return doc
}

function fakeDb (docs) {
  return {
    async query (view, options = {}) {
      // The doc-carrying view the listing actually reads: the row VALUE is the whole document, so no
      // `include_docs` and no per-row fetch. A fixture has to agree with the READER, or the admit case
      // fails for a reason that exists only in the test.
      if (view === 'userProfiles') {
        return { rows: docs.map(doc => ({ id: doc._id, key: doc._id, value: doc })) }
      }
      if (view !== 'responsesByFormId' || options.key !== 'user-profile') { return { rows: [] } }
      return { rows: docs.map(doc => ({ id: doc._id, doc })) }
    }
  }
}

/** Pretend a user already holds a live code. */
function seedCode (userProfileId, { active = true, revoked = false, token = 'existing-code' } = {}) {
  if (!trustStores.has(GROUP)) { trustStores.set(GROUP, new Map()) }
  trustStores.get(GROUP).set(userProfileId, {
    _id: `user-trust:${userProfileId}`,
    type: 'user-trust',
    userProfileId,
    registrationToken: token,
    registrationTokenActive: active,
    registrationTokenRevoked: revoked
  })
}

beforeEach(() => {
  trustStores.clear()
  global.__codesConfig = { registrationClaimField: 'teacher_no' }
  delete global.__codesStoreBroken
  delete global.__codesWriteFails
})

describe('listRegistrationCodes', () => {
  it('separates who holds a code from who still needs one', async () => {
    const db = fakeDb([
      profile('p1', { name: 'Asha', teacherNo: '990001' }),
      profile('p2', { name: 'Bakari', teacherNo: '990002' })
    ])
    seedCode('p1')

    const result = await listRegistrationCodes(db, GROUP)

    expect(result.holding).toBe(1)
    expect(result.needing).toBe(1)
    expect(result.users.find(u => u.userProfileId === 'p2').hasCode).toBe(false)
  })

  it('tells a code that was USED apart from one that was never issued', async () => {
    // THE POINT OF THE FOUR STATES. Reported as one boolean, a teacher who registered successfully
    // last week is indistinguishable from one who was never given anything -- so the operator prints her
    // a second slip and can never see that the round actually worked.
    const db = fakeDb([
      profile('p1', { name: 'Asha' }),
      profile('p2', { name: 'Bakari' }),
      profile('p3', { name: 'Chausiku' }),
      profile('p4', { name: 'Daudi' })
    ])
    seedCode('p1')
    seedCode('p2', { active: false })
    seedCode('p3', { revoked: true })

    const result = await listRegistrationCodes(db, GROUP)

    expect(result.users.map(u => u.codeState)).toEqual(['issued', 'used', 'revoked', 'none'])
    expect(result.holding).toBe(1)
    expect(result.used).toBe(1)
    expect(result.revoked).toBe(1)
    // Only the person who was never issued one is NEW. Used and revoked are neither new nor holding.
    expect(result.needing).toBe(1)
  })

  it('marks the users sharing a claim value on their own rows, not only in the panel', async () => {
    const db = fakeDb([
      profile('p1', { name: 'Asha', teacherNo: '990001' }),
      profile('p2', { name: 'Bakari', teacherNo: '990001' }),
      profile('p3', { name: 'Chausiku', teacherNo: '990003' })
    ])

    const result = await listRegistrationCodes(db, GROUP)

    expect(result.users.map(u => u.duplicateClaimValue)).toEqual([true, true, false])
  })

  it('reports claim values held by more than one user', async () => {
    // THE SILENT BREACH THIS SURFACES: the resolver used to take the first match, so one of these two
    // would have claimed the other's profile and pulled her records with nothing logged.
    const db = fakeDb([
      profile('p1', { name: 'Asha', teacherNo: '990001', place: 'Ambasha' }),
      profile('p2', { name: 'Bakari', teacherNo: '990001', place: 'Bopwe' }),
      profile('p3', { name: 'Chausiku', teacherNo: '990003' })
    ])

    const result = await listRegistrationCodes(db, GROUP)

    expect(result.duplicates).toHaveLength(1)
    expect(result.duplicates[0].claimValue).toBe('990001')
    expect(result.duplicates[0].users.map(u => u.name).sort()).toEqual(['Asha', 'Bakari'])
    // Named with where they are, since resolving it means telling two real people apart.
    expect(result.duplicates[0].users.map(u => u.place).sort()).toEqual(['Ambasha', 'Bopwe'])
  })

  it('does not call two blank claim values a duplicate', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' }), profile('p2', { name: 'Bakari' })])

    expect((await listRegistrationCodes(db, GROUP)).duplicates).toEqual([])
  })

  it('still lists everyone when no claim field is configured', async () => {
    global.__codesConfig = { registrationClaimField: '' }
    const db = fakeDb([profile('p1', { name: 'Asha', teacherNo: '990001' })])

    const result = await listRegistrationCodes(db, GROUP)

    expect(result.claimField).toBeNull()
    expect(result.users).toHaveLength(1)
    expect(result.needing).toBe(1)
  })

  it('treats an unreachable trust store as nobody holding a code, rather than failing', async () => {
    global.__codesStoreBroken = true
    const db = fakeDb([profile('p1', { name: 'Asha' })])

    expect((await listRegistrationCodes(db, GROUP)).needing).toBe(1)
  })

  it('reads a name the identity form splits, and a place by its label', async () => {
    const db = fakeDb([profile('p1', { firstName: 'Salma Hamad Juma', lastName: '', place: 'Ambasha', placeId: '12210517' })])

    const user = (await listRegistrationCodes(db, GROUP)).users[0]

    expect(user.name).toBe('Salma Hamad Juma')
    expect(user.place).toBe('Ambasha')
  })
})

describe('mintRegistrationCodes', () => {
  it('defaults to a dry run that names who would receive one and writes nothing', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha', teacherNo: '990001' })])

    const result = await mintRegistrationCodes(db, GROUP)

    expect(result.dryRun).toBe(true)
    expect(result.wouldReceive.map(u => u.name)).toEqual(['Asha'])
    expect(result.codes).toEqual([])
    expect(trustStores.get(GROUP)).toBeUndefined()
  })

  it('mints only for users without a live code', async () => {
    // Re-minting for someone who already holds one would invalidate the slip in her pocket -- the second
    // issuing round would silently break the first.
    const db = fakeDb([profile('p1', { name: 'Asha' }), profile('p2', { name: 'Bakari' })])
    seedCode('p1')

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false })

    expect(result.minted).toBe(1)
    expect(result.codes.map(c => c.name)).toEqual(['Bakari'])
    expect(trustStores.get(GROUP).get('p1').registrationToken).toBe('existing-code')
  })

  it('never derives the code from the claim value or the name', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha', teacherNo: '990001', place: 'Ambasha' })])

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false })
    const code = result.codes[0].code

    expect(code).not.toContain('990001')
    expect(code).not.toContain('Asha')
    expect(code).not.toContain('Ambasha')
    expect(code).toMatch(/^[23456789BCDFGHJKMNPQRSTVWXYZ]{8}$/)
  })

  it('gives two users different codes', async () => {
    const db = fakeDb([profile('p1', {}), profile('p2', {})])

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false })

    expect(result.codes[0].code).not.toBe(result.codes[1].code)
  })

  it('is single-use unless reuse is asked for', async () => {
    const db = fakeDb([profile('p1', {})])

    await mintRegistrationCodes(db, GROUP, { dryRun: false })
    expect(trustStores.get(GROUP).get('p1').registrationTokenReusable).toBe(false)

    trustStores.clear()
    await mintRegistrationCodes(db, GROUP, { dryRun: false, reusable: true })
    expect(trustStores.get(GROUP).get('p1').registrationTokenReusable).toBe(true)
  })

  it('restricts to the users named', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' }), profile('p2', { name: 'Bakari' })])

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false, userProfileIds: ['p2'] })

    expect(result.codes.map(c => c.name)).toEqual(['Bakari'])
  })

  it('counts a failed mint and keeps going', async () => {
    global.__codesWriteFails = 'p1'
    const db = fakeDb([profile('p1', { name: 'Asha' }), profile('p2', { name: 'Bakari' })])

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false })

    expect(result.failed).toBe(1)
    expect(result.minted).toBe(1)
  })

  it('carries the duplicate report through the mint, so it cannot be missed by skipping the preview', async () => {
    const db = fakeDb([
      profile('p1', { name: 'Asha', teacherNo: '990001' }),
      profile('p2', { name: 'Bakari', teacherNo: '990001' })
    ])

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false })

    expect(result.duplicates).toHaveLength(1)
  })
})

/**
 * FOUND BY LISTING A REAL GROUP, not by the specs above -- the fixtures only ever held people.
 */
describe('profiles that are not people', () => {
  it('leaves service accounts off the list entirely', async () => {
    const importer = profile('roster-import-service-account', { name: 'Roster import (service account)' })
    importer.rosterServiceAccount = true
    const generic = profile('svc', { name: 'Some process' })
    generic.serviceAccount = true
    const db = fakeDb([profile('p1', { name: 'Asha' }), importer, generic])

    const result = await listRegistrationCodes(db, GROUP)

    expect(result.users.map(u => u.name)).toEqual(['Asha'])
    expect(result.needing).toBe(1)
  })

  it('never mints one a code', async () => {
    const importer = profile('roster-import-service-account', { name: 'Roster import (service account)' })
    importer.rosterServiceAccount = true
    const db = fakeDb([importer])

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false })

    expect(result.minted).toBe(0)
    expect(result.codes).toEqual([])
  })
})

describe('the code itself', () => {
  it('is short enough to read off paper and type on a tablet', async () => {
    // 32 hex characters was unusable: every extra character someone has to transcribe is a support call.
    const db = fakeDb([profile('p1', { name: 'Asha' })])

    const code = (await mintRegistrationCodes(db, GROUP, { dryRun: false })).codes[0].code

    expect(code).toHaveLength(8)
    // No 0/O, no 1/I/L, no vowels -- nothing that can be misread, and it cannot spell a word.
    expect(code).toMatch(/^[23456789BCDFGHJKMNPQRSTVWXYZ]{8}$/)
  })

  it('is still unpredictable across many mints', async () => {
    const users = Array.from({ length: 50 }, (unused, i) => profile(`p${i}`, {}))

    const result = await mintRegistrationCodes(fakeDb(users), GROUP, { dryRun: false })
    const codes = result.codes.map(c => c.code)

    expect(new Set(codes).size).toBe(50)
  })
})

/**
 * `codeSource: 'claimField'` is the weak mode: it reuses a guessable claim value (staff number)
 * as the code. These specs keep its edges safe and record the weakness.
 */
describe('codeSource: claimField', () => {
  it('uses the claim value verbatim', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha', teacherNo: '990001' })])

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false, codeSource: 'claimField' })

    expect(result.codes[0].code).toBe('990001')
    expect(trustStores.get(GROUP).get('p1').registrationToken).toBe('990001')
  })

  it('is never the default', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha', teacherNo: '990001' })])

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false })

    expect(result.codeSource).toBe('minted')
    expect(result.codes[0].code).not.toBe('990001')
  })

  it('skips a user with no claim value rather than inventing one', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' })])

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false, codeSource: 'claimField' })

    expect(result.minted).toBe(0)
    expect(result.skipped).toEqual([{ userProfileId: 'p1', name: 'Asha', reason: 'no_claim_value' }])
  })

  it('REFUSES a claim value two users share', async () => {
    // Minting the same code for two people makes BOTH of their registrations ambiguous, and the resolver
    // correctly refuses both -- so this would lock out the very people it was meant to let in.
    const db = fakeDb([
      profile('p1', { name: 'Asha', teacherNo: '990001' }),
      profile('p2', { name: 'Bakari', teacherNo: '990001' }),
      profile('p3', { name: 'Chausiku', teacherNo: '990003' })
    ])

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false, codeSource: 'claimField' })

    expect(result.minted).toBe(1)
    expect(result.codes[0].name).toBe('Chausiku')
    expect(result.skipped.map(s => s.reason)).toEqual(['claim_value_shared', 'claim_value_shared'])
  })
})

describe('replace: re-issuing a code that was lost or never printed', () => {
  it('is refused by default, so a second round cannot invalidate paper already handed out', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' })])
    seedCode('p1', { token: 'ORIGINAL' })

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false })

    expect(result.minted).toBe(0)
    expect(trustStores.get(GROUP).get('p1').registrationToken).toBe('ORIGINAL')
  })

  it('rotates the code when asked, killing the old one', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' })])
    seedCode('p1', { token: 'ORIGINAL' })

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false, replace: true })

    expect(result.minted).toBe(1)
    expect(result.codes[0].code).not.toBe('ORIGINAL')
    expect(trustStores.get(GROUP).get('p1').registrationToken).toBe(result.codes[0].code)
  })

  it('re-issues only the users named', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' }), profile('p2', { name: 'Bakari' })])
    seedCode('p1', { token: 'KEEP-ME' })
    seedCode('p2', { token: 'REPLACE-ME' })

    const result = await mintRegistrationCodes(db, GROUP, {
      dryRun: false, replace: true, userProfileIds: ['p2']
    })

    expect(result.minted).toBe(1)
    expect(trustStores.get(GROUP).get('p1').registrationToken).toBe('KEEP-ME')
    expect(trustStores.get(GROUP).get('p2').registrationToken).not.toBe('REPLACE-ME')
  })

  it('previews a replacement without performing it', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' })])
    seedCode('p1', { token: 'ORIGINAL' })

    const result = await mintRegistrationCodes(db, GROUP, { replace: true })

    expect(result.wouldReceive.map(u => u.name)).toEqual(['Asha'])
    expect(trustStores.get(GROUP).get('p1').registrationToken).toBe('ORIGINAL')
  })

  it('leaves a code that was already USED alone in an ordinary round', async () => {
    // She registered. Handing her a fresh slip serves nobody and makes the round report work it did
    // not need to do -- and the operator carries the paper to someone who is already on a tablet.
    const db = fakeDb([profile('p1', { name: 'Asha' }), profile('p2', { name: 'Bakari' })])
    seedCode('p1', { active: false, token: 'SPENT' })

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false })

    expect(result.wouldReceive === undefined || result.wouldReceive.map(u => u.name)).toEqual(['Bakari'])
    expect(result.minted).toBe(1)
    expect(trustStores.get(GROUP).get('p1').registrationToken).toBe('SPENT')
  })

  it('re-issues a revoked code when replace is asked for, and un-revokes it', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' })])
    seedCode('p1', { revoked: true, token: 'KILLED' })

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false, replace: true })

    expect(result.minted).toBe(1)
    expect(trustStores.get(GROUP).get('p1').registrationToken).not.toBe('KILLED')
    // A rotation must also un-revoke, or the new code is dead the moment it is printed.
    expect(trustStores.get(GROUP).get('p1').registrationTokenRevoked).toBe(false)
  })
})

/**
 * Replacing a used code is a second door: `replace` is for missing paper only, and rotating a
 * used code would re-open registration for everyone set up, so it must be asked for separately.
 */
describe('replaceUsed: the separate key for re-opening someone already registered', () => {
  it('leaves a used code alone even when replace is on', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' }), profile('p2', { name: 'Bakari' })])
    seedCode('p1', { active: false, token: 'SPENT' })
    seedCode('p2', { token: 'LIVE' })

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false, replace: true })

    expect(result.minted).toBe(1)
    expect(trustStores.get(GROUP).get('p1').registrationToken).toBe('SPENT')
    expect(trustStores.get(GROUP).get('p1').registrationTokenActive).toBe(false)
    expect(trustStores.get(GROUP).get('p2').registrationToken).not.toBe('LIVE')
  })

  it('rotates a used code, and un-spends it, only when asked by name', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' })])
    seedCode('p1', { active: false, token: 'SPENT' })

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false, replaceUsed: true })

    expect(result.minted).toBe(1)
    expect(trustStores.get(GROUP).get('p1').registrationToken).not.toBe('SPENT')
    // Dead on arrival otherwise: a fresh code still flagged spent refuses the registration it was
    // printed to allow.
    expect(trustStores.get(GROUP).get('p1').registrationTokenActive).toBe(true)
  })

  it('does not drag live or revoked codes along with it', async () => {
    // replaceUsed on its own means USED and never-issued. Someone still holding printed paper keeps it.
    const db = fakeDb([
      profile('p1', { name: 'Asha' }), profile('p2', { name: 'Bakari' }), profile('p3', { name: 'Chausiku' })
    ])
    seedCode('p1', { active: false, token: 'SPENT' })
    seedCode('p2', { token: 'LIVE' })
    seedCode('p3', { revoked: true, token: 'KILLED' })

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false, replaceUsed: true })

    expect(result.minted).toBe(1)
    expect(trustStores.get(GROUP).get('p2').registrationToken).toBe('LIVE')
    expect(trustStores.get(GROUP).get('p3').registrationToken).toBe('KILLED')
  })

  it('names whoever was held back, so "she cannot register" has an answer', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' }), profile('p2', { name: 'Bakari' })])
    seedCode('p1', { active: false })
    seedCode('p2', { token: 'LIVE' })

    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false })

    expect(result.heldBack).toEqual([
      { userProfileId: 'p1', name: 'Asha', reason: 'already_used' },
      { userProfileId: 'p2', name: 'Bakari', reason: 'not_replacing_issued' }
    ])
  })

  it('reports both keys back, so a live run can be told from a preview of one', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' })])
    seedCode('p1', { active: false })

    const result = await mintRegistrationCodes(db, GROUP, { replace: true, replaceUsed: true })

    expect(result.replacing).toBe(true)
    expect(result.replacingUsed).toBe(true)
    expect(result.wouldReceive.map(u => u.name)).toEqual(['Asha'])
  })

  it('still honours an explicit user list when re-opening', async () => {
    const db = fakeDb([profile('p1', { name: 'Asha' }), profile('p2', { name: 'Bakari' })])
    seedCode('p1', { active: false, token: 'SPENT-1' })
    seedCode('p2', { active: false, token: 'SPENT-2' })

    const result = await mintRegistrationCodes(db, GROUP, {
      dryRun: false, replaceUsed: true, userProfileIds: ['p2']
    })

    expect(result.minted).toBe(1)
    expect(trustStores.get(GROUP).get('p1').registrationToken).toBe('SPENT-1')
    expect(trustStores.get(GROUP).get('p2').registrationToken).not.toBe('SPENT-2')
    // Someone outside the named list is not "held back" -- the run never considered her.
    expect(result.heldBack.map(h => h.userProfileId)).not.toContain('p1')
  })
})

describe('rosterOnly and location filters', () => {
  it('rosterOnly mints only roster-imported profiles; self-registered are held back', async () => {
    const db = fakeDb([
      profile('imp', { name: 'Imported', rosterTeacher: true }),
      profile('self', { name: 'Self-made' })
    ])
    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false, rosterOnly: true })
    expect(result.minted).toBe(1)
    expect(result.codes.map(c => c.userProfileId)).toEqual(['imp'])
    expect(result.heldBack.find(h => h.userProfileId === 'self').reason).toBe('not_from_roster')
  })

  it('locationId targets a node and everything under it, holding back the rest', async () => {
    const db = fakeDb([
      profile('a', { name: 'Under Wete', locationMap: { District: 'd1', School: 'S1' } }),
      profile('b', { name: 'Also Wete', locationMap: { District: 'd1', School: 'S2' } }),
      profile('c', { name: 'Other district', locationMap: { District: 'd2', School: 'S9' } })
    ])
    // Pick the district: both schools under it match, the other district does not.
    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false, locationId: 'd1' })
    expect(result.codes.map(c => c.userProfileId).sort()).toEqual(['a', 'b'])
    expect(result.heldBack.find(h => h.userProfileId === 'c').reason).toBe('not_in_location')
  })

  it('marks a user CONFIRMED when they appear on a registered device, not merely when a code exists', async () => {
    const db = fakeDb([profile('on', { name: 'On a tablet' }), profile('off', { name: 'Never signed in' })])
    seedCode('on', { token: 'CODE' })      // has a code but that alone is NOT confirmation
    seedCode('off', { token: 'CODE2' })
    // Only 'on' is actually authorised on an improved-device inventory doc.
    trustStores.get(GROUP).set('dev1', {
      _id: 'improved-device:dev1', type: 'improved-device', authorizedUsers: [{ userProfileId: 'on' }]
    })
    const listing = await listRegistrationCodes(db, GROUP)
    expect(listing.users.find(u => u.userProfileId === 'on').confirmed).toBe(true)
    expect(listing.users.find(u => u.userProfileId === 'off').confirmed).toBe(false)
  })

  it('excludeUserProfileIds drops named people from the run, reported as excluded', async () => {
    const db = fakeDb([profile('p1', { name: 'Keep' }), profile('p2', { name: 'Drop' })])
    const result = await mintRegistrationCodes(db, GROUP, { dryRun: false, excludeUserProfileIds: ['p2'] })
    expect(result.codes.map(c => c.userProfileId)).toEqual(['p1'])
    expect(result.heldBack.find(h => h.userProfileId === 'p2').reason).toBe('excluded')
  })

  it('listing exposes fromRoster and a location catalog for the UI', async () => {
    const db = fakeDb([
      profile('a', { name: 'A', rosterTeacher: true, locationMap: { District: 'd1', School: 'S1' },
        locationPath: [{ level: 'District', value: 'd1', label: 'Wete' }, { level: 'School', value: 'S1', label: 'Ambasha' }] }),
      profile('b', { name: 'B', locationMap: { District: 'd1', School: 'S2' },
        locationPath: [{ level: 'District', value: 'd1', label: 'Wete' }, { level: 'School', value: 'S2', label: 'Bopwe' }] })
    ])
    const listing = await listRegistrationCodes(db, GROUP)
    expect(listing.users.find(u => u.userProfileId === 'a').fromRoster).toBe(true)
    expect(listing.users.find(u => u.userProfileId === 'b').fromRoster).toBe(false)
    const wete = listing.locations.find(l => l.id === 'd1')
    expect(wete).toEqual({ id: 'd1', label: 'Wete', count: 2 })
    expect(listing.locations.map(l => l.id).sort()).toEqual(['S1', 'S2', 'd1'])
  })
})

describe('exportLiveCodes', () => {
  it('returns live codes plaintext, and omits spent single-use and revoked ones', async () => {
    const db = fakeDb([
      profile('p1', { name: 'Asha' }),
      profile('p2', { name: 'Bakari' }),
      profile('p3', { name: 'Chausiku' }),
      profile('p4', { name: 'Daudi' })
    ])
    seedCode('p1', { token: 'LIVEAAAA' })                 // issued, live
    seedCode('p2', { active: false, token: 'SPENTAAA' })  // used single-use -> omitted
    seedCode('p3', { revoked: true, token: 'REVOKED1' })  // revoked -> omitted
    // reusable stays usable even with active flipped, so it is still a live credential.
    trustStores.get(GROUP).set('p4', {
      _id: 'user-trust:p4', type: 'user-trust', userProfileId: 'p4',
      registrationToken: 'REUSE111', registrationTokenActive: false, registrationTokenReusable: true
    })

    const out = await exportLiveCodes(db, GROUP)

    expect(out.count).toBe(2)
    const byId = Object.fromEntries(out.codes.map(c => [c.userProfileId, c]))
    expect(byId.p1.code).toBe('LIVEAAAA')
    expect(byId.p4.code).toBe('REUSE111')
    expect(byId.p4.reusable).toBe(true)
    expect(byId.p2).toBeUndefined()
    expect(byId.p3).toBeUndefined()
  })
})

describe('a trust document is known by its id, not its type', () => {
  it('shows the live code on a trust document written without `type` (as the sync proxy credential once seeded it)', async () => {
    trustStores.set(GROUP, new Map([['p9', { _id: 'user-trust:p9', registrationToken: 'NOTYPE99', registrationTokenActive: true }]]))
    const out = await exportLiveCodes(fakeDb([profile('p9', { name: 'Imani' })]), GROUP)
    expect(out.codes.map(c => [c.userProfileId, c.code])).toEqual([['p9', 'NOTYPE99']])
  })
})
