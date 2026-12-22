/**
 * A revocation must reach ALL of a profile's `tablet-account` rows (either signs her in): password reset
 * and set-active cover every row. Admit side asserted: each revocation is followed by a restore and both names sign in.
 */

const dbs = new Map()

class FakeDb {
  constructor (name) {
    this.name = name
    if (!dbs.has(name)) { dbs.set(name, new Map()) }
    this.store = dbs.get(name)
  }
  async get (id) {
    if (!this.store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
    return JSON.parse(JSON.stringify(this.store.get(id)))
  }
  async put (doc) {
    this.store.set(doc._id, JSON.parse(JSON.stringify(doc)))
    return { ok: true, id: doc._id, rev: '1-x' }
  }
  async remove (doc) { this.store.delete(doc._id); return { ok: true } }
  async allDocs () {
    return { rows: Array.from(this.store.values()).map(doc => ({ id: doc._id, doc: JSON.parse(JSON.stringify(doc)) })) }
  }
}

jest.mock('pouchdb', () => function (name) { return new (require('./__fake-db-plural.js'))(name) })
jest.mock('./__fake-db-plural.js', () => FakeDb, { virtual: true })
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('fs-extra', () => ({
  readFile: async () => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e }
}))

const {
  resetAccountPassword, setAccountActive, verifyAccountPassword, hashPassword, readAccountsByProfile
} = require('./group-accounts.js')

const GROUP = 'group-plural-revoke'
const PROFILE = 'profile-rehema'
const ROSTER_NAME = 'rehema.roster'
const CHOSEN_NAME = 'rehema.r3'
const PASSWORD = 'Qwerty12'
const NEW_PASSWORD = 'Qwerty34'

function res () {
  const out = { statusCode: 200, body: null }
  return {
    out,
    status (code) { out.statusCode = code; return this },
    send (body) { out.body = body; return this }
  }
}

// Exactly what `accountsDb` builds (`couchUrl`). Spelling it any other way here seeds a store nothing
// reads, and every legacy-name assertion then passes for the wrong reason.
function dbName () { return require('../util/couch-url.js').couchUrl(`${GROUP}-accounts`) }
function store () { return dbs.get(dbName()) || new Map() }

async function seedAccount (username, extra = {}) {
  const db = store()
  dbs.set(dbName(), db)
  db.set(`account:${username}`, Object.assign({
    _id: `account:${username}`,
    type: 'tablet-account',
    username,
    userProfileId: PROFILE,
    role: 'tablet-user',
    active: true,
    passwordHash: await hashPassword(PASSWORD),
    createdAt: 1
  }, extra))
}

/** Both rows, in id order, so an assertion can name the one it means. */
function rows () {
  return Array.from(store().values()).filter(d => d.type === 'tablet-account').sort((a, b) => a._id < b._id ? -1 : 1)
}

beforeEach(async () => {
  dbs.clear()
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:pass@couchdb:5984/'
})

describe('setAccountActive — every door bound to the profile', () => {

  it('disables BOTH accounts, so neither name signs her in', async () => {
    await seedAccount(ROSTER_NAME)
    await seedAccount(CHOSEN_NAME)
    // Precondition: both admit before the revocation, or the assertion below proves nothing.
    expect((await verifyAccountPassword(GROUP, ROSTER_NAME, PASSWORD)).ok).toBe(true)
    expect((await verifyAccountPassword(GROUP, CHOSEN_NAME, PASSWORD)).ok).toBe(true)

    const r = res()
    await setAccountActive({ params: { groupId: GROUP, userProfileId: PROFILE }, body: { active: false } }, r)
    expect(r.out.statusCode).toBe(200)

    expect((await verifyAccountPassword(GROUP, ROSTER_NAME, PASSWORD)).ok).toBe(false)
    expect((await verifyAccountPassword(GROUP, CHOSEN_NAME, PASSWORD)).ok).toBe(false)
    expect(rows().every(d => d.active === false)).toBe(true)
  })

  it('re-enables BOTH accounts, so she is not locked out of the one that was never the problem', async () => {
    await seedAccount(ROSTER_NAME, { active: false })
    await seedAccount(CHOSEN_NAME, { active: false })

    const r = res()
    await setAccountActive({ params: { groupId: GROUP, userProfileId: PROFILE }, body: { active: true } }, r)
    expect(r.out.statusCode).toBe(200)

    expect((await verifyAccountPassword(GROUP, ROSTER_NAME, PASSWORD)).ok).toBe(true)
    expect((await verifyAccountPassword(GROUP, CHOSEN_NAME, PASSWORD)).ok).toBe(true)
  })

  it('touches nothing belonging to another profile', async () => {
    await seedAccount(ROSTER_NAME)
    await seedAccount('neema.r3', { userProfileId: 'profile-neema' })

    const r = res()
    await setAccountActive({ params: { groupId: GROUP, userProfileId: PROFILE }, body: { active: false } }, r)

    expect((await verifyAccountPassword(GROUP, 'neema.r3', PASSWORD)).ok).toBe(true)
  })

  it('still 404s when the profile has no account at all', async () => {
    const r = res()
    await setAccountActive({ params: { groupId: GROUP, userProfileId: PROFILE }, body: { active: false } }, r)
    expect(r.out.statusCode).toBe(404)
    expect(r.out.body.error).toBe('account_not_found')
  })
})

describe('resetAccountPassword — every hash bound to the profile', () => {

  it('rewrites BOTH hashes, so the old password is dead on both names', async () => {
    await seedAccount(ROSTER_NAME)
    await seedAccount(CHOSEN_NAME)

    const r = res()
    await resetAccountPassword({ params: { groupId: GROUP, userProfileId: PROFILE }, body: { password: NEW_PASSWORD } }, r)
    expect(r.out.statusCode).toBe(200)

    expect((await verifyAccountPassword(GROUP, ROSTER_NAME, PASSWORD)).ok).toBe(false)
    expect((await verifyAccountPassword(GROUP, CHOSEN_NAME, PASSWORD)).ok).toBe(false)
    // The admit side: the NEW password works on both, or this is a lockout rather than a reset.
    expect((await verifyAccountPassword(GROUP, ROSTER_NAME, NEW_PASSWORD)).ok).toBe(true)
    expect((await verifyAccountPassword(GROUP, CHOSEN_NAME, NEW_PASSWORD)).ok).toBe(true)
  })

  it('forces the change on BOTH rows', async () => {
    await seedAccount(ROSTER_NAME)
    await seedAccount(CHOSEN_NAME)

    const r = res()
    await resetAccountPassword({ params: { groupId: GROUP, userProfileId: PROFILE }, body: {} }, r)

    expect(rows().every(d => d.mustChangePassword === true)).toBe(true)
    // No password supplied ⇒ the existing hashes stay and she can still sign in to set a new one.
    expect((await verifyAccountPassword(GROUP, ROSTER_NAME, PASSWORD)).ok).toBe(true)
    expect((await verifyAccountPassword(GROUP, CHOSEN_NAME, PASSWORD)).ok).toBe(true)
  })

  it('leaves another profile alone', async () => {
    await seedAccount(ROSTER_NAME)
    await seedAccount('neema.r3', { userProfileId: 'profile-neema' })

    const r = res()
    await resetAccountPassword({ params: { groupId: GROUP, userProfileId: PROFILE }, body: { password: NEW_PASSWORD } }, r)

    expect((await verifyAccountPassword(GROUP, 'neema.r3', PASSWORD)).ok).toBe(true)
    expect((await verifyAccountPassword(GROUP, 'neema.r3', NEW_PASSWORD)).ok).toBe(false)
  })

  it('refuses a password the group policy rejects, on every row', async () => {
    await seedAccount(ROSTER_NAME)
    await seedAccount(CHOSEN_NAME)

    const r = res()
    await resetAccountPassword({ params: { groupId: GROUP, userProfileId: PROFILE }, body: { password: 'a' } }, r)
    expect(r.out.statusCode).toBe(400)
    // Nothing partially applied: the old password still works on both.
    expect((await verifyAccountPassword(GROUP, ROSTER_NAME, PASSWORD)).ok).toBe(true)
    expect((await verifyAccountPassword(GROUP, CHOSEN_NAME, PASSWORD)).ok).toBe(true)
  })

  it('still 404s when the profile has no account at all', async () => {
    const r = res()
    await resetAccountPassword({ params: { groupId: GROUP, userProfileId: PROFILE }, body: { password: NEW_PASSWORD } }, r)
    expect(r.out.statusCode).toBe(404)
  })
})

describe('the single-row case is unchanged', () => {

  it('reports the one account it acted on', async () => {
    await seedAccount(CHOSEN_NAME)
    const r = res()
    await setAccountActive({ params: { groupId: GROUP, userProfileId: PROFILE }, body: { active: false } }, r)
    expect(r.out.body).toMatchObject({ ok: true, exists: true, username: CHOSEN_NAME, active: false })
    expect(await readAccountsByProfile(GROUP, PROFILE)).toHaveLength(1)
  })
})
