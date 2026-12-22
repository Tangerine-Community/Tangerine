/**
 * A profile that already owns an account under a username the teacher never typed: the response always names the matched account,
 * a new password is taken but one matching the stored one leaves `mustChangePassword` alone, and `username_taken` reports the profile's own name.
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

jest.mock('pouchdb', () => function (name) { return new (require('./__fake-db.js'))(name) })
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

// The mock factory above cannot close over FakeDb (jest hoists it), so publish it on a module path.
jest.mock('./__fake-db.js', () => FakeDb, { virtual: true })

const bcrypt = require('bcryptjs')
const { provisionConsentedAccount, upsertAccount } = require('./group-accounts.js')

const mockRes = () => {
  const res = {}
  res.status = jest.fn(() => res)
  res.send = jest.fn(() => res)
  return res
}

const GROUP = 'group-test'
const ACCOUNTS = `${process.env.T_COUCHDB_ENDPOINT}/${GROUP}-accounts`
const PROFILE = 'profile-beaeaf68'

/** Seed an account doc directly, the way an admin create or a roster import leaves one. */
function seedAccount (fields) {
  const doc = Object.assign({
    _id: `account:${fields.username}`,
    type: 'tablet-account',
    role: 'tablet-user',
    active: true,
    mustChangePassword: false,
    createdAt: 1
  }, fields)
  if (!dbs.has(ACCOUNTS)) { dbs.set(ACCOUNTS, new Map()) }
  dbs.get(ACCOUNTS).set(doc._id, doc)
  return doc
}

function readAccount (username) { return dbs.get(ACCOUNTS).get(`account:${username}`) }

beforeEach(() => { dbs.clear() })

describe('provisionConsentedAccount — the account this profile already owns', () => {
  it('names the account it matched even when the username differs from the one asked for', async () => {
    seedAccount({ username: 't990001', userProfileId: PROFILE, passwordHash: await bcrypt.hash('OneTime99', 10), mustChangePassword: true })

    const result = await provisionConsentedAccount(GROUP, PROFILE, '990001', 'MyOwnPass1', undefined, { mayRotateTempPassword: true })

    expect(result.ok).toBe(true)
    expect(result.created).toBe(false)
    // The whole point: the caller can see WHICH account answered.
    expect(result.username).toBe('t990001')
    expect(result.adopted).toBe(true)
  })

  it('takes the password the user just chose instead of demanding a second entry', async () => {
    seedAccount({ username: 't990001', userProfileId: PROFILE, passwordHash: await bcrypt.hash('OneTime99', 10), mustChangePassword: true })

    const result = await provisionConsentedAccount(GROUP, PROFILE, '990001', 'MyOwnPass1', undefined, { mayRotateTempPassword: true })

    expect(result.rotated).toBe(true)
    expect(result.mustChangePassword).toBe(false)
    const stored = readAccount('t990001')
    expect(await bcrypt.compare('MyOwnPass1', stored.passwordHash)).toBe(true)
    expect(stored.mustChangePassword).toBe(false)
  })

  it('run-5 #8: an UNPROVEN caller cannot replace a temp password (upload token + profile id is not proof)', async () => {
    const tempHash = await bcrypt.hash('OneTime99', 10)
    seedAccount({ username: 't990001', userProfileId: PROFILE, passwordHash: tempHash, mustChangePassword: true })

    const result = await provisionConsentedAccount(GROUP, PROFILE, '990001', 'Attacker#Pass1')

    expect(result).toMatchObject({ ok: false, reason: 'password_mismatch' })
    const stored = readAccount('t990001')
    expect(stored.passwordHash).toBe(tempHash)
    expect(stored.mustChangePassword).toBe(true)
  })

  it('does NOT create a second account under the username the device registered with', async () => {
    seedAccount({ username: 't990001', userProfileId: PROFILE, passwordHash: await bcrypt.hash('OneTime99', 10) })

    await provisionConsentedAccount(GROUP, PROFILE, '990001', 'MyOwnPass1', undefined, { mayRotateTempPassword: true })

    expect(readAccount('990001')).toBeUndefined()
    expect(Array.from(dbs.get(ACCOUNTS).keys())).toEqual(['account:t990001'])
  })

  it('leaves an admin force-change standing when the user typed the TEMP password', async () => {
    // LOAD-BEARING. Without it, "take the password we were given" would quietly cancel every
    // admin-initiated reset: the user re-types the temp password and the flag clears itself.
    seedAccount({ username: 't990001', userProfileId: PROFILE, passwordHash: await bcrypt.hash('OneTime99', 10), mustChangePassword: true })

    const result = await provisionConsentedAccount(GROUP, PROFILE, '990001', 'OneTime99')

    expect(result.ok).toBe(true)
    expect(result.rotated).toBeUndefined()
    expect(result.mustChangePassword).toBe(true)
    expect(readAccount('t990001').mustChangePassword).toBe(true)
  })

  it('stays a no-op when the name and the password both already match', async () => {
    const seeded = seedAccount({ username: 'lachko.12', userProfileId: PROFILE, passwordHash: await bcrypt.hash('MyOwnPass1', 10) })

    const result = await provisionConsentedAccount(GROUP, PROFILE, 'lachko.12', 'MyOwnPass1')

    expect(result.ok).toBe(true)
    expect(result.adopted).toBe(false)
    // No churn: the stored hash is untouched, so no needless _rev bump on every login.
    expect(readAccount('lachko.12').passwordHash).toBe(seeded.passwordHash)
  })

  it('REFUSES a different password against a SELF-CHOSEN account — no takeover by profile claim', async () => {
    // The caller proves only that it holds the profile, not the password: a mismatched password must never rotate the hash
    // of a self-chosen account (that goes through the force-change screen, which verifies the current password).
    const seeded = seedAccount({ username: 'salma', userProfileId: PROFILE, passwordHash: await bcrypt.hash('HerRealPass1', 10), mustChangePassword: false })

    const result = await provisionConsentedAccount(GROUP, PROFILE, 'salma', 'AttackerPass1')

    expect(result.ok).toBe(false)
    expect(result.reason).toBe('password_mismatch')
    // The stored hash is untouched — her password still works, the attacker's does not.
    expect(readAccount('salma').passwordHash).toBe(seeded.passwordHash)
    expect(await bcrypt.compare('HerRealPass1', readAccount('salma').passwordHash)).toBe(true)
  })

  it('creates the account normally when the profile owns none', async () => {
    const result = await provisionConsentedAccount(GROUP, PROFILE, 'brandnew', 'MyOwnPass1')

    expect(result.ok).toBe(true)
    expect(result.created).toBe(true)
    expect(result.adopted).toBe(false)
    expect(readAccount('brandnew').mustChangePassword).toBe(false)
  })
})

describe('provisionConsentedAccount — a username owned by someone else', () => {
  it('reports this profile\'s own account name so the device can adopt it', async () => {
    seedAccount({ username: 'shared', userProfileId: 'profile-other', passwordHash: await bcrypt.hash('Whatever1', 10) })
    seedAccount({ username: 't990001', userProfileId: PROFILE, passwordHash: await bcrypt.hash('OneTime99', 10) })

    const result = await provisionConsentedAccount(GROUP, PROFILE, 'shared', 'MyOwnPass1')

    expect(result.ok).toBe(false)
    expect(result.reason).toBe('username_taken')
    expect(result.profileUsername).toBe('t990001')
  })

  it('reports no name when this profile has no account, so the caller picks a free alias', async () => {
    seedAccount({ username: 'shared', userProfileId: 'profile-other', passwordHash: await bcrypt.hash('Whatever1', 10) })

    const result = await provisionConsentedAccount(GROUP, PROFILE, 'shared', 'MyOwnPass1')

    expect(result.reason).toBe('username_taken')
    expect(result.profileUsername).toBeNull()
  })

  it('never rebinds or rewrites the other profile\'s account', async () => {
    const other = seedAccount({ username: 'shared', userProfileId: 'profile-other', passwordHash: await bcrypt.hash('Whatever1', 10) })

    await provisionConsentedAccount(GROUP, PROFILE, 'shared', 'MyOwnPass1')

    const after = readAccount('shared')
    expect(after.userProfileId).toBe('profile-other')
    expect(after.passwordHash).toBe(other.passwordHash)
  })
})

describe('password policy enforcement on the tablet-account store', () => {
  it('upsertAccount 400s a weak password and writes nothing', async () => {
    const res = mockRes()
    await upsertAccount({ params: { groupId: GROUP, userProfileId: PROFILE }, body: { username: 'newuser', password: 'weak' } }, res)
    expect(res.status).toHaveBeenCalledWith(400)
    expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ error: 'password_policy' }))
    // Rejected before the store is even touched.
    expect(dbs.has(ACCOUNTS)).toBe(false)
  })

  it('upsertAccount 400s an empty password as password_too_short', async () => {
    const res = mockRes()
    await upsertAccount({ params: { groupId: GROUP, userProfileId: PROFILE }, body: { username: 'newuser', password: '' } }, res)
    expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ error: 'password_too_short' }))
  })

  it('upsertAccount accepts a policy-compliant password', async () => {
    const res = mockRes()
    await upsertAccount({ params: { groupId: GROUP, userProfileId: PROFILE }, body: { username: 'newuser', password: 'StrongPass1' } }, res)
    expect(res.send).toHaveBeenCalledWith(expect.objectContaining({ ok: true }))
    expect(readAccount('newuser')).toBeDefined()
  })

  it('provisionConsentedAccount refuses a weak self-chosen password', async () => {
    const result = await provisionConsentedAccount(GROUP, PROFILE, 'brandnew', 'weak')
    expect(result.ok).toBe(false)
    expect(result.reason).toBe('password_policy')
  })
})

/**
 * A deactivated account is a decision: registering again must not reactivate it or rewrite its password (reactivation is an admin act).
 * An opt-out also leaves active:false but is the user's own act and reversible; only `optedOut` tells them apart.
 */
describe('provisionConsentedAccount — a deactivated account', () => {

  // ADMIT FIRST: the ordinary active account must be untouched by the new gate, or every refusal
  // test below passes on a control that refuses everybody.
  it('still provisions normally when the account is active', async () => {
    seedAccount({ username: 'lachko.12', userProfileId: PROFILE, passwordHash: await bcrypt.hash('MyOwnPass1', 10) })

    const result = await provisionConsentedAccount(GROUP, PROFILE, 'lachko.12', 'MyOwnPass1')

    expect(result.ok).toBe(true)
    expect(readAccount('lachko.12').active).toBe(true)
  })

  it('refuses to reactivate it, and never rewrites the password', async () => {
    const seeded = seedAccount({ username: 'salma', userProfileId: PROFILE, active: false, passwordHash: await bcrypt.hash('HerRealPass1', 10) })

    const result = await provisionConsentedAccount(GROUP, PROFILE, 'salma', 'AnyPassword1')

    expect(result.ok).toBe(false)
    expect(result.reason).toBe('account_deactivated')
    expect(readAccount('salma').active).toBe(false)
    expect(readAccount('salma').passwordHash).toBe(seeded.passwordHash)
  })

  it('refuses even when the deactivated account is under a name she never typed', async () => {
    // Matched by PROFILE, not by name — the roster-import rollout order, deactivated afterwards.
    seedAccount({ username: 't990001', userProfileId: PROFILE, active: false, passwordHash: await bcrypt.hash('OneTime99', 10) })

    const result = await provisionConsentedAccount(GROUP, PROFILE, 'salma', 'AnyPassword1')

    expect(result.reason).toBe('account_deactivated')
    expect(readAccount('salma')).toBeUndefined()
    expect(readAccount('t990001').active).toBe(false)
  })

  it('still reports username_taken when the deactivated account belongs to somebody else', async () => {
    // The other-profile hard stop outranks this: the answer she needs is "that name is not yours".
    seedAccount({ username: 'shared', userProfileId: 'profile-other', active: false, passwordHash: await bcrypt.hash('Whatever1', 10) })

    const result = await provisionConsentedAccount(GROUP, PROFILE, 'shared', 'MyOwnPass1')

    expect(result.reason).toBe('username_taken')
  })

  it('still lets a user who OPTED OUT opt back in', async () => {
    // Her own earlier decision, reversible by her. Only an admin deactivation is not.
    seedAccount({ username: 'salma', userProfileId: PROFILE, active: false, optedOut: true, passwordHash: await bcrypt.hash('HerRealPass1', 10) })

    const result = await provisionConsentedAccount(GROUP, PROFILE, 'salma', 'HerNewPass1')

    expect(result.ok).toBe(true)
    expect(readAccount('salma').active).toBe(true)
    expect(readAccount('salma').optedOut).toBe(false)
  })
})
