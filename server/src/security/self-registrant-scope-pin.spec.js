/**
 * A self-registrant's client-writable profile scope must not be pinned as the authoritative pull scope:
 * while her trust doc says anything but `trusted`, the profile scope is read but not written.
 * A missing trust doc is a pre-trust-store user, and the legacy migration runs as before.
 */
const { resolvePullScope } = require('../../../shared/sync/resolve-pull-scope.js')

const ENTRY = { locationListId: 'l1', path: [{ level: 'region', value: 'r1' }], direction: 'both', subtree: true }
const profile = () => Promise.resolve({ _id: 'u1', syncScope: [ENTRY] })

async function resolveWith (trustDoc) {
  const written = []
  await resolvePullScope({
    userProfileId: 'u1',
    getTrustDoc: () => Promise.resolve(trustDoc && { ...trustDoc }),
    getProfile: profile,
    putTrustDoc: doc => { written.push(doc); return Promise.resolve() },
    getGroupConfig: () => Promise.resolve({ syncLevel: '2-way' })
  })
  return written
}

describe('resolvePullScope pins a profile scope only once the user is approved (#21)', () => {
  it.each([['unconfirmed'], ['locked'], ['blocked'], [undefined], ['Trusted'], ['bogus']])('does not pin while the trust doc says %s', async (state) => {
    const written = await resolveWith({ _id: 'user-trust:u1', type: 'user-trust', userProfileId: 'u1', syncTrustState: state })
    expect(written).toEqual([])
  })
  it('pins once the user is trusted', async () => {
    const written = await resolveWith({ _id: 'user-trust:u1', type: 'user-trust', userProfileId: 'u1', syncTrustState: 'trusted' })
    expect(written).toHaveLength(1)
    expect(written[0].syncScope).toEqual([ENTRY])
  })
  it('still migrates a user with no trust doc at all (pre-trust-store)', async () => {
    const written = await resolveWith(null)
    expect(written).toHaveLength(1)
  })
})

// resolveUserSync, the issue-time twin, against an in-memory pouch keyed by database name.
const dbs = new Map()
const store = (name) => { if (!dbs.has(name)) dbs.set(name, new Map()); return dbs.get(name) }
jest.mock('pouchdb', () => function FakePouch (url) {
  const s = store(String(url).split('/').pop())
  return {
    async get (id) {
      if (!s.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return JSON.parse(JSON.stringify(s.get(id)))
    },
    async put (doc) { s.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true } },
    async allDocs () { return { rows: [] } },
    async query () { return { rows: [] } }
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))

describe('resolveUserSync pins a profile scope only once the user is approved (#21)', () => {
  const G = 'group-s'
  const { resolveUserSync } = require('../routes/device-credential-issue.js')
  const seed = (state) => {
    dbs.clear()
    store(G).set('u1', { _id: 'u1', form: { id: 'user-profile' }, syncScope: [ENTRY] })
    store(`${G}-devices`).set('user-trust:u1', { _id: 'user-trust:u1', type: 'user-trust', userProfileId: 'u1', syncTrustState: state })
  }
  const pinned = () => store(`${G}-devices`).get('user-trust:u1').syncScope

  it('does not pin while unconfirmed', async () => {
    seed('unconfirmed')
    await resolveUserSync(G, 'u1')
    expect(pinned()).toBeUndefined()
  })
  it('pins once trusted', async () => {
    seed('trusted')
    await resolveUserSync(G, 'u1')
    expect(pinned()).toEqual([ENTRY])
  })
})
