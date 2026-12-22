const {
  USERNAME_PATTERN, PASSWORD_ALPHABET, normalizeUsername, deriveUsername, generatePassword,
  usernameOf, buildTeacherProfile, diffTeacherProfile, applyToExistingProfile
} = require('./teacher-identity')
const { normalizeUsername: accountStoreNormalize } = require('../../../routes/group-accounts.js')

const template = () => ({
  form: { id: 'user-profile' },
  collection: 'TangyFormResponse',
  items: [{
    inputs: [
      { name: 'name', value: '' },
      { name: 'username', value: '' },
      { name: 'phone', value: '' },
      { name: 'location', value: [] },
      { name: 'role', value: [{ name: 'teacher', value: '' }, { name: 'head', value: '' }] }
    ]
  }]
})

const PATH = [
  { level: 'Region', id: 'TZ54', label: 'Kaskazini Pemba' },
  { level: 'School', id: 'SKMMS265', label: 'BOPWE' }
]

const build = (over = {}) => buildTeacherProfile(Object.assign({
  template: template(),
  fields: { name: 'Aisha Said Abdalla' },
  sisId: 'T-1',
  username: 'aisha.abdalla',
  createdBy: 'roster-import-service-account',
  groupId: 'group-abc',
  locationPath: PATH,
  now: 1700000000000,
  newId: () => 'new-profile-id'
}, over))

describe('username normalisation', () => {
  it('agrees with the account store, or the import checks one name and writes another', () => {
    for (const raw of ['  Aisha.Abdalla ', 'ALI_2', 'j.said', '']) {
      expect(normalizeUsername(raw)).toBe(accountStoreNormalize(raw))
    }
  })
})

describe('deriveUsername', () => {
  it('prefers an explicit column -- the one case where somebody decided', () => {
    expect(deriveUsername({ username: ' J.Said ', name: 'Aisha Abdalla' }))
      .toEqual({ username: 'j.said', derived: false })
  })

  it('joins the first and last word, dropping the patronymic in the middle', () => {
    expect(deriveUsername({ name: 'AISHA SAID ABDALLA' }))
      .toEqual({ username: 'aisha.abdalla', derived: true })
  })

  it('strips accents rather than emitting a username nobody can type', () => {
    expect(deriveUsername({ name: 'José Peña' }).username).toBe('jose.pena')
  })

  it('returns empty rather than guessing when there is no name at all', () => {
    expect(deriveUsername({}).username).toBe('')
  })

  it('derives something the pattern accepts, for ordinary names', () => {
    expect(USERNAME_PATTERN.test(deriveUsername({ name: 'Aisha Abdalla' }).username)).toBe(true)
  })
})

describe('generatePassword', () => {
  it('avoids characters no font distinguishes -- it is read aloud and typed on a tablet', () => {
    expect(PASSWORD_ALPHABET).not.toMatch(/[0O1lI5S]/)
    for (let i = 0; i < 200; i++) expect(generatePassword()).not.toMatch(/[0O1lI5S]/)
  })

  it('is the requested length and drawn only from the alphabet', () => {
    const password = generatePassword(10)
    expect(password).toHaveLength(10)
    for (const character of password) expect(PASSWORD_ALPHABET).toContain(character)
  })

  it('does not repeat itself', () => {
    const seen = new Set(Array.from({ length: 200 }, () => generatePassword()))
    expect(seen.size).toBe(200)
  })
})

describe('buildTeacherProfile', () => {
  it('writes the username onto the profile, so the tablet can show what to type', () => {
    expect(usernameOf(build().doc)).toBe('aisha.abdalla')
  })

  it('attributes the record to the SERVICE ACCOUNT, never to the new teacher', () => {
    const { doc } = build()
    expect(doc.createdBy).toBe('roster-import-service-account')
    expect(doc.createdBy).not.toBe(doc._id)
  })

  it('is NOT roster-owned -- the guard would refuse the writes a profile exists for', () => {
    expect(build().doc.rosterOwned).toBeUndefined()
  })

  it('carries no accessUserIds: a profile reaches its owner by being their profile', () => {
    expect(build().doc.accessUserIds).toBeUndefined()
  })

  it('writes the place to BOTH halves -- the map sync routes on and the input forms render', () => {
    const { doc } = build()
    expect(doc.location).toEqual({ Region: 'TZ54', School: 'SKMMS265' })
    expect(usernameOf(doc)).toBe('aisha.abdalla')
    const input = doc.items[0].inputs.find(i => i.name === 'location')
    expect(input.value.map(n => n.value)).toEqual(['TZ54', 'SKMMS265'])
  })

  it('refuses to build a profile with no username -- that is a person the import only claims to onboard', () => {
    expect(() => build({ username: '' })).toThrow(/username/)
  })

  it('refuses to build one it cannot attribute', () => {
    expect(() => build({ createdBy: '' })).toThrow(/createdBy/)
  })

  it('reports a field the form does not declare instead of inventing an input', () => {
    const { doc, findings } = build({ fields: { name: 'A', nickname: 'Ash' } })
    expect(findings.map(f => f.code)).toContain('FIELD_NOT_IN_TEMPLATE')
    expect(doc.items[0].inputs.map(i => i.name)).not.toContain('nickname')
  })

  it('selects an option rather than replacing the option array with a string', () => {
    const { doc } = build({ fields: { role: 'head' } })
    const role = doc.items[0].inputs.find(i => i.name === 'role')
    expect(role.value).toEqual([{ name: 'teacher', value: '' }, { name: 'head', value: 'on' }])
  })

  it('says so when the form has no username input, because nothing will show the login', () => {
    const bare = template()
    bare.items[0].inputs = bare.items[0].inputs.filter(i => i.name !== 'username')
    expect(build({ template: bare }).findings.map(f => f.code)).toContain('USERNAME_NOT_IN_TEMPLATE')
  })
})

describe('a re-import must not rename a login', () => {
  it('reports a username change as a diff so the caller can refuse it', () => {
    const existing = build().doc
    const changes = diffTeacherProfile(existing, { name: 'Aisha Said Abdalla' },
      { locationPath: PATH, template: template(), username: 'a.abdalla' })
    expect(changes).toEqual([{ field: 'username', from: 'aisha.abdalla', to: 'a.abdalla' }])
  })

  it('NEVER applies one, even if a caller asks -- the account id is keyed on the username', () => {
    const existing = build().doc
    const { doc } = applyToExistingProfile(existing, { username: 'a.abdalla' },
      { locationPath: PATH, template: template(), username: 'a.abdalla' })
    expect(usernameOf(doc)).toBe('aisha.abdalla')
  })

  it('DOES write a username onto a profile that has none -- a repair, not a rename', () => {
    const existing = build().doc
    existing.items[0].inputs.find(i => i.name === 'username').value = ''
    const { doc } = applyToExistingProfile(existing, {}, { template: template(), username: 'a.abdalla' })
    expect(usernameOf(doc)).toBe('a.abdalla')
  })

  it('settles: re-diffing what was just applied reports nothing', () => {
    const existing = build().doc
    const fields = { name: 'Aisha Said Abdalla' }
    expect(diffTeacherProfile(existing, fields, { locationPath: PATH, template: template(), username: 'aisha.abdalla' }))
      .toEqual([])
  })

  it('notices a location that was never written, rather than calling it already correct', () => {
    const existing = build({ locationPath: [] }).doc
    const changes = diffTeacherProfile(existing, {}, { locationPath: PATH, template: template(), username: 'aisha.abdalla' })
    expect(changes).toEqual([{ field: 'location', from: '(empty)', to: 'Kaskazini Pemba > BOPWE' }])
  })

  it('reports an option field a bad write stored as text, even when the text reads right', () => {
    const existing = build({ fields: { role: 'head' } }).doc
    existing.items[0].inputs.find(i => i.name === 'role').value = 'head'
    const changes = diffTeacherProfile(existing, { role: 'head' },
      { locationPath: PATH, template: template(), username: 'aisha.abdalla' })
    expect(changes).toEqual([{ field: 'role', from: 'head (stored as text, not a choice)', to: 'head' }])
  })
})
