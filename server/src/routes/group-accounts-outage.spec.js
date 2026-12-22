/**
 * The per-group account store: an unreadable store is not an empty one. Only a 404 means missing;
 * anything else is 503 `accounts_read_failed`. A bcrypt exception is not "a different password",
 * and a rename whose old-row remove fails stops instead of leaving two live logins.
 */
const dbs = new Map()
let mockFaults = []

function mockTakeFault (op, id) {
  const f = mockFaults.find(x => x.op === op && (x.id === id || x.id === '*') && x.times !== 0)
  if (!f) return null
  if (typeof f.times === 'number') f.times--
  return Object.assign(new Error('couch unavailable'), { status: f.status || 500 })
}

class FakeDb {
  constructor (url) {
    this.name = String(url).split('/').pop()
    if (!dbs.has(this.name)) { dbs.set(this.name, new Map()) }
    this.store = dbs.get(this.name)
  }
  async get (id) {
    const f = mockTakeFault('get', id); if (f) throw f
    if (!this.store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
    return JSON.parse(JSON.stringify(this.store.get(id)))
  }
  async put (doc) {
    const f = mockTakeFault('put', doc._id); if (f) throw f
    this.store.set(doc._id, JSON.parse(JSON.stringify(doc)))
    return { ok: true }
  }
  async remove (doc) {
    const f = mockTakeFault('remove', doc._id); if (f) throw f
    this.store.delete(doc._id); return { ok: true }
  }
  async allDocs () {
    const f = mockTakeFault('allDocs', '*'); if (f) throw f
    return { rows: Array.from(this.store.values()).map(doc => ({ id: doc._id, doc: JSON.parse(JSON.stringify(doc)) })) }
  }
}

jest.mock('pouchdb', () => function (url) { return new (require('./__fake-accounts-db.js'))(url) })
jest.mock('./__fake-accounts-db.js', () => FakeDb, { virtual: true })
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('tangy-log', () => ({ log: { info: jest.fn(), warn: jest.fn(), error: jest.fn() } }))

const bcrypt = require('bcryptjs')
const { log } = require('tangy-log')
const accounts = require('./group-accounts.js')

const GROUP = 'group-test'
const STORE = `${GROUP}-accounts`
const fail = (op, id, times = 1, status = 500) => mockFaults.push({ op, id, times, status })
const store = () => dbs.get(STORE) || new Map()

function seed (fields) {
  const doc = Object.assign({ _id: `account:${fields.username}`, type: 'tablet-account', role: 'tablet-user', active: true, mustChangePassword: false, createdAt: 1 }, fields)
  if (!dbs.has(STORE)) dbs.set(STORE, new Map())
  dbs.get(STORE).set(doc._id, doc)
  return doc
}

async function call (handler, params, body, query) {
  let status = 200
  let payload
  const res = { status (c) { status = c; return this }, send (b) { payload = b; return this } }
  await handler({ params: Object.assign({ groupId: GROUP }, params), body: body || {}, query: query || {} }, res)
  return { status, payload }
}

let HASH
beforeAll(async () => { HASH = await bcrypt.hash('Jane#Pass2026', 4) })
beforeEach(() => { dbs.clear(); mockFaults = []; jest.clearAllMocks(); jest.restoreAllMocks() })

describe('readers: only a 404 is "missing"', () => {
  it('ADMIT: reads an account by name and by profile; absent reads as null / []', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH })
    expect((await accounts.readAccountByUsername(GROUP, 'jane')).userProfileId).toBe('p-jane')
    expect(await accounts.readAccountByUsername(GROUP, 'nobody')).toBeNull()
    expect((await accounts.readAccountsByProfile(GROUP, 'p-jane')).length).toBe(1)
    expect(await accounts.readAccountsByProfile(GROUP, 'p-x')).toEqual([])
  })

  it('a failed get by name throws 503 accounts_read_failed, not null', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH })
    fail('get', 'account:jane')
    await expect(accounts.readAccountByUsername(GROUP, 'jane')).rejects.toMatchObject({ status: 503, code: 'accounts_read_failed' })
  })

  it('a failed scan throws 503 accounts_read_failed, not []', async () => {
    fail('allDocs', '*')
    await expect(accounts.readAccountsByProfile(GROUP, 'p-jane')).rejects.toMatchObject({ status: 503, code: 'accounts_read_failed' })
  })

  it('a missing store (404 on the scan) is still an empty list', async () => {
    fail('allDocs', '*', 1, 404)
    expect(await accounts.readAccountsByProfile(GROUP, 'p-jane')).toEqual([])
  })
})

describe('provisionConsentedAccount: an unreadable name is not a free name', () => {
  it('ADMIT: a name another profile holds is refused as username_taken', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH })
    const r = await accounts.provisionConsentedAccount(GROUP, 'p-other', 'jane', 'Other#Pass2026')
    expect(r).toMatchObject({ ok: false, reason: 'username_taken' })
  })

  it('a failed read leaves her account untouched and answers accounts_read_failed', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH })
    fail('get', 'account:jane')
    const r = await accounts.provisionConsentedAccount(GROUP, 'p-other', 'jane', 'Other#Pass2026')
    expect(r).toMatchObject({ ok: false, reason: 'accounts_read_failed' })
    expect(store().get('account:jane').userProfileId).toBe('p-jane')
    expect(store().get('account:jane').passwordHash).toBe(HASH)
  })

  it('a bcrypt exception does not rotate a temp password it never checked', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH, mustChangePassword: true })
    jest.spyOn(bcrypt, 'compare').mockRejectedValueOnce(new Error('Invalid salt'))
    const r = await accounts.provisionConsentedAccount(GROUP, 'p-jane', 'jane', 'Brand#New2026', undefined, { mayRotateTempPassword: true })
    expect(r).toMatchObject({ ok: false, reason: 'password_check_failed' })
    expect(store().get('account:jane').passwordHash).toBe(HASH)
    expect(store().get('account:jane').mustChangePassword).toBe(true)
    expect(log.error).toHaveBeenCalled()
  })

  it('ADMIT: a temp password is rotated when bcrypt answers no', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH, mustChangePassword: true })
    const r = await accounts.provisionConsentedAccount(GROUP, 'p-jane', 'jane', 'Brand#New2026', undefined, { mayRotateTempPassword: true })
    expect(r).toMatchObject({ ok: true, rotated: true })
    expect(store().get('account:jane').passwordHash).not.toBe(HASH)
  })

  it('a rename whose old-row remove fails writes no second login', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', optedOut: true, active: false })
    fail('remove', 'account:jane')
    const r = await accounts.provisionConsentedAccount(GROUP, 'p-jane', 'jane2', 'Jane#Pass2026')
    expect(r).toMatchObject({ ok: false, reason: 'account_rename_failed' })
    expect(store().has('account:jane2')).toBe(false)
  })
})

describe('upsertAccount (admin)', () => {
  it('ADMIT: creates an account under a free name', async () => {
    const { status } = await call(accounts.upsertAccount, { userProfileId: 'p-new' }, { username: 'newbie', password: 'New#Pass2026' })
    expect(status).toBe(200)
    expect(store().get('account:newbie').userProfileId).toBe('p-new')
  })

  it('a failed read answers 503 and does not overwrite the holder', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH })
    fail('get', 'account:jane')
    const { status, payload } = await call(accounts.upsertAccount, { userProfileId: 'p-other' }, { username: 'jane', password: 'Other#Pass2026' })
    expect(status).toBe(503)
    expect(payload.error).toBe('accounts_read_failed')
    expect(store().get('account:jane').userProfileId).toBe('p-jane')
  })

  it('ADMIT: a rename removes the old row', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH })
    const { status } = await call(accounts.upsertAccount, { userProfileId: 'p-jane' }, { username: 'jane2', password: 'Jane#Pass2026' })
    expect(status).toBe(200)
    expect(store().has('account:jane')).toBe(false)
    expect(store().has('account:jane2')).toBe(true)
  })

  it('a rename whose remove fails answers 503 and leaves ONE login, not two', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH })
    fail('remove', 'account:jane')
    const { status, payload } = await call(accounts.upsertAccount, { userProfileId: 'p-jane' }, { username: 'jane2', password: 'Jane#Pass2026' })
    expect(status).toBe(503)
    expect(payload.error).toBe('account_rename_failed')
    expect(store().has('account:jane2')).toBe(false)
    expect(store().has('account:jane')).toBe(true)
  })
})

describe('admin and device routes answer an outage as 503', () => {
  it('ADMIT: getAccount / usernameAvailable / accountStatus on a readable store', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH })
    expect((await call(accounts.getAccount, { userProfileId: 'p-jane' })).payload.exists).toBe(true)
    expect((await call(accounts.usernameAvailable, {}, {}, { username: 'jane' })).payload.available).toBe(false)
    expect((await call(accounts.accountStatus, {}, {}, { username: 'jane' })).payload.exists).toBe(true)
  })

  it('getAccount: 503, not exists:false', async () => {
    fail('allDocs', '*')
    expect((await call(accounts.getAccount, { userProfileId: 'p-jane' })).status).toBe(503)
  })

  it('usernameAvailable: 503, not available:true', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH })
    fail('get', 'account:jane')
    const { status, payload } = await call(accounts.usernameAvailable, {}, {}, { username: 'jane' })
    expect(status).toBe(503)
    expect(payload.available).toBeUndefined()
  })

  it('accountStatus: 503, not exists:false', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH })
    fail('get', 'account:jane')
    expect((await call(accounts.accountStatus, {}, {}, { username: 'jane' })).status).toBe(503)
  })

  it('resetAccountPassword / setAccountActive: 503, not 404 account_not_found', async () => {
    fail('allDocs', '*', 2)
    expect((await call(accounts.resetAccountPassword, { userProfileId: 'p-jane' }, {})).status).toBe(503)
    expect((await call(accounts.setAccountActive, { userProfileId: 'p-jane' }, { active: false })).status).toBe(503)
  })
})

describe('verifyAccountPassword', () => {
  it('ADMIT: the right password verifies', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH })
    expect((await accounts.verifyAccountPassword(GROUP, 'jane', 'Jane#Pass2026')).ok).toBe(true)
  })

  it('a bcrypt exception refuses AND reaches the error log', async () => {
    seed({ username: 'jane', userProfileId: 'p-jane', passwordHash: HASH })
    jest.spyOn(bcrypt, 'compare').mockRejectedValueOnce(new Error('Invalid salt'))
    expect((await accounts.verifyAccountPassword(GROUP, 'jane', 'Jane#Pass2026')).ok).toBe(false)
    expect(log.error).toHaveBeenCalled()
  })

  it('an unreadable store throws 503 rather than answering invalid_credentials', async () => {
    fail('get', 'account:jane')
    await expect(accounts.verifyAccountPassword(GROUP, 'jane', 'x')).rejects.toMatchObject({ status: 503 })
  })
})
