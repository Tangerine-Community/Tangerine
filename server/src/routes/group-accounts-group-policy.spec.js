/**
 * provisionConsentedAccount must judge a password against the group's app-config policy, not
 * `T_PASSWORD_POLICY`. Pinned on the real function, since the defect was a call site asking the wrong authority.
 */

const files = new Map()
jest.mock('fs-extra', () => ({
  readFile: async (p) => {
    const key = String(p).replace(/\\/g, '/')
    if (!files.has(key)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e }
    return files.get(key)
  }
}))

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

jest.mock('pouchdb', () => function (name) { return new (require('./__fake-db-policy.js'))(name) })
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('./__fake-db-policy.js', () => FakeDb, { virtual: true })

const { provisionConsentedAccount } = require('./group-accounts.js')

const GROUP = 'group-test-policy'
const PROFILE = 'profile-1'
const CONFIG_PATH = `/tangerine/groups/${GROUP}/client/app-config.json`
// config.sh's real string - upper + lower + digit + SYMBOL + 8 chars.
const SYMBOL_POLICY = '^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[~!@#$%^&\\*()\\-_=+<>,.;:|[\\]{}])(?=.{8,})'
const APP_CONFIG_POLICY = '(?=.*\\d)(?=.*[a-z])(?=.*[A-Z]).{8,}'

const OLD_ENV = process.env.T_PASSWORD_POLICY

describe('provisionConsentedAccount honours the GROUP password policy', () => {
  beforeEach(() => { dbs.clear(); files.clear(); process.env.T_PASSWORD_POLICY = SYMBOL_POLICY })
  afterEach(() => {
    if (OLD_ENV === undefined) delete process.env.T_PASSWORD_POLICY
    else process.env.T_PASSWORD_POLICY = OLD_ENV
  })

  it('CREATES the account for a password the group allows and the env refuses', async () => {
    files.set(CONFIG_PATH, JSON.stringify({ passwordPolicy: APP_CONFIG_POLICY }))

    const r = await provisionConsentedAccount(GROUP, PROFILE, 'Qwerty12', 'Qwerty12')

    expect(r.ok).toBe(true)
    expect(r.created).toBe(true)
    // A self-chosen password, so no force-change on the next device.
    expect(r.mustChangePassword).toBe(false)
  })

  it('still refuses a password the GROUP itself would refuse', async () => {
    files.set(CONFIG_PATH, JSON.stringify({ passwordPolicy: APP_CONFIG_POLICY }))

    const r = await provisionConsentedAccount(GROUP, PROFILE, 'Qwerty12', 'qwerty')

    expect(r.ok).toBe(false)
    expect(r.reason).toBe('password_policy')
  })

  it('falls back to the env policy for a group with no app-config on disk', async () => {
    const r = await provisionConsentedAccount(GROUP, PROFILE, 'Qwerty12', 'Qwerty12')

    expect(r.ok).toBe(false)
    expect(r.reason).toBe('password_policy')
  })

  it('accepts any non-empty password when the group turned the policy OFF', async () => {
    files.set(CONFIG_PATH, JSON.stringify({ passwordPolicy: '' }))

    expect((await provisionConsentedAccount(GROUP, PROFILE, 'Qwerty12', 'abc')).ok).toBe(true)
  })

  it('reports an empty password as password_too_short even with the policy off', async () => {
    files.set(CONFIG_PATH, JSON.stringify({ passwordPolicy: '' }))

    const r = await provisionConsentedAccount(GROUP, PROFILE, 'Qwerty12', '')

    expect(r.ok).toBe(false)
    expect(r.reason).toBe('password_too_short')
  })
})
