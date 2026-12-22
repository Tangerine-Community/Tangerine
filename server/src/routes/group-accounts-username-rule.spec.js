/**
 * The character rule for a username, driven through the real account routes.
 *
 * The rule lives in `server/src/username-policy.js` (shared with the roster import) and applies to new names only:
 * existing accounts must keep provisioning and signing in, so the admit case is asserted alongside the refusals.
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

jest.mock('pouchdb', () => function (name) { return new (require('./__fake-db-username.js'))(name) })
jest.mock('./__fake-db-username.js', () => FakeDb, { virtual: true })
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
// The group has no app-config, so the password policy falls through to the env/default. This suite
// is about names; every password below satisfies the shipped default.
jest.mock('fs-extra', () => ({
  readFile: async () => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e }
}))

const bcrypt = require('bcryptjs')
const { provisionConsentedAccount, upsertAccount, readAccountByUsername } = require('./group-accounts.js')

const GROUP = 'group-username-rule'
const PASSWORD = 'Qwerty12'

// Exactly what `accountsDb` builds (`couchUrl`). Spelling it any other way here seeds a store nothing
// reads, and every legacy-name assertion then passes for the wrong reason.
function dbName () { return require('../util/couch-url.js').couchUrl(`${GROUP}-accounts`) }

/** Put an account straight into the store, the way one that predates the rule already sits there. */
async function seedLegacyAccount (username, userProfileId) {
  const store = dbs.get(dbName()) || (dbs.set(dbName(), new Map()), dbs.get(dbName()))
  store.set(`account:${username}`, {
    _id: `account:${username}`,
    type: 'tablet-account',
    username,
    userProfileId,
    role: 'tablet-user',
    // A REAL hash of the password used below. The adopt path compares it, and a placeholder would
    // make the legacy user read as a password mismatch instead of the clean adoption being asserted.
    passwordHash: await bcrypt.hash(PASSWORD, 4),
    mustChangePassword: false,
    active: true
  })
}

function res () {
  const out = { statusCode: 200, body: null }
  return {
    out,
    status (code) { out.statusCode = code; return this },
    send (body) { out.body = body; return this }
  }
}

beforeEach(() => {
  dbs.clear()
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:pass@couchdb:5984/'
})

describe('provisionConsentedAccount — a NEW name has to satisfy the rule', () => {

  // ADMIT FIRST.
  it('creates the account for an ordinary name', async () => {
    const result = await provisionConsentedAccount(GROUP, 'p-1', 'janedoe', PASSWORD)

    expect(result.ok).toBe(true)
    expect(result.created).toBe(true)
    expect(result.username).toBe('janedoe')
  })

  // A typed space is keyed underscored and SHOWN as typed — see group-accounts-username-collapse.spec.js
  // for the pair in full. Asserted here too because this suite is what a change to the rule runs first.
  it('accepts a name typed with a space, keys it underscored and shows it back as typed', async () => {
    const result = await provisionConsentedAccount(GROUP, 'p-2', 'Jane Doe', PASSWORD)

    expect(result.ok).toBe(true)
    expect(result.username).toBe('Jane Doe')
    expect(await readAccountByUsername(GROUP, 'jane_doe')).toBeTruthy()
    expect(await readAccountByUsername(GROUP, 'Jane Doe')).toBeTruthy()
  })

  it('accepts the dotted name the roster import derives', async () => {
    expect((await provisionConsentedAccount(GROUP, 'p-3', 'jose.pena', PASSWORD)).ok).toBe(true)
  })

  it('accepts the suffixed name the tablet suggests after a username clash', async () => {
    expect((await provisionConsentedAccount(GROUP, 'p-4', 'janedoe_01', PASSWORD)).ok).toBe(true)
  })

  it.each([
    ['jane@doe.com'],
    ['jane/doe'],
    ['../etc'],
    ['<script>'],
    ['ab'],
    ['.jane']
  ])('refuses %s and writes nothing', async (username) => {
    const result = await provisionConsentedAccount(GROUP, 'p-bad', username, PASSWORD)

    expect(result.ok).toBe(false)
    expect(result.reason).toBe('username_invalid')
    expect(dbs.get(dbName()) === undefined || dbs.get(dbName()).size === 0).toBe(true)
  })
})

describe('provisionConsentedAccount — a name already in the field is never re-judged', () => {

  it('still resolves an account whose stored name the rule would now refuse', async () => {
    // This is the whole risk of the change: `provisionConsentedAccount` runs at EVERY login, so a
    // rule applied to the name unconditionally would lock this user out permanently, with no move
    // available to her or an admin — the exact shape of finding 59.
    await seedLegacyAccount('jane doe', 'p-legacy')

    const result = await provisionConsentedAccount(GROUP, 'p-legacy', 'jane doe', PASSWORD)

    expect(result.ok).not.toBe(false)
    expect(result.reason).toBeUndefined()
  })

  it('does not mint a SECOND account beside a legacy one whose name held a space', async () => {
    await seedLegacyAccount('jane doe', 'p-legacy')

    await provisionConsentedAccount(GROUP, 'p-legacy', 'jane doe', PASSWORD)

    const ids = Array.from(dbs.get(dbName()).keys())
    expect(ids).toEqual(['account:jane doe'])
  })

  it('still refuses to hand a legacy name to a DIFFERENT profile', async () => {
    await seedLegacyAccount('jane doe', 'p-legacy')

    const result = await provisionConsentedAccount(GROUP, 'p-other', 'jane doe', PASSWORD)

    expect(result.ok).toBe(false)
    expect(result.reason).toBe('username_taken')
  })
})

describe('upsertAccount — the admin form takes the same rule', () => {

  it('creates the account for an ordinary name', async () => {
    const r = res()
    await upsertAccount(
      { params: { groupId: GROUP, userProfileId: 'p-10' }, body: { username: 'janedoe', password: PASSWORD } },
      r
    )

    expect(r.out.statusCode).toBe(200)
    expect(r.out.body.username).toBe('janedoe')
  })

  it('underscores a typed space rather than refusing it', async () => {
    const r = res()
    await upsertAccount(
      { params: { groupId: GROUP, userProfileId: 'p-11' }, body: { username: 'Jane Doe', password: PASSWORD } },
      r
    )

    expect(r.out.statusCode).toBe(200)
    // Keyed underscored, shown as the admin typed it.
    expect(r.out.body.username).toBe('Jane Doe')
    expect(await readAccountByUsername(GROUP, 'jane_doe')).toBeTruthy()
  })

  it('answers 400 username_invalid for a name the store should not hold', async () => {
    const r = res()
    await upsertAccount(
      { params: { groupId: GROUP, userProfileId: 'p-12' }, body: { username: 'jane@doe.com', password: PASSWORD } },
      r
    )

    expect(r.out.statusCode).toBe(400)
    expect(r.out.body.error).toBe('username_invalid')
  })

  it('still answers username_required for nothing at all, which is a different message', async () => {
    const r = res()
    await upsertAccount(
      { params: { groupId: GROUP, userProfileId: 'p-13' }, body: { username: '   ', password: PASSWORD } },
      r
    )

    expect(r.out.statusCode).toBe(400)
    expect(r.out.body.error).toBe('username_required')
  })
})
