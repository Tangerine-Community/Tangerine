/**
 * The four writers of the shared trust document (trust, claim-consumed, registration token, sync scope) must not lose a
 * change on a 409 from a concurrent writer: they go through `mutateDoc` (re-read, re-apply, retry).
 */
const mockStores = {}
const mockHooks = { beforePut: null }
jest.mock('pouchdb', () => function FakePouch (url) {
  const name = String(url).split('/').pop()
  const store = (mockStores[name] = mockStores[name] || new Map())
  const conflict = () => Object.assign(new Error('Document update conflict.'), { status: 409, name: 'conflict' })
  const db = {
    async get (id) {
      if (!store.has(id)) throw Object.assign(new Error('missing'), { status: 404, name: 'not_found' })
      return JSON.parse(JSON.stringify(store.get(id)))
    },
    // CouchDB's rule: a put must carry the stored _rev; a create must carry none.
    async put (doc) {
      if (mockHooks.beforePut) { const f = mockHooks.beforePut; mockHooks.beforePut = null; await f(db) }
      const current = store.get(doc._id)
      if ((current && doc._rev !== current._rev) || (!current && doc._rev)) throw conflict()
      const rev = `${current ? Number(current._rev.split('-')[0]) + 1 : 1}-x`
      store.set(doc._id, { ...doc, _rev: rev })
      return { ok: true, id: doc._id, rev }
    }
  }
  return db
})
const mockWarnings = []
jest.mock('tangy-log', () => ({ log: { info () {}, warn (m) { mockWarnings.push(m) }, error () {} } }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('../reconcile-on-sync', () => ({ onSyncSession: jest.fn() }))
jest.mock('../device-credential', () => ({
  issueDeviceCredential: async () => ({}), refreshDeviceAccessToken: async () => ({}), verifyDeviceRefreshToken: async () => ({}), credentialIsForGroup: async () => true
}))
jest.mock('./group-accounts.js', () => ({
  provisionConsentedAccount: async () => ({ ok: true }), recordAccountOptOut: async () => true, readAccountConsentState: async () => ({}),
  verifyAccountPassword: async () => ({ ok: false }), changeAccountPassword: async () => ({ ok: false }), normalizeUsername: (u) => String(u || '').toLowerCase()
}))

const reconcileOnSync = require('../reconcile-on-sync')
const { writeUserTrust, writeClaimConsumed, writeUserToken, writeUserSync } = require('./device-credential-issue.js')

const GROUP = 'group-test'
const USER = 'teacher-1'
const DOC = `user-trust:${USER}`
const devices = () => mockStores[`${GROUP}-devices`]
const stored = () => devices().get(DOC)

// Another writer saves its own field between this writer's read and its put.
const raceOnce = (field, value) => {
  mockHooks.beforePut = async (db) => {
    let d
    try { d = await db.get(DOC) } catch (e) { d = { _id: DOC, type: 'user-trust', userProfileId: USER } }
    d[field] = value
    await db.put(d)
  }
}

const WRITERS = [
  ['writeUserTrust', () => writeUserTrust(GROUP, USER, 'trusted'), { syncTrustState: 'trusted' }],
  ['writeClaimConsumed', () => writeClaimConsumed(GROUP, USER, true), { claimFieldConsumed: true }],
  ['writeUserToken', () => writeUserToken(GROUP, USER, { token: 'ABC123', active: true }), { registrationToken: 'ABC123', registrationTokenActive: true }],
  ['writeUserSync', () => writeUserSync(GROUP, USER, [], true), { syncScope: [], syncCreatedByMe: true }]
]

beforeEach(() => {
  for (const k of Object.keys(mockStores)) delete mockStores[k]
  mockHooks.beforePut = null
  mockWarnings.length = 0
  reconcileOnSync.onSyncSession.mockClear()
})

describe.each(WRITERS)('%s', (name, write, expected) => {
  it('creates the trust document when there is none (admit)', async () => {
    await write()
    expect(stored()).toMatchObject({ _id: DOC, type: 'user-trust', userProfileId: USER, ...expected })
  })

  it('updates an existing document and keeps the other writers\' fields', async () => {
    devices() || (mockStores[`${GROUP}-devices`] = new Map())
    devices().set(DOC, { _id: DOC, _rev: '1-x', type: 'user-trust', userProfileId: USER, other: 'kept' })
    await write()
    expect(stored()).toMatchObject({ other: 'kept', ...expected })
  })

  it('a concurrent save by another writer is kept AND this change is saved (409 retried)', async () => {
    mockStores[`${GROUP}-devices`] = new Map([[DOC, { _id: DOC, _rev: '1-x', type: 'user-trust', userProfileId: USER }]])
    raceOnce('racedField', 'theirs')
    await write()
    expect(stored()).toMatchObject({ racedField: 'theirs', ...expected })
  })

  it('two writers CREATING the document at once: both changes survive', async () => {
    raceOnce('racedField', 'theirs')
    await write()
    expect(stored()).toMatchObject({ racedField: 'theirs', ...expected })
  })

  it('a save that does not land THROWS 503 trust_write_failed -- never a false the caller can ignore', async () => {
    mockStores[`${GROUP}-devices`] = new Map()
    devices().get = () => { throw Object.assign(new Error('boom'), { status: 500 }) }
    await expect(write()).rejects.toMatchObject({ status: 503, code: 'trust_write_failed' })
    expect(devices().has(DOC)).toBe(false)
  })
})

describe('writeUserTrust asks for an access reconcile only when the state changes', () => {
  it('a new state asks once; the same state again asks nothing', async () => {
    await writeUserTrust(GROUP, USER, 'trusted')
    expect(reconcileOnSync.onSyncSession).toHaveBeenCalledTimes(1)
    await writeUserTrust(GROUP, USER, 'trusted')
    expect(reconcileOnSync.onSyncSession).toHaveBeenCalledTimes(1)
  })

  it('a race that is retried still compares against the state actually stored', async () => {
    mockStores[`${GROUP}-devices`] = new Map([[DOC, { _id: DOC, _rev: '1-x', type: 'user-trust', userProfileId: USER, syncTrustState: 'unconfirmed' }]])
    // The other writer confirms her first; this write then changes nothing.
    raceOnce('syncTrustState', 'trusted')
    await writeUserTrust(GROUP, USER, 'trusted')
    expect(stored().syncTrustState).toBe('trusted')
    expect(reconcileOnSync.onSyncSession).toHaveBeenCalledTimes(0)
  })

  it('refuses a state that is not a trust state, writing nothing', async () => {
    await writeUserTrust(GROUP, USER, 'owner')
    expect(devices()).toBeUndefined()
  })
})
