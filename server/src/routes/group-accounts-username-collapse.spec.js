/**
 * One identity however it is spelled: `rehema d`, `rehema_d` and `Rehema D` are one account, via `accountDocId`.
 * Both spellings must admit (a collapse refusing one would lock the owner out); the document id is canonical
 * but `username` keeps the name as typed.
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

jest.mock('pouchdb', () => function (name) { return new (require('./__fake-db-collapse.js'))(name) })
jest.mock('./__fake-db-collapse.js', () => FakeDb, { virtual: true })
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('fs-extra', () => ({
  readFile: async () => { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e }
}))

const {
  provisionConsentedAccount, upsertAccount, readAccountByUsername, readAccountsByProfile,
  verifyAccountPassword, accountDocId
} = require('./group-accounts.js')

const GROUP = 'group-username-collapse'
const PASSWORD = 'Qwerty12'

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
function allAccounts () {
  return Array.from((dbs.get(dbName()) || new Map()).values()).filter(d => d.type === 'tablet-account')
}

beforeEach(() => {
  dbs.clear()
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:pass@couchdb:5984/'
})

describe('accountDocId — one id per identity', () => {

  it('collapses the space, the underscore and the capitals onto ONE id', () => {
    expect(accountDocId('rehema d')).toBe('account:rehema_d')
    expect(accountDocId('rehema_d')).toBe('account:rehema_d')
    expect(accountDocId('Rehema D')).toBe('account:rehema_d')
    expect(accountDocId('  Rehema   D  ')).toBe('account:rehema_d')
  })

  // ADMIT: a name with nothing to collapse is untouched, or every existing account moves.
  it('leaves an ordinary name exactly as it already sits in the store', () => {
    expect(accountDocId('jose.pena')).toBe('account:jose.pena')
    expect(accountDocId('janedoe_01')).toBe('account:janedoe_01')
    expect(accountDocId('sharifa.t2')).toBe('account:sharifa.t2')
  })
})

describe('the name she typed is the name she is shown', () => {

  it('stores the typed spelling on the document and the canonical one in the id', async () => {
    const result = await provisionConsentedAccount(GROUP, 'p-1', 'rehema d', PASSWORD)

    expect(result.ok).toBe(true)
    expect(result.created).toBe(true)
    // What she sees.
    expect(result.username).toBe('rehema d')
    // What uniqueness is enforced on.
    const stored = allAccounts()
    expect(stored.length).toBe(1)
    expect(stored[0]._id).toBe('account:rehema_d')
    expect(stored[0].username).toBe('rehema d')
  })

  it('keeps the admin\'s spelling too, on the same canonical id', async () => {
    const r = res()
    await upsertAccount(
      { params: { groupId: GROUP, userProfileId: 'p-2' }, body: { username: 'Jane Doe', password: PASSWORD } },
      r
    )

    expect(r.out.statusCode).toBe(200)
    expect(r.out.body.username).toBe('Jane Doe')
    expect(allAccounts().map(d => d._id)).toEqual(['account:jane_doe'])
  })
})

describe('she reaches her own account however she spells it', () => {

  beforeEach(async () => {
    expect((await provisionConsentedAccount(GROUP, 'p-1', 'rehema d', PASSWORD)).ok).toBe(true)
  })

  it.each([
    ['as typed at registration', 'rehema d'],
    ['underscored', 'rehema_d'],
    ['capitalised', 'Rehema D'],
    ['with stray whitespace', '  rehema   d '],
  ])('finds the account %s', async (_label, spelling) => {
    const account = await readAccountByUsername(GROUP, spelling)
    expect(account).toBeTruthy()
    expect(account.userProfileId).toBe('p-1')
  })

  it.each([
    ['as typed at registration', 'rehema d'],
    ['underscored', 'rehema_d'],
    ['capitalised', 'Rehema D'],
  ])('signs in %s', async (_label, spelling) => {
    const { ok, account } = await verifyAccountPassword(GROUP, spelling, PASSWORD)
    expect(ok).toBe(true)
    expect(account.userProfileId).toBe('p-1')
  })

  // ADMIT THE REFUSAL TOO: collapsing spellings must not collapse different people.
  it('does not hand her somebody else\'s account', async () => {
    expect(await readAccountByUsername(GROUP, 'rehema')).toBeFalsy()
    expect(await readAccountByUsername(GROUP, 'rehema.d')).toBeFalsy()
    expect((await verifyAccountPassword(GROUP, 'rehema d', 'WrongPass9')).ok).toBe(false)
  })
})

describe('the duplicate login cannot be minted', () => {

  it('refuses the underscored spelling to a DIFFERENT profile', async () => {
    expect((await provisionConsentedAccount(GROUP, 'p-1', 'rehema d', PASSWORD)).ok).toBe(true)

    const second = await provisionConsentedAccount(GROUP, 'p-2', 'rehema_d', PASSWORD)
    expect(second.ok).toBe(false)
    expect(second.reason).toBe('username_taken')
    expect(allAccounts().length).toBe(1)
  })

  it('leaves ONE account when the same profile registers again under the other spelling', async () => {
    expect((await provisionConsentedAccount(GROUP, 'p-1', 'rehema d', PASSWORD)).ok).toBe(true)
    expect((await provisionConsentedAccount(GROUP, 'p-1', 'rehema_d', PASSWORD)).ok).toBe(true)

    expect(allAccounts().length).toBe(1)
    expect(await readAccountsByProfile(GROUP, 'p-1')).toHaveLength(1)
  })
})
