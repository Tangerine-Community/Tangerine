/**
 * A self-registrant does not choose its own pull scope: it is own-records-only (empty scope) until an
 * administrator authors one. The registration body's `syncScope` is never adopted as authoritative.
 * Drives the real `resolveUserSync` through the pouchdb mock.
 */
const stores = { devices: new Map(), group: new Map(), groups: new Map() }
jest.mock('pouchdb', () => function FakePouch (url) {
  const name = String(url).split('/').pop()
  const store = name.endsWith('-devices') ? stores.devices : (name === 'groups' ? stores.groups : stores.group)
  return {
    async get (id) {
      if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return store.get(id)
    },
    async put (doc) { store.set(doc._id, doc); return { ok: true } },
    async allDocs () { return { rows: Array.from(store.values()).map(doc => ({ id: doc._id, doc })) } },
    async query () { return { rows: [] } }
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))

const { resolveUserSync, trustDocId } = require('./device-credential-issue')

const GROUP = 'group-test'
const USER = 'user-profile-1'
const BROAD = [{ path: [{ level: 'region', value: 'region-1' }], direction: 'both' }]

beforeEach(() => { stores.devices.clear(); stores.group.clear(); stores.groups.clear() })

describe('finding 100 — a self-registration seed is never adopted as the pull scope', () => {
  it('a first-run user with a client-supplied seed still resolves to own-records-only', async () => {
    // No store doc, no legacy profile scope: the ONLY scope on offer is the client seed. It must be
    // ignored — the user is own-records-only until an admin authors a scope.
    const result = await resolveUserSync(GROUP, USER, { syncScope: BROAD, syncCreatedByMe: true })
    expect(result.syncScope).toEqual([])
    expect(result.syncCreatedByMe).toBe(true)
  })

  it('the seed is not written into the server-only store', async () => {
    await resolveUserSync(GROUP, USER, { syncScope: BROAD, syncCreatedByMe: true })
    const stored = stores.devices.get(trustDocId(USER))
    // Either no trust doc at all, or one that carries no adopted scope — never the client's BROAD scope.
    expect(stored && stored.syncScope).not.toEqual(BROAD)
  })

  it('ADMIT CASE: an admin-authored scope already in the store is still delivered unchanged', async () => {
    stores.devices.set(trustDocId(USER), {
      _id: trustDocId(USER), type: 'user-trust', userProfileId: USER,
      syncTrustState: 'trusted', syncScope: BROAD
    })
    const result = await resolveUserSync(GROUP, USER, { syncScope: [], syncCreatedByMe: true })
    expect(result.syncScope).toEqual(BROAD)
  })
})
