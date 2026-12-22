const { importTeachers } = require('./teachers')
const { templateDocId } = require('./template-store')
const { SERVICE_ACCOUNT_ID } = require('./service-account')
const { usernameOf } = require('./teacher-identity')

const GROUP = 'group-abc'

const LOCATION_LIST = {
  locationsLevels: ['Region', 'District', 'School'],
  locations: {
    TZ54: {
      id: 'TZ54', label: 'Kaskazini Pemba', level: 'Region', parent: '',
      children: {
        TZ540112: {
          id: 'TZ540112', label: 'WETE', level: 'District', parent: 'TZ54',
          children: {
            SKMMS265: { id: 'SKMMS265', label: 'BOPWE', level: 'School', parent: 'TZ540112', children: {} },
            SKMMS300: { id: 'SKMMS300', label: 'KIUYU', level: 'School', parent: 'TZ540112', children: {} }
          }
        }
      }
    }
  }
}

const profileTemplate = () => ({
  form: { id: 'user-profile' },
  collection: 'TangyFormResponse',
  items: [{
    inputs: [
      { name: 'name', value: '' },
      { name: 'username', value: '' },
      { name: 'phone', value: '' },
      { name: 'location', value: [] }
    ]
  }]
})

const fakeDb = (docs = []) => {
  const store = new Map(docs.map(d => [d._id, d]))
  return {
    get: async (id) => {
      if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return store.get(id)
    },
    put: async (doc) => { store.set(doc._id, Object.assign({}, doc, { _rev: '2-x' })); return { ok: true } },
    find: async ({ selector }) => ({
      docs: [...store.values()].filter(d => selector.rosterTeacher === true ? d.rosterTeacher === true
        : selector.rosterClass === true ? d.rosterClass === true : false)
    }),
    all: () => [...store.values()],
    read: id => store.get(id)
  }
}

const listTemplate = () => {
  const template = profileTemplate()
  template.items[0].inputs.push(
    { tagName: 'TANGY-INPUT-GROUP', name: 'assigned_schools', value: ['assigned_schools.0'] },
    { tagName: 'TANGY-INPUT-GROUP', name: 'assigned_schools.0', value: [] },
    { tagName: 'TANGY-LOCATION', name: 'assigned_schools.0.school', value: [] }
  )
  return template
}
const readyListDb = (extra = []) => fakeDb([
  { _id: SERVICE_ACCOUNT_ID, form: { id: 'user-profile' } },
  { _id: templateDocId('user-profile'), formId: 'user-profile', template: listTemplate() },
  ...extra
])

const readyDb = (extra = []) => fakeDb([
  { _id: SERVICE_ACCOUNT_ID, form: { id: 'user-profile' } },
  { _id: templateDocId('user-profile'), formId: 'user-profile', template: profileTemplate() },
  ...extra
])

/**
 * A stand-in for the three credential stores. Records every call, so a test can assert on ORDER --
 * profile before trust before account is the only protection against an orphaned login.
 */
const fakeCredentials = ({
  accountsByProfile = {}, profilesByUsername = {}, failAccount = null,
  // Default: a teacher already on record is fully onboarded -- trusted AND scoped. Anything else would make
  // every "unchanged" test below assert on an incomplete fixture rather than on the import.
  trustByProfile = null
} = {}) => {
  const calls = []
  return {
    calls,
    readTrust: async (groupId, profileId) => {
      calls.push(['readTrust', profileId])
      if (trustByProfile) return trustByProfile[profileId] || null
      // Settled = what an import now writes: trusted (an unconfirmed teacher would be lifted).
      return { syncTrustState: 'trusted', syncScope: [{ direction: 'up', path: [{ level: 'School', value: 'SKMMS265', label: 'BOPWE' }] }] }
    },
    existingAccountFor: async (groupId, profileId) => {
      calls.push(['existingAccountFor', profileId])
      return accountsByProfile[profileId] || null
    },
    profileForUsername: async (db, groupId, username) => {
      calls.push(['profileForUsername', username])
      return profilesByUsername[username] || null
    },
    ensureTrust: async (groupId, profileId, trustState, options = {}) => {
      calls.push(['ensureTrust', profileId, trustState, options])
      return { outcome: 'created', trustState, scope: 'stamped' }
    },
    ensureAccount: async (groupId, profileId, username, password) => {
      calls.push(['ensureAccount', profileId, username])
      if (failAccount === username) { const e = new Error('taken'); e.code = 'USERNAME_TAKEN'; throw e }
      return { outcome: 'created', username, password }
    }
  }
}

const row = (over = {}) => Object.assign({
  sourcedId: 'T-1', name: 'Aisha Said Abdalla', school: 'SKMMS265'
}, over)

/**
 * `usernameSource: 'derive'` is opted into here (not the product default): fixtures carry a name and no
 * username column; the default's refusal has its own describe block.
 */
const run = (db, rows, options = {}, credentials = fakeCredentials()) => importTeachers(db, {
  rows,
  options: Object.assign({ dryRun: true, usernameSource: 'derive', accountMode: 'create' }, options),
  locationList: LOCATION_LIST,
  groupId: GROUP,
  actor: { username: 'tester' },
  credentials,
  newPassword: () => 'Fixed.Pass'
})

describe('the dry run is the only place a bad username is catchable', () => {
  it('names every account it would create, with no profile id until Apply creates one', async () => {
    const result = await run(readyDb(), [row(), row({ sourcedId: 'T-2', name: 'Juma Ali Said' })])
    expect(result.accounts).toEqual([
      { sourcedId: 'T-1', username: 'aisha.abdalla', profileId: null, action: 'created' },
      { sourcedId: 'T-2', username: 'juma.said', profileId: null, action: 'created' }
    ])
  })

  it('returns the written profile id once Apply creates the profile', async () => {
    const db = readyDb()
    const result = await run(db, [row()], { dryRun: false })
    const written = db.all().find(d => d.rosterTeacher)
    expect(result.accounts.map(a => a.profileId)).toEqual([written._id])
  })

  it('writes nothing on a dry run', async () => {
    const db = readyDb()
    const credentials = fakeCredentials()
    await run(db, [row()], {}, credentials)
    expect(db.all().filter(d => d.rosterTeacher)).toEqual([])
    expect(credentials.calls.filter(c => c[0] === 'ensureAccount')).toEqual([])
  })

  it('never returns a password from a dry run -- there is nothing to show yet', async () => {
    const result = await run(readyDb(), [row()])
    expect(result.issuedCredentials).toBeUndefined()
  })
})

describe('usernames are resolved before anything is written', () => {
  it('refuses a collision inside the file instead of appending a digit', async () => {
    const result = await run(readyDb(), [
      row({ sourcedId: 'T-1', name: 'Juma Ali Said' }),
      row({ sourcedId: 'T-2', name: 'Juma Bakari Said' })
    ])
    const codes = result.report.errors.map(e => e.code)
    expect(codes).toEqual(['USERNAME_COLLISION', 'USERNAME_COLLISION'])
    expect(result.report.errors[0].message).toContain('T-2')
  })

  it('an explicit username breaks a collision two derived ones would have', async () => {
    const result = await run(readyDb(), [
      row({ sourcedId: 'T-1', name: 'Juma Ali Said' }),
      row({ sourcedId: 'T-2', name: 'Juma Bakari Said', username: 'juma.b.said' })
    ])
    expect(result.report.errors).toEqual([])
    expect(result.accounts.map(a => a.username)).toEqual(['juma.said', 'juma.b.said'])
  })

  it('refuses a password column rather than ignoring it', async () => {
    const result = await run(readyDb(), [row({ password: 'hunter2' })])
    expect(result.report.errors.map(e => e.code)).toEqual(['PASSWORD_IN_FILE'])
  })

  it('refuses a row with no name and no username, rather than inventing a login', async () => {
    const result = await run(readyDb(), [{ sourcedId: 'T-9', school: 'SKMMS265' }])
    expect(result.report.errors.map(e => e.code)).toEqual(['USERNAME_UNRESOLVABLE'])
  })

  it('refuses a supplied username the store could not hold', async () => {
    const result = await run(readyDb(), [row({ username: 'a b' })])
    expect(result.report.errors.map(e => e.code)).toEqual(['USERNAME_INVALID'])
  })

  it('refuses the whole batch when one row is bad, so no partial credentials are issued', async () => {
    const db = readyDb()
    const credentials = fakeCredentials()
    const result = await run(db, [row(), row({ sourcedId: 'T-2', password: 'x' })], { dryRun: false }, credentials)
    expect(result.applied).toBe(false)
    expect(credentials.calls.filter(c => c[0] === 'ensureAccount')).toEqual([])
  })
})

describe('applying', () => {
  it('writes profile, then trust, then account -- in that order', async () => {
    const credentials = fakeCredentials()
    await run(readyDb(), [row()], { dryRun: false }, credentials)
    const order = credentials.calls.map(c => c[0]).filter(name => name === 'ensureTrust' || name === 'ensureAccount')
    expect(order).toEqual(['ensureTrust', 'ensureAccount'])
  })

  it('returns each new password exactly once, and never stores it', async () => {
    const db = readyDb()
    const result = await run(db, [row()], { dryRun: false })
    expect(result.issuedCredentials).toEqual([
      { sourcedId: 'T-1', username: 'aisha.abdalla', password: 'Fixed.Pass' }
    ])
    const audit = db.all().find(d => d.type === 'roster-run')
    expect(JSON.stringify(audit)).not.toContain('Fixed.Pass')
  })

  // Owner, 2026-11-04: an imported teacher is vouched for by the file, so she is trusted by default.
  it('trusts imported users by default, and says so', async () => {
    const credentials = fakeCredentials()
    const result = await run(readyDb(), [row()], { dryRun: false }, credentials)
    expect(result.trustState).toBe('trusted')
    expect(result.trustNote).toMatch(/reach group data/)
    expect(credentials.calls.find(c => c[0] === 'ensureTrust')[2]).toBe('trusted')
  })

  it('lands users unconfirmed only when asked', async () => {
    const credentials = fakeCredentials()
    const result = await run(readyDb(), [row()], { dryRun: false, trustState: 'unconfirmed' }, credentials)
    expect(result.trustState).toBe('unconfirmed')
    expect(credentials.calls.find(c => c[0] === 'ensureTrust')[2]).toBe('unconfirmed')
  })

  it('refuses to block anybody -- that is a decision about a named person', async () => {
    await expect(run(readyDb(), [row()], { trustState: 'blocked' })).rejects.toThrow(/not "blocked"/)
  })

  it('reports a row whose account failed instead of counting it onboarded', async () => {
    const credentials = fakeCredentials({ failAccount: 'aisha.abdalla' })
    const result = await run(readyDb(), [row()], { dryRun: false }, credentials)
    expect(result.failures).toEqual([
      { sourcedId: 'T-1', stage: 'account', code: 'USERNAME_TAKEN', message: expect.any(String) }
    ])
    expect(result.written).toBe(0)
  })

  it('places the profile from the school code', async () => {
    const db = readyDb()
    await run(db, [row()], { dryRun: false })
    const profile = db.all().find(d => d.rosterTeacher)
    expect(profile.location).toEqual({ Region: 'TZ54', District: 'TZ540112', School: 'SKMMS265' })
  })

  it('warns when the file names a different school than the code resolves to, and still imports her', async () => {
    const result = await run(readyDb(), [row({ schoolName: 'BWAGAMOYO' })])
    const found = result.report.warnings.filter(w => w.code === 'SCHOOL_NAME_MISMATCH')
    expect(found).toHaveLength(1)
    expect(found[0].message).toMatch(/"SKMMS265" is "BOPWE"/)
    expect(result.report.errors).toHaveLength(0)
    expect(result.report.warnings.map(w => w.code)).not.toContain('FIELD_NOT_IN_TEMPLATE')
  })

  it('stays quiet when the teacher\'s school name agrees', async () => {
    const result = await run(readyDb(), [row({ schoolName: 'Bopwe' })])
    expect(result.report.warnings.map(w => w.code)).not.toContain('SCHOOL_NAME_MISMATCH')
  })

  it('refuses a school the location list does not have, rather than placing by guess', async () => {
    const result = await run(readyDb(), [row({ school: 'NOPE' })])
    expect(result.report.errors.map(e => e.code)).toEqual(['SCHOOL_NOT_FOUND'])
  })
})

describe('re-importing the same file', () => {
  const imported = (over = {}) => Object.assign({
    _id: 'profile-1',
    form: { id: 'user-profile' },
    sisId: 'T-1',
    rosterTeacher: true,
    createdBy: SERVICE_ACCOUNT_ID,
    location: { Region: 'TZ54', District: 'TZ540112', School: 'SKMMS265' },
    items: [{
      inputs: [
        { name: 'name', value: 'Aisha Said Abdalla' },
        { name: 'username', value: 'aisha.abdalla' },
        { name: 'phone', value: '' },
        {
          name: 'location',
          value: [
            { level: 'Region', value: 'TZ54' },
            { level: 'District', value: 'TZ540112' },
            { level: 'School', value: 'SKMMS265' }
          ]
        }
      ]
    }]
  }, over)

  const withAccount = { 'profile-1': { username: 'aisha.abdalla', passwordHash: 'x', active: true } }

  it('names the stored profile id of a teacher the file updates', async () => {
    const result = await run(readyDb([imported()]), [row()])
    expect(result.accounts.map(a => a.profileId)).toEqual(['profile-1'])
  })

  it('settles: an unchanged teacher with a working login is already correct', async () => {
    const result = await run(readyDb([imported()]), [row()], {},
      fakeCredentials({ accountsByProfile: withAccount }))
    expect([result.report.created, result.report.updated, result.report.unchanged]).toEqual([0, 0, 1])
  })

  it('never rotates a password that already works', async () => {
    const credentials = fakeCredentials({ accountsByProfile: withAccount })
    const result = await run(readyDb([imported()]), [row()], { dryRun: false }, credentials)
    expect(credentials.calls.filter(c => c[0] === 'ensureAccount')).toEqual([])
    // Nothing to do at all, so nothing was applied and no credential exists to return.
    expect(result.report.unchanged).toBe(1)
    expect(result.issuedCredentials).toBeUndefined()
  })

  it('completes a profile that never got its account -- the safe half-state', async () => {
    const credentials = fakeCredentials()
    const result = await run(readyDb([imported()]), [row()], { dryRun: false }, credentials)
    expect(result.report.updated).toBe(1)
    expect(credentials.calls.filter(c => c[0] === 'ensureAccount')).toHaveLength(1)
  })

  it('REFUSES to rebind a login when the file names a different username', async () => {
    const result = await run(readyDb([imported()]), [row({ username: 'a.abdalla' })], {},
      fakeCredentials({ accountsByProfile: withAccount }))
    expect(result.report.errors.map(e => e.code)).toEqual(['USERNAME_WOULD_CHANGE'])
    expect(result.report.errors[0].message).toContain('aisha.abdalla')
  })

  it('updates ordinary fields and shows the diff, so a mis-mapped column is visible', async () => {
    const result = await run(readyDb([imported()]), [row({ phone: '0777' })], {},
      fakeCredentials({ accountsByProfile: withAccount }))
    expect(result.report.diffs[0].changes).toEqual([{ field: 'phone', from: '', to: '0777' }])
  })
})

describe('adopting a teacher who registered herself before any import existed', () => {
  const selfRegistered = {
    _id: 'profile-self',
    form: { id: 'user-profile' },
    createdBy: 'profile-self',
    items: [{
      inputs: [
        { name: 'name', value: 'Aisha Said Abdalla' },
        { name: 'username', value: 'aisha.abdalla' },
        { name: 'phone', value: '' },
        { name: 'location', value: [] }
      ]
    }]
  }

  const found = { profilesByUsername: { 'aisha.abdalla': selfRegistered } }

  it('adopts her on a SUPPLIED username instead of creating a second profile', async () => {
    const db = readyDb([selfRegistered])
    const result = await run(db, [row({ username: 'aisha.abdalla' })], { dryRun: false },
      fakeCredentials(Object.assign({ accountsByProfile: { 'profile-self': { username: 'aisha.abdalla', passwordHash: 'x', active: true } } }, found)))
    expect(result.report.created).toBe(0)
    expect(result.report.updated).toBe(1)
    expect(db.read('profile-self').sisId).toBe('T-1')
    expect(db.read('profile-self').rosterTeacher).toBe(true)
    expect(usernameOf(db.read('profile-self'))).toBe('aisha.abdalla')
  })

  it('will NOT adopt on a DERIVED username without permission -- that is a guess about two people', async () => {
    const result = await run(readyDb([selfRegistered]), [row()], {}, fakeCredentials(found))
    expect(result.report.unsafe.map(u => u.code)).toEqual(['ADOPTS_EXISTING_LOGIN'])
    expect(result.report.skipped).toBe(1)
    expect(result.report.created).toBe(0)
  })

  it('accepts the derived match when the operator allows unsafe rows', async () => {
    const result = await run(readyDb([selfRegistered]), [row()], { allowUnsafe: true }, fakeCredentials(found))
    expect(result.report.updated).toBe(1)
  })

  it('REFUSES to adopt a profile that already carries a different ministry id', async () => {
    // Otherwise this row's `sourcedId` is stamped over hers, and she becomes unmatchable by her own id on
    // every later run -- so the damage compounds silently. Found by prove-teacher-import.js.
    const alreadyImported = Object.assign({}, selfRegistered, { sisId: 'T-OTHER', rosterTeacher: true })
    const result = await run(readyDb([alreadyImported]), [row({ sourcedId: 'T-NEW', username: 'aisha.abdalla' })],
      {}, fakeCredentials({ profilesByUsername: { 'aisha.abdalla': alreadyImported } }))
    expect(result.report.errors.map(e => e.code)).toEqual(['SOURCED_ID_MISMATCH'])
    expect(result.report.errors[0].message).toContain('T-OTHER')
  })

  it('does not adopt a document that is not a user-profile', async () => {
    const result = await run(readyDb(), [row({ username: 'aisha.abdalla' })], {},
      fakeCredentials({ profilesByUsername: {} }))
    expect(result.report.created).toBe(1)
  })
})

describe('the template is the authority on what a profile may hold', () => {
  it('reports a column the form does not declare once, with a row count', async () => {
    const result = await run(readyDb(), [
      row({ nickname: 'Ash' }),
      row({ sourcedId: 'T-2', name: 'Juma Ali Said', nickname: 'JJ' })
    ])
    const warning = result.report.warnings.find(w => w.code === 'FIELD_NOT_IN_TEMPLATE')
    expect(warning.field).toBe('nickname')
    expect(warning.message).toContain('every row (2)')
  })

  it('writes a custom input the deployment added to its profile form, which no code names', async () => {
    const template = profileTemplate()
    template.items[0].inputs.push({ name: 'employment_number', value: '' }, { name: 'subject_specialty', value: '' })
    const db = fakeDb([
      { _id: SERVICE_ACCOUNT_ID, form: { id: 'user-profile' } },
      { _id: templateDocId('user-profile'), formId: 'user-profile', template }
    ])
    const result = await run(db, [row({ employment_number: 'EMP-9', subject_specialty: 'Kiswahili' })], { dryRun: false })
    expect(result.report.warnings.filter(w => w.code === 'FIELD_NOT_IN_TEMPLATE')).toEqual([])
    const inputs = db.all().find(doc => doc.sisId === 'T-1').items.flatMap(item => item.inputs)
    expect(inputs.find(input => input.name === 'employment_number').value).toBe('EMP-9')
    expect(inputs.find(input => input.name === 'subject_specialty').value).toBe('Kiswahili')
  })

  it('refuses to import at all without a stored user-profile template', async () => {
    const db = fakeDb([{ _id: SERVICE_ACCOUNT_ID, form: { id: 'user-profile' } }])
    await expect(run(db, [row()])).rejects.toThrow()
  })

  it('refuses to import at all without the service account', async () => {
    const db = fakeDb([{ _id: templateDocId('user-profile'), formId: 'user-profile', template: profileTemplate() }])
    await expect(run(db, [row()])).rejects.toThrow(/service account/)
  })
})

/**
 * The default: a username is a column, not a computation (derived `first.last` can collide for unrelated people).
 */
describe('by default a username comes from the file and is never invented', () => {
  const named = (over = {}) => row(Object.assign({ username: 'aisha.abdalla' }, over))
  const runDefault = (db, rows, options = {}, credentials = fakeCredentials()) => importTeachers(db, {
    rows,
    options: Object.assign({ dryRun: true, accountMode: 'create' }, options),
    locationList: LOCATION_LIST,
    groupId: GROUP,
    actor: { username: 'tester' },
    credentials,
    newPassword: () => 'Fixed.Pass'
  })

  it('refuses a row with a name but no username column', async () => {
    const result = await runDefault(readyDb(), [row()])
    expect(result.report.errors.map(e => e.code)).toEqual(['USERNAME_NOT_SUPPLIED'])
    expect(result.report.errors[0].message).toContain('will not invent')
  })

  it('uses the supplied username exactly, and never derives one alongside it', async () => {
    const result = await runDefault(readyDb(), [named({ name: 'Somebody Else Entirely' })])
    expect(result.report.errors).toEqual([])
    expect(result.accounts).toEqual([
      { sourcedId: 'T-1', username: 'aisha.abdalla', profileId: null, action: 'created' }
    ])
  })

  it('a supplied username is never unsafe when it adopts an existing login -- the operator chose it', async () => {
    const selfRegistered = { _id: 'p-self', form: { id: 'user-profile' }, items: [{ inputs: [{ name: 'username', value: 'aisha.abdalla' }] }] }
    const credentials = fakeCredentials({ profilesByUsername: { 'aisha.abdalla': selfRegistered } })
    const result = await runDefault(readyDb([selfRegistered]), [named()], {}, credentials)
    expect(result.report.unsafe).toEqual([])
    expect(result.report.updated).toBe(1)
  })

  describe('self-registration mode issues no logins at all', () => {
    it('accepts a file with no username column and creates the profile anyway', async () => {
      const result = await runDefault(readyDb(), [row()], { accountMode: 'none' })
      expect(result.report.errors).toEqual([])
      expect(result.report.created).toBe(1)
      expect(result.accounts).toEqual([
        { sourcedId: 'T-1', username: '', profileId: null, action: 'self-registers' }
      ])
    })

    it('writes the profile and the trust document but never touches the account store', async () => {
      const db = readyDb()
      const credentials = fakeCredentials()
      const result = await runDefault(db, [row()], { accountMode: 'none', dryRun: false }, credentials)
      expect(result.applied).toBe(true)
      expect(db.all().filter(d => d.rosterTeacher).length).toBe(1)
      expect(credentials.calls.map(c => c[0])).toEqual(['ensureTrust'])
      expect(result.issuedCredentials).toEqual([])
    })

    it('leaves the username input empty rather than writing a blank login', async () => {
      const db = readyDb()
      await runDefault(db, [row()], { accountMode: 'none', dryRun: false })
      expect(usernameOf(db.all().find(d => d.rosterTeacher))).toBe('')
    })

    it('says how these teachers are meant to get in, since no password is coming', async () => {
      const result = await runDefault(readyDb(), [row()], { accountMode: 'none' })
      expect(result.credentialNote).toContain('claims the profile')
    })
  })

  describe('a first password taken from a column', () => {
    const withPhone = (over = {}) => named(Object.assign({ phone: '0777123456' }, over))

    it('uses that column as the password instead of generating one', async () => {
      const credentials = fakeCredentials()
      const result = await runDefault(readyDb(), [withPhone()], { passwordFrom: 'phone', dryRun: false }, credentials)
      expect(result.issuedCredentials).toEqual([
        { sourcedId: 'T-1', username: 'aisha.abdalla', password: '0777123456' }
      ])
    })

    it('refuses a row whose password column is empty rather than issuing an unusable login', async () => {
      const result = await runDefault(readyDb(), [named()], { passwordFrom: 'phone' })
      expect(result.report.errors.map(e => e.code)).toEqual(['PASSWORD_SOURCE_MISSING'])
    })

    it('refuses a value too short to be a password', async () => {
      const result = await runDefault(readyDb(), [withPhone({ phone: '123' })], { passwordFrom: 'phone' })
      expect(result.report.errors.map(e => e.code)).toEqual(['PASSWORD_SOURCE_WEAK'])
    })

    it('warns that the file is now the credential list', async () => {
      const result = await runDefault(readyDb(), [withPhone()], { passwordFrom: 'phone' })
      expect(result.credentialNote).toContain('credential list')
    })

    it('is ignored in self-registration mode, where no password is issued by anyone', async () => {
      const result = await runDefault(readyDb(), [row()], { accountMode: 'none', passwordFrom: 'phone' })
      expect(result.passwordFrom).toBeUndefined()
      expect(result.report.errors).toEqual([])
    })
  })
})

/**
 * The default is the safe one. A mode that issues credentials must be reached deliberately -- one that is
 * on unless you turn it off is one an operator arrives at by not reading the screen.
 */
describe('issuing logins is opt-in', () => {
  const bare = (db, rows, options = {}, credentials = fakeCredentials()) => importTeachers(db, {
    rows,
    options: Object.assign({ dryRun: true }, options),
    locationList: LOCATION_LIST,
    groupId: GROUP,
    actor: { username: 'tester' },
    credentials
  })

  it('creates no accounts when nothing said to', async () => {
    const result = await bare(readyDb(), [row()])
    expect(result.accountMode).toBe('none')
    expect(result.report.errors).toEqual([])
    expect(result.accounts.map(a => a.action)).toEqual(['self-registers'])
  })

  it('touches no credential store at all on the default path', async () => {
    const credentials = fakeCredentials()
    await bare(readyDb(), [row()], { dryRun: false }, credentials)
    expect(credentials.calls.map(c => c[0])).toEqual(['ensureTrust'])
  })

  it('uses a password column that was explicitly chosen, even one called "password"', async () => {
    const result = await bare(readyDb(), [row({ username: 'a.b', password: 'phone-ish-1234' })],
      { accountMode: 'create', passwordFrom: 'password', dryRun: false })
    expect(result.report.errors).toEqual([])
    expect(result.issuedCredentials).toEqual([
      { sourcedId: 'T-1', username: 'a.b', password: 'phone-ish-1234' }
    ])
  })

  it('still refuses a password column nobody chose', async () => {
    const result = await bare(readyDb(), [row({ username: 'a.b', password: 'hunter2' })],
      { accountMode: 'create' })
    expect(result.report.errors.map(e => e.code)).toEqual(['PASSWORD_IN_FILE'])
  })

  it('never writes a password column onto the profile', async () => {
    const db = readyDb()
    await bare(db, [row({ username: 'a.b', password: 'phone-ish-1234' })],
      { accountMode: 'create', passwordFrom: 'password', dryRun: false })
    const profile = db.all().find(d => d.rosterTeacher)
    expect(JSON.stringify(profile)).not.toContain('phone-ish-1234')
  })
})

/**
 * The scope stamp: `pullOwnRecordsOnly` is derived from there being no pull-capable entry, so a `down`
 * entry would hand an imported teacher the whole school. These fail if the direction is "fixed".
 */
describe('the school is recorded on the trust document', () => {
  const trustCall = credentials => credentials.calls.find(c => c[0] === 'ensureTrust')

  it('passes the resolved school path through to the trust write', async () => {
    const credentials = fakeCredentials()
    await run(readyDb(), [row()], { dryRun: false }, credentials)
    const path = trustCall(credentials)[3].locationPath
    expect(path.map(node => node.id)).toEqual(['TZ54', 'TZ540112', 'SKMMS265'])
  })

  it('records the whole path, not just the school, so a promotion can be made at any level', async () => {
    const { scopeEntryFrom } = require('./teacher-credentials')
    const entry = scopeEntryFrom([
      { level: 'Region', id: 'TZ54', label: 'Kaskazini Pemba' },
      { level: 'School', id: 'SKMMS265', label: 'BOPWE' }
    ])
    expect(entry.path).toEqual([
      { level: 'Region', value: 'TZ54', label: 'Kaskazini Pemba' },
      { level: 'School', value: 'SKMMS265', label: 'BOPWE' }
    ])
    expect(entry.subtree).toBe(true)
  })

  it('IS UPLOAD-ONLY -- a pull-capable entry would hand every teacher the whole school', async () => {
    const { scopeEntryFrom } = require('./teacher-credentials')
    const entry = scopeEntryFrom([{ level: 'School', id: 'SKMMS265', label: 'BOPWE' }])
    expect(entry.direction).toBe('up')
    expect(['down', 'both']).not.toContain(entry.direction)
  })

  it('records nothing for a row that named no school', async () => {
    const { scopeEntryFrom } = require('./teacher-credentials')
    expect(scopeEntryFrom([])).toBe(null)
  })

  it('tells the operator the scope grants nothing', async () => {
    const result = await run(readyDb(), [row()], {})
    expect(result.scopeNote).toMatch(/grants no extra download/)
  })
})

/**
 * The heal: a profile needing no edit may still lack its trust document or scope (in a database a profile
 * diff cannot see), so "unchanged" must not be decided from the profile alone.
 */
describe('an unchanged profile whose credentials are incomplete is still healed', () => {
  const existingProfile = () => ({
    _id: 'prof-1',
    form: { id: 'user-profile' },
    rosterTeacher: true,
    sisId: 'T-1',
    location: { Region: 'TZ54', District: 'TZ540112', School: 'SKMMS265' },
    items: [{
      inputs: [
        { name: 'name', value: 'Aisha Said Abdalla' },
        { name: 'username', value: 'aisha.abdalla' },
        { name: 'phone', value: '' },
        {
          name: 'location',
          value: [
            { level: 'Region', value: 'TZ54', label: 'Kaskazini Pemba' },
            { level: 'District', value: 'TZ540112', label: 'WETE' },
            { level: 'School', value: 'SKMMS265', label: 'BOPWE' }
          ]
        }
      ]
    }]
  })

  const healRun = (credentials, options = {}) => importTeachers(readyDb([existingProfile()]), {
    rows: [row({ username: 'aisha.abdalla' })],
    options: Object.assign({ dryRun: false, accountMode: 'none' }, options),
    locationList: LOCATION_LIST,
    groupId: GROUP,
    credentials
  })

  it('stamps a scope onto a teacher whose profile needs nothing', async () => {
    const credentials = fakeCredentials({ trustByProfile: { 'prof-1': { syncTrustState: 'trusted' } } })
    const result = await healRun(credentials)
    expect(result.report.unchanged).toBe(0)
    expect(result.report.updated).toBe(1)
    expect(credentials.calls.filter(c => c[0] === 'ensureTrust')).toHaveLength(1)
  })

  it('says WHY, so an operator is not shown an unexplained "1 updated"', async () => {
    const credentials = fakeCredentials({ trustByProfile: { 'prof-1': { syncTrustState: 'trusted' } } })
    const result = await healRun(credentials)
    expect(result.report.diffs[0].changes).toEqual([{ field: 'syncScope', from: 'none', to: 'BOPWE' }])
  })

  it('does NOT rewrite the profile -- a heal must not spend a revision to change nothing', async () => {
    const db = readyDb([existingProfile()])
    await importTeachers(db, {
      rows: [row({ username: 'aisha.abdalla' })],
      options: { dryRun: false, accountMode: 'none' },
      locationList: LOCATION_LIST,
      groupId: GROUP,
      credentials: fakeCredentials({ trustByProfile: { 'prof-1': { syncTrustState: 'trusted' } } })
    })
    expect(db.read('prof-1')._rev).toBeUndefined()
  })

  it('records the heal as its own act in the audit document, not as an edit', async () => {
    const db = readyDb([existingProfile()])
    const result = await importTeachers(db, {
      rows: [row({ username: 'aisha.abdalla' })],
      options: { dryRun: false, accountMode: 'none' },
      locationList: LOCATION_LIST,
      groupId: GROUP,
      credentials: fakeCredentials({ trustByProfile: { 'prof-1': { syncTrustState: 'trusted' } } })
    })
    const audit = db.read(`roster-run:${result.importRunId}`)
    expect(audit.touched).toEqual([{ _id: 'prof-1', action: 'credentials', sisId: 'T-1' }])
  })

  it('heals a missing trust document too, not only a missing scope', async () => {
    const credentials = fakeCredentials({ trustByProfile: { 'prof-1': null } })
    const result = await healRun(credentials)
    expect(result.report.diffs[0].changes.map(c => c.field)).toEqual(['syncTrustState', 'syncScope'])
  })

  it('reports unchanged once trust and scope are both on record -- the run is idempotent', async () => {
    const result = await healRun(fakeCredentials())
    expect(result.report.unchanged).toBe(1)
    expect(result.applied).toBe(false)
  })
})

describe('active / inactive', () => {
  const teacher = db => db.all().find(doc => doc.rosterTeacher)

  it('archives a new teacher the file already says is inactive', async () => {
    const db = readyDb()

    const result = await run(db, [row({ status: 'tobedeleted' })], { dryRun: false })

    expect(result.report.created).toBe(1)
    expect(teacher(db).archive).toBe(true)
  })

  it('archives an existing teacher and shows the flip in the diff', async () => {
    const db = readyDb()
    await run(db, [row()], { dryRun: false })

    const result = await run(db, [row({ status: 'inactive' })], { dryRun: false })

    expect(teacher(db).archive).toBe(true)
    expect(result.report.diffs[0].changes).toEqual(
      expect.arrayContaining([{ field: 'status', from: 'active', to: 'tobedeleted' }]))
  })

  // The warning an operator has to read: archiving is not revoking. Asserted because a report that let
  // somebody believe a departed teacher had lost her access would be worse than no report.
  it('says out loud that archiving does NOT remove her login', async () => {
    const db = readyDb()
    await run(db, [row()], { dryRun: false })

    const result = await run(db, [row({ status: 'inactive' })], { dryRun: false })

    const warning = result.report.warnings.find(w => w.code === 'STATUS_ARCHIVED')
    expect(warning).toBeDefined()
    expect(warning.message).toMatch(/DOES NOT TAKE A LOGIN AWAY/)
  })

  it('un-archives when the file says active', async () => {
    const db = readyDb()
    await run(db, [row({ status: 'inactive' })], { dryRun: false })

    const result = await run(db, [row({ status: 'active' })], { dryRun: false })

    expect('archive' in teacher(db)).toBe(false)
    expect(result.report.warnings.some(w => w.code === 'STATUS_RESTORED')).toBe(true)
  })

  it('leaves an archived teacher archived when the file has no status column', async () => {
    const db = readyDb()
    await run(db, [row({ status: 'inactive' })], { dryRun: false })

    await run(db, [row()], { dryRun: false })

    expect(teacher(db).archive).toBe(true)
  })

  it('refuses an unknown status token rather than reading it as active', async () => {
    const result = await run(readyDb(), [row({ status: 'Retired' })])

    expect(result.report.errors.some(e => e.code === 'STATUS_UNRECOGNISED')).toBe(true)
    expect(result.report.created).toBe(0)
  })
})

/**
 * A blocked teacher the file says is active is not an unchanged row: the unblock happens in `ensureTrust`,
 * but only rows that reached `planned` are applied. Both modes are tested (create-accounts, self-registration).
 */
describe('a blocked teacher whose row says ACTIVE is carried to the apply loop', () => {
  const settledProfile = () => ({
    _id: 'prof-1',
    form: { id: 'user-profile' },
    rosterTeacher: true,
    sisId: 'T-1',
    location: { Region: 'TZ54', District: 'TZ540112', School: 'SKMMS265' },
    items: [{
      inputs: [
        { name: 'name', value: 'Aisha Said Abdalla' },
        { name: 'username', value: 'aisha.abdalla' },
        { name: 'phone', value: '' },
        {
          name: 'location',
          value: [
            { level: 'Region', value: 'TZ54', label: 'Kaskazini Pemba' },
            { level: 'District', value: 'TZ540112', label: 'WETE' },
            { level: 'School', value: 'SKMMS265', label: 'BOPWE' }
          ]
        }
      ]
    }]
  })

  // Fully settled: trust AND scope on record, so nothing else can be what carries her.
  const trustOf = state => ({
    'prof-1': { syncTrustState: state, syncScope: [{ direction: 'up', path: [{ level: 'School', value: 'SKMMS265', label: 'BOPWE' }] }] }
  })

  const importRow = (credentials, options = {}, profileOver = {}) => importTeachers(
    readyDb([Object.assign(settledProfile(), profileOver)]), {
      rows: [row({ username: 'aisha.abdalla', status: options.status })],
      options: Object.assign({ dryRun: false, accountMode: 'none' }, options),
      locationList: LOCATION_LIST,
      groupId: GROUP,
      credentials
    })

  const trustCallFor = credentials => credentials.calls.find(c => c[0] === 'ensureTrust')

  it('SELF-REGISTRATION MODE: she is not reported unchanged, and reaches ensureTrust', async () => {
    // The mode with no account at all, so `needsAccount` cannot carry her. Without the gate term this
    // test is the whole feature failing silently.
    const credentials = fakeCredentials({ trustByProfile: trustOf('blocked') })
    const result = await importRow(credentials, { accountMode: 'none', status: 'active' })
    expect(result.report.unchanged).toBe(0)
    expect(trustCallFor(credentials)).toBeDefined()
  })

  it('tells ensureTrust the row is ACTIVE, which is what lifts the block', async () => {
    const credentials = fakeCredentials({ trustByProfile: trustOf('blocked') })
    await importRow(credentials, { accountMode: 'none', status: 'active' })
    expect(trustCallFor(credentials)[3]).toMatchObject({ archived: false })
  })

  it('says WHY the row was touched, so an operator is not shown an unexplained "1 updated"', async () => {
    const credentials = fakeCredentials({ trustByProfile: trustOf('blocked') })
    const result = await importRow(credentials, { accountMode: 'none', status: 'active' })
    // Lifted to the import's trust state, which defaults to trusted (owner, 2026-11-04).
    expect(result.report.diffs[0].changes)
      .toContainEqual({ field: 'syncTrustState', from: 'blocked', to: 'trusted' })
  })

  // THE ADMIT CASE for the gate. A teacher who is not blocked must stay UNCHANGED -- otherwise every
  // routine re-import rewrites every row and the dry run stops meaning anything.
  it('leaves a trusted teacher reported UNCHANGED', async () => {
    const credentials = fakeCredentials({ trustByProfile: trustOf('trusted') })
    const result = await importRow(credentials, { accountMode: 'none', status: 'active' })
    expect(result.report.unchanged).toBe(1)
    expect(trustCallFor(credentials)).toBeUndefined()
  })

  it('leaves an unconfirmed teacher UNCHANGED when the import itself lands users unconfirmed', async () => {
    const credentials = fakeCredentials({ trustByProfile: trustOf('unconfirmed') })
    const result = await importRow(credentials, { accountMode: 'none', status: 'active', trustState: 'unconfirmed' })
    expect(result.report.unchanged).toBe(1)
  })

  // Owner, 2026-11-04: "a locked or blocked or inactive that is imported as Active is trusted and active".
  it.each([['unconfirmed'], ['locked']])('carries a %s teacher the file says is active, and says why', async (state) => {
    const credentials = fakeCredentials({ trustByProfile: trustOf(state) })
    const result = await importRow(credentials, { accountMode: 'none', status: 'active' })
    expect(result.report.unchanged).toBe(0)
    expect(trustCallFor(credentials)[3]).toMatchObject({ archived: false })
    expect(result.report.diffs[0].changes)
      .toContainEqual({ field: 'syncTrustState', from: state, to: 'trusted' })
  })

  it('carries a teacher whose stored state it does not know, and names the repair', async () => {
    const credentials = fakeCredentials({ trustByProfile: trustOf('Trusted') })
    const result = await importRow(credentials, { accountMode: 'none', status: 'active', trustState: 'unconfirmed' })
    expect(result.report.unchanged).toBe(0)
    expect(trustCallFor(credentials)).toBeDefined()
    expect(result.report.diffs[0].changes)
      .toContainEqual({ field: 'syncTrustState', from: 'Trusted', to: 'unconfirmed' })
  })

  // Owner, 2026-11-19: the preview warns that a locked or blocked teacher will be let back in, next to
  // the UN-ARCHIVED warning.
  it.each([['blocked'], ['locked']])('warns in the preview that a %s teacher will be unlocked on all devices', async (state) => {
    const credentials = fakeCredentials({ trustByProfile: trustOf(state) })
    const result = await importRow(credentials, { accountMode: 'none', status: 'active', dryRun: true })
    const warning = result.report.warnings.find(w => w.code === 'TRUST_LIFTED')
    expect(warning).toBeDefined()
    expect(warning.message).toMatch(/UNLOCKED/)
  })

  it.each([['unconfirmed'], ['trusted']])('ADMIT: no unlock warning for a %s teacher', async (state) => {
    const credentials = fakeCredentials({ trustByProfile: trustOf(state) })
    const result = await importRow(credentials, { accountMode: 'none', status: 'active', dryRun: true })
    expect(result.report.warnings.some(w => w.code === 'TRUST_LIFTED')).toBe(false)
  })

  it('does NOT carry a blocked teacher the file says is ARCHIVED', async () => {
    // She is departing, not returning. The departure act blocks her a moment later; carrying her here
    // would be the two halves fighting over one document.
    const credentials = fakeCredentials({ trustByProfile: trustOf('blocked') })
    const result = await importRow(credentials, { accountMode: 'none', status: 'tobedeleted' },
      { archive: true })
    expect(result.report.unchanged).toBe(1)
  })

  it('CREATE-ACCOUNTS MODE: reaches ensureTrust with the row status too', async () => {
    // Here her disabled account would have carried her anyway; the point is that the status still gets
    // through, so the block is lifted rather than merely surviving the trip.
    const credentials = fakeCredentials({
      trustByProfile: trustOf('blocked'),
      accountsByProfile: { 'prof-1': { username: 'aisha.abdalla', passwordHash: 'x', active: false } }
    })
    await importRow(credentials, { accountMode: 'create', usernameSource: 'derive', status: 'active' })
    expect(trustCallFor(credentials)[3]).toMatchObject({ archived: false })
  })

  // `archive` is to be dropped (owner, 2026-11-09), and the editor's Archive button already sets only
  // `archived`. A file with NO status column must read either flag as archived -- otherwise it lifts the
  // block of a teacher somebody archived by hand.
  const importNoStatus = (credentials, profileOver, rowOver = {}, dryRun = false) => importTeachers(
    readyDb([Object.assign(settledProfile(), profileOver)]), {
      rows: [row(Object.assign({ username: 'aisha.abdalla' }, rowOver))],
      options: { dryRun, accountMode: 'none' },
      locationList: LOCATION_LIST,
      groupId: GROUP,
      credentials
    })

  it.each([
    ['both flags', { archive: true, archived: true }],
    ['only archived (editor Archive button)', { archived: true }]
  ])('does NOT lift the block of an archived teacher (%s) when the file has no status column', async (label, flags) => {
    const credentials = fakeCredentials({ trustByProfile: trustOf('blocked') })
    const result = await importNoStatus(credentials, flags)
    expect(result.report.unchanged).toBe(1)
    expect(trustCallFor(credentials)).toBeUndefined()
  })

  it('ADMIT: an un-archived blocked teacher with no status column is still carried', async () => {
    const credentials = fakeCredentials({ trustByProfile: trustOf('blocked') })
    await importNoStatus(credentials, {})
    expect(trustCallFor(credentials)[3]).toMatchObject({ archived: false })
  })

  it.each([
    ['both flags', { archive: true, archived: true }],
    ['only archived', { archived: true }]
  ])('names an archived teacher (%s) for the departure act when her row changes', async (label, flags) => {
    const credentials = fakeCredentials({ trustByProfile: trustOf('trusted') })
    const result = await importNoStatus(credentials, flags, { name: 'Aisha Said Abdallah' }, true)
    // The field `after-import.js` reads -- not "wherever it happens to be".
    expect(result.deactivatedProfileIds).toEqual(['prof-1'])
  })
})

/**
 * Pins the default behaviour: a one-row-per-person file imported with the defaults must behave exactly like this.
 */
describe("today's import, pinned before the multi-school change", () => {
  const apply = (db, credentials) => importTeachers(db, {
    rows: [row({ username: 'aisha.abdalla' })],
    options: { dryRun: false, accountMode: 'none' },
    locationList: LOCATION_LIST,
    groupId: GROUP,
    credentials
  })

  it('one row, new teacher: created 1, ensureTrust once with trusted and a path ending at the school', async () => {
    const credentials = fakeCredentials({ trustByProfile: {} })
    const result = await apply(readyDb(), credentials)
    expect(result.report.created).toBe(1)
    const trustCalls = credentials.calls.filter(c => c[0] === 'ensureTrust')
    expect(trustCalls).toHaveLength(1)
    expect(trustCalls[0][2]).toBe('trusted')
    const path = trustCalls[0][3].locationPath
    expect(path[path.length - 1].id).toBe('SKMMS265')
  })

  it("same file again, 'up' scope at the same school: unchanged, no profile put, no syncScope change", async () => {
    const db = readyDb()
    await apply(db, fakeCredentials({ trustByProfile: {} }))
    const profile = db.all().find(doc => doc.rosterTeacher)
    const revBefore = profile._rev
    const result = await apply(db, fakeCredentials())
    expect([result.report.created, result.report.updated, result.report.unchanged]).toEqual([0, 0, 1])
    expect(db.read(profile._id)._rev).toBe(revBefore)
    expect(result.report.diffs.flatMap(d => d.changes || []).filter(c => c.field === 'syncScope')).toEqual([])
  })
})

/**
 * Plan Task 4 (2026-11-09): one person per sourcedId, the Sync options, and the preview lines. A person may
 * come as several rows -- one per school -- and is planned once, with every school, by the scope rule
 * (teacher-scope.js) the apply step also uses.
 */
describe('several rows for one person, and the Sync options', () => {
  const aisha = (over = {}) => row(Object.assign({ username: 'aisha.abdalla' }, over))
  const importMulti = (db, rows, options = {}, credentials = fakeCredentials({ trustByProfile: {} })) => importTeachers(db, {
    rows,
    options: Object.assign({ dryRun: true, accountMode: 'none' }, options),
    locationList: LOCATION_LIST,
    groupId: GROUP,
    credentials
  })
  const codes = list => list.map(item => item.code)

  it('two rows, one sourcedId, two schools: one person created with both schools, no username collision', async () => {
    const credentials = fakeCredentials({ trustByProfile: {} })
    const result = await importMulti(readyListDb(), [aisha(), aisha({ school: 'SKMMS300' })], { dryRun: false }, credentials)
    expect(codes(result.report.errors)).toEqual([])
    expect(result.report.created).toBe(1)
    const trustCalls = credentials.calls.filter(c => c[0] === 'ensureTrust')
    expect(trustCalls).toHaveLength(1)
    expect(trustCalls[0][3].locationPaths.map(p => p[p.length - 1].id)).toEqual(['SKMMS265', 'SKMMS300'])
  })

  it('two rows, one sourcedId, a different phone: PERSON_ROWS_DISAGREE on both rows, nobody planned', async () => {
    const result = await importMulti(readyDb(), [aisha({ phone: '0711' }), aisha({ school: 'SKMMS300', phone: '0722' })])
    expect(result.report.errors.map(e => [e.code, e.field, e.rowIndex])).toEqual([
      ['PERSON_ROWS_DISAGREE', 'phone', 0], ['PERSON_ROWS_DISAGREE', 'phone', 1]
    ])
    expect(result.report.created).toBe(0)
  })

  it('two schools with Add locations unchecked: a warning names both, and nothing is refused', async () => {
    const result = await importMulti(readyListDb(), [aisha(), aisha({ school: 'SKMMS300' })])
    const warning = result.report.warnings.find(w => w.code === 'SEVERAL_SCHOOLS_REPLACE')
    expect(warning.message).toBe('Aisha Said Abdalla will have exactly these schools: BOPWE, KIUYU. Other schools are removed.')
    expect(result.report.errors).toEqual([])
  })

  it('ADMIT: one school, Add locations unchecked: no several-schools warning', async () => {
    const result = await importMulti(readyDb(), [aisha()])
    expect(codes(result.report.warnings)).not.toContain('SEVERAL_SCHOOLS_REPLACE')
  })

  it('one of her two rows names an unknown school: SCHOOL_NOT_FOUND, and she is not planned at all', async () => {
    const result = await importMulti(readyDb(), [aisha(), aisha({ school: 'NOPE' })])
    expect(codes(result.report.errors)).toEqual(['SCHOOL_NOT_FOUND'])
    expect(result.report.created).toBe(0)
  })

  it('refuses a Sync mode it does not know', async () => {
    await expect(importMulti(readyDb(), [aisha()], { syncMode: 'banana' })).rejects.toMatchObject({ code: 'SYNC_MODE_UNKNOWN', badRequest: true })
  })

  describe('an existing teacher', () => {
    const existing = () => ({
      _id: 'prof-1', form: { id: 'user-profile' }, rosterTeacher: true, sisId: 'T-1',
      location: { Region: 'TZ54', District: 'TZ540112', School: 'SKMMS265' },
      items: [{ inputs: [
        { name: 'name', value: 'Aisha Said Abdalla' }, { name: 'username', value: 'aisha.abdalla' }, { name: 'phone', value: '' },
        { name: 'location', value: [{ level: 'Region', value: 'TZ54' }, { level: 'District', value: 'TZ540112' }, { level: 'School', value: 'SKMMS265' }] }
      ] }]
    })
    const atBopweBoth = () => fakeCredentials({ trustByProfile: { 'prof-1': {
      syncTrustState: 'trusted',
      syncScope: [{ direction: 'both', collectedAt: true, subtree: true, path: [{ level: 'School', value: 'SKMMS265', label: 'BOPWE' }] }]
    } } })

    it("moved from a 'both' school to another, defaults: the scope diff and the re-download warning", async () => {
      const result = await importMulti(readyDb([existing()]), [aisha({ school: 'SKMMS300' })], {}, atBopweBoth())
      expect(result.report.diffs[0].changes).toContainEqual({ field: 'syncScope', from: 'BOPWE', to: 'KIUYU' })
      const warning = result.report.warnings.find(w => w.code === 'REDOWNLOAD')
      expect(warning.message).toBe('This user will re-download due to a scope change')
    })

    it('ADMIT: same school, defaults: unchanged, no re-download, no scope diff', async () => {
      const result = await importMulti(readyDb([existing()]), [aisha()], {}, atBopweBoth())
      expect(result.report.unchanged).toBe(1)
      expect(codes(result.report.warnings)).not.toContain('REDOWNLOAD')
      expect(result.report.diffs).toEqual([])
    })
  })

  it('apply hands ensureTrust the schools and both Sync options', async () => {
    const credentials = fakeCredentials({ trustByProfile: {} })
    await importMulti(readyListDb(), [aisha()], { dryRun: false, syncMode: 'location', addLocations: true }, credentials)
    const options = credentials.calls.find(c => c[0] === 'ensureTrust')[3]
    expect(options).toMatchObject({ syncMode: 'location', addLocations: true })
    expect(options.locationPaths).toHaveLength(1)
  })

  it('reads Add locations as a real true only -- the string "false" does not add', async () => {
    const credentials = fakeCredentials({ trustByProfile: {} })
    await importMulti(readyDb(), [aisha()], { dryRun: false, addLocations: 'false' }, credentials)
    expect(credentials.calls.find(c => c[0] === 'ensureTrust')[3].addLocations).toBe(false)
  })
})

/** Plan Task 5 (2026-11-09): imported people carry their schools on the profile's assigned_schools list. */
describe('the school list on the profile', () => {
  const { schoolListOf } = require('./school-list')
  const aisha = (over = {}) => row(Object.assign({ username: 'aisha.abdalla' }, over))
  const juma = (over = {}) => row(Object.assign({ sourcedId: 'T-2', name: 'Juma Ali Said', username: 'juma.said' }, over))
  const importList = (db, rows, options = {}, credentials = fakeCredentials({ trustByProfile: {} })) => importTeachers(db, {
    rows,
    options: Object.assign({ dryRun: false, accountMode: 'none' }, options),
    locationList: LOCATION_LIST,
    groupId: GROUP,
    credentials
  })
  const teacherIn = db => db.all().find(doc => doc.rosterTeacher)
  const leaves = doc => schoolListOf(doc).map(path => path[path.length - 1].value)

  it('a one-row person gets a list of one, a root-first path down to her School', async () => {
    const db = readyListDb()
    await importList(db, [aisha()])
    expect(leaves(teacherIn(db))).toEqual(['SKMMS265'])
    expect(schoolListOf(teacherIn(db))[0].map(node => node.level)).toEqual(['Region', 'District', 'School'])
  })

  it('a two-row person gets both schools, in file order', async () => {
    const db = readyListDb()
    await importList(db, [aisha(), aisha({ school: 'SKMMS300' })])
    expect(leaves(teacherIn(db))).toEqual(['SKMMS265', 'SKMMS300'])
  })

  it('ADMIT: re-importing the same file leaves her unchanged -- the list is not rewritten', async () => {
    const db = readyListDb()
    await importList(db, [aisha()])
    const revBefore = teacherIn(db)._rev
    const credentials = fakeCredentials({ trustByProfile: { [teacherIn(db)._id]: {
      syncTrustState: 'trusted',
      syncScope: [{ direction: 'up', subtree: true, collectedAt: false, path: [{ level: 'Region', value: 'TZ54', label: 'Kaskazini Pemba' }, { level: 'District', value: 'TZ540112', label: 'WETE' }, { level: 'School', value: 'SKMMS265', label: 'BOPWE' }] }]
    } } })
    const result = await importList(db, [aisha()], {}, credentials)
    expect(result.report.unchanged).toBe(1)
    expect(teacherIn(db)._rev).toBe(revBefore)
  })

  it('a moved teacher: the list changes with her school, and the diff says so', async () => {
    const db = readyListDb()
    await importList(db, [aisha()])
    const result = await importList(db, [aisha({ school: 'SKMMS300' })], { dryRun: true }, fakeCredentials())
    expect(result.report.diffs[0].changes.map(change => change.field)).toContain('assigned_schools')
  })

  it('Add locations on a form without the list: the whole import is refused before anything is planned', async () => {
    await expect(importList(readyDb(), [aisha()], { addLocations: true }))
      .rejects.toMatchObject({ code: 'SCHOOL_LIST_INPUT_MISSING', badRequest: true })
  })

  it('two schools on a form without the list: that person is refused, a one-school person is still created', async () => {
    const result = await importList(readyDb(), [aisha(), aisha({ school: 'SKMMS300' }), juma()], { dryRun: true })
    expect(result.report.errors.map(error => [error.code, error.rowIndex])).toEqual([
      ['SCHOOL_LIST_INPUT_MISSING', 0], ['SCHOOL_LIST_INPUT_MISSING', 1]
    ])
    expect(result.report.created).toBe(1)
  })

  it('ADMIT: a one-school person on a form without the list imports exactly as today, no list written', async () => {
    const db = readyDb()
    const result = await importList(db, [aisha()])
    expect(result.report.errors).toEqual([])
    expect(teacherIn(db).items[0].inputs.some(input => String(input.name).startsWith('assigned_schools'))).toBe(false)
  })
})

/** Plan Task 9 (2026-11-09): the preview warns about form sync settings that leak records. */
describe('form sync warnings in the teacher preview', () => {
  it('appear in the dry-run report, once, and refuse nothing', async () => {
    const result = await importTeachers(readyDb(), {
      rows: [row({ username: 'aisha.abdalla' }), row({ sourcedId: 'T-2', name: 'Juma Ali Said', username: 'juma.said' })],
      options: { dryRun: true, accountMode: 'none', syncMode: 'location' },
      locationList: LOCATION_LIST,
      groupId: GROUP,
      credentials: fakeCredentials({ trustByProfile: {} }),
      formsInfo: [
        { id: 'user-profile', couchdbSyncSettings: { pull: true } },
        { id: 'observation', title: 'Classroom observation', couchdbSyncSettings: { pull: true, filterByLocation: false } }
      ]
    })
    expect(result.report.warnings.filter(w => ['PROFILE_DOWNLOAD_ON', 'FORM_DOWNLOADS_GROUP_WIDE'].includes(w.code)).map(w => w.code))
      .toEqual(['PROFILE_DOWNLOAD_ON'])
    expect(result.report.errors).toEqual([])
    expect(result.report.created).toBe(2)
  })
})

describe('a profile saved before the form had the school list (review 2026-11-09, I-2)', () => {
  const { schoolListOf } = require('./school-list')
  const old = () => ({
    _id: 'prof-old', form: { id: 'user-profile' }, rosterTeacher: true, sisId: 'T-1',
    location: { Region: 'TZ54', District: 'TZ540112', School: 'SKMMS265' },
    items: [{ inputs: [
      { name: 'name', value: 'Aisha Said Abdalla' }, { name: 'username', value: 'aisha.abdalla' }, { name: 'phone', value: '' },
      { name: 'location', value: [{ level: 'Region', value: 'TZ54' }, { level: 'District', value: 'TZ540112' }, { level: 'School', value: 'SKMMS265' }] }
    ] }]
  })
  const scoped = fakeCredentials({ trustByProfile: { 'prof-old': {
    syncTrustState: 'trusted',
    syncScope: [{ direction: 'up', subtree: true, collectedAt: false, path: [{ level: 'Region', value: 'TZ54', label: 'Kaskazini Pemba' }, { level: 'District', value: 'TZ540112', label: 'WETE' }, { level: 'School', value: 'SKMMS265', label: 'BOPWE' }] }]
  } } })
  const run1 = (db) => importTeachers(db, {
    rows: [row({ username: 'aisha.abdalla' })], options: { dryRun: false, accountMode: 'none' },
    locationList: LOCATION_LIST, groupId: GROUP, credentials: scoped
  })

  it('gets her list on the first run, and the second run finds her unchanged', async () => {
    const db = readyListDb([old()])
    const first = await run1(db)
    expect(first.report.updated).toBe(1)
    expect(schoolListOf(db.read('prof-old')).map(path => path[path.length - 1].value)).toEqual(['SKMMS265'])
    const second = await run1(db)
    expect(second.report.unchanged).toBe(1)
  })
})

/**
 * Finding 91. A teacher whose row moves her to another school stayed a declared teacher on every class at
 * the old one, so the next recompute put the old school's children straight back on her tablet. A school
 * move takes her off the classes at the school she LEFT -- and only those.
 */
describe('a teacher moved to another school leaves the classes at the old one (finding 91)', () => {
  const movedRow = (over = {}) => row(Object.assign({ username: 'aisha.abdalla', school: 'SKMMS300' }, over))
  const existing = () => ({
    _id: 'prof-1', form: { id: 'user-profile' }, rosterTeacher: true, sisId: 'T-1',
    location: { Region: 'TZ54', District: 'TZ540112', School: 'SKMMS265' },
    items: [{ inputs: [
      { name: 'name', value: 'Aisha Said Abdalla' }, { name: 'username', value: 'aisha.abdalla' }, { name: 'phone', value: '' },
      { name: 'location', value: [{ level: 'Region', value: 'TZ54' }, { level: 'District', value: 'TZ540112' }, { level: 'School', value: 'SKMMS265' }] }
    ] }]
  })
  const klass = (id, school, teachers = ['prof-1', 'prof-2']) => ({
    _id: id, rosterClass: true, teacherProfileIds: teachers.slice(), accessUserIds: teachers.slice(),
    location: { Region: 'TZ54', District: 'TZ540112', School: school },
    items: [{ inputs: [{ name: 'class_name', value: `Class ${id}` }] }]
  })
  const go = (db, rows, options = {}) => importTeachers(db, {
    rows,
    options: Object.assign({ dryRun: false, accountMode: 'none' }, options),
    locationList: LOCATION_LIST, groupId: GROUP, actor: { username: 'tester' },
    credentials: fakeCredentials(), newPassword: () => 'Fixed.Pass'
  })
  const leaving = result => result.report.warnings.filter(w => w.code === 'LEAVES_OLD_SCHOOL_CLASSES')

  it('a move takes her off the old school\'s class, keeps her co-teacher, and asks for the wide reconcile', async () => {
    const db = readyDb([existing(), klass('c-old', 'SKMMS265')])
    const result = await go(db, [movedRow()])
    expect(db.read('c-old').teacherProfileIds).toEqual(['prof-2'])
    expect(db.read('c-old').accessUserIds).toEqual(['prof-2'])
    expect(leaving(result)).toHaveLength(1)
    expect(leaving(result)[0].message).toContain('Class c-old')
    expect(result.teacherChanges.total).toBe(1)
  })

  it('the dry run names the classes and writes nothing', async () => {
    const db = readyDb([existing(), klass('c-old', 'SKMMS265')])
    const result = await go(db, [movedRow()], { dryRun: true })
    expect(leaving(result)).toHaveLength(1)
    expect(db.read('c-old').teacherProfileIds).toEqual(['prof-1', 'prof-2'])
  })

  it('ADMIT: a class at her NEW school keeps her', async () => {
    const db = readyDb([existing(), klass('c-new', 'SKMMS300')])
    await go(db, [movedRow()])
    expect(db.read('c-new').teacherProfileIds).toEqual(['prof-1', 'prof-2'])
  })

  it('ADMIT: a class at a school that was never hers is not touched', async () => {
    const db = readyDb([existing(), klass('c-other', 'SKMMS999')])
    const result = await go(db, [movedRow()])
    expect(db.read('c-other').teacherProfileIds).toEqual(['prof-1', 'prof-2'])
    expect(leaving(result)).toHaveLength(0)
  })

  it('ADMIT: re-importing her at the same school leaves her classes alone', async () => {
    const db = readyDb([existing(), klass('c-old', 'SKMMS265')])
    const result = await go(db, [movedRow({ school: 'SKMMS265' })])
    expect(db.read('c-old').teacherProfileIds).toEqual(['prof-1', 'prof-2'])
    expect(leaving(result)).toHaveLength(0)
  })

  it('ADMIT: Add locations is not a move -- the old school\'s classes stay', async () => {
    const db = readyListDb([existing(), klass('c-old', 'SKMMS265')])
    await go(db, [movedRow()], { addLocations: true })
    expect(db.read('c-old').teacherProfileIds).toEqual(['prof-1', 'prof-2'])
  })
})
