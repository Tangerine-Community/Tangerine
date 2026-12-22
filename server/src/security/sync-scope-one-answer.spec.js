/**
 * Every door that reads a user's sync scope (issue, admin screen, pull proxy, sync session) gives the
 * same answer and leaves the same stored state, for the same data (ADR-125 D1 resolver merge).
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => {} }))
jest.mock('../user-block', () => ({ setTeacherBlocked: jest.fn() }))
jest.mock('../reconcile-on-sync', () => ({ runNow: jest.fn(), onSyncSession: jest.fn() }))

// One fake CouchDB for every door, keyed `<dbName>/<docId>`.
let mockWorld = new Map()
function mockDb (name) {
  const key = (id) => `${name}/${id}`
  const notFound = () => Object.assign(new Error('missing'), { status: 404, name: 'not_found' })
  return {
    async get (id) {
      if (!mockWorld.has(key(id))) throw notFound()
      return JSON.parse(JSON.stringify(mockWorld.get(key(id))))
    },
    async put (doc) {
      mockWorld.set(key(doc._id), JSON.parse(JSON.stringify({ ...doc, _rev: 'r' })))
      return { ok: true, id: doc._id, rev: 'r' }
    },
    async query () { return { rows: [] } },
    async allDocs () { return { rows: [] } },
    async bulkDocs () { return [] }
  }
}
jest.mock('pouchdb', () => {
  function FakePouch (url) { return mockDb(String(url).split('/').pop()) }
  FakePouch.defaults = () => FakePouch
  return FakePouch
})

const { resolveUserSync } = require('../routes/device-credential-issue.js')
const { getUserSync, setUserTrust } = require('../routes/improved-devices.js')
const { resolveSyncDetails } = require('./pull-scope.js')
const { SyncSessionv2Service } = require('../modules/sync/services/sync-session/sync-session-v2.service')

const G = 'group-a'
const U = 'user-1'
const SCOPE = [{ path: [{ level: 'School', value: 's1' }], direction: 'both' }]
const OTHER = [{ path: [{ level: 'School', value: 's2' }], direction: 'both' }]

const seed = ({ posture, trust, profile }) => {
  mockWorld = new Map()
  mockWorld.set(`groups/${G}`, { _id: G, config: { improvedSync: { syncLevel: posture } } })
  if (trust) mockWorld.set(`${G}-devices/user-trust:${U}`, { _id: `user-trust:${U}`, type: 'user-trust', userProfileId: U, ...trust })
  if (profile !== null) mockWorld.set(`${G}/${U}`, { _id: U, form: { id: 'user-profile' }, ...profile })
}
const storedTrust = () => {
  const d = mockWorld.get(`${G}-devices/user-trust:${U}`)
  return d ? { syncScope: d.syncScope, syncCreatedByMe: d.syncCreatedByMe } : null
}
const pulled = (scope) => scope.filter(e => e.direction === 'down' || e.direction === 'both').map(e => ({ value: e.path }))

// Each door, reduced to the two things they all decide.
const DOORS = {
  issue: async () => {
    const s = await resolveUserSync(G, U)
    return { locations: pulled(s.syncScope), own: s.syncCreatedByMe }
  },
  admin: async () => {
    let body
    await getUserSync({ params: { groupId: G, userProfileId: U } }, { status () { return this }, send (b) { body = b; return this } })
    return { locations: pulled(body.syncScope), own: body.syncCreatedByMe }
  },
  proxy: async () => {
    const s = await resolveSyncDetails(G, U)
    return { locations: s.deviceSyncLocations, own: s.syncCreatedByMe }
  },
  session: async () => {
    const service = new SyncSessionv2Service({}, { instantiate: mockDb }, {}, {}, {}, {})
    const s = await service.start(G, 'device-1', U)
    return { locations: s.deviceSyncLocations, own: s.syncCreatedByMe }
  }
}

const CASES = [
  { name: 'stored scope, no own-records flag', trust: { syncTrustState: 'trusted', syncScope: SCOPE }, profile: {} },
  { name: 'stored scope beats a different profile scope', trust: { syncTrustState: 'trusted', syncScope: SCOPE }, profile: { syncScope: OTHER, syncCreatedByMe: true } },
  { name: 'stored explicit OFF', trust: { syncTrustState: 'trusted', syncScope: SCOPE, syncCreatedByMe: false }, profile: {} },
  { name: 'pre-trust-store user with a legacy profile scope', trust: null, profile: { syncScope: SCOPE } },
  { name: 'trusted user, store has no scope, profile has one', trust: { syncTrustState: 'trusted' }, profile: { syncScope: SCOPE } },
  { name: 'self-registrant awaiting approval with her own profile scope', trust: { syncTrustState: 'unconfirmed' }, profile: { syncScope: SCOPE, syncCreatedByMe: true } },
  { name: 'nothing anywhere', trust: { syncTrustState: 'trusted' }, profile: {} },
  { name: 'no profile at all', trust: { syncTrustState: 'trusted' }, profile: null }
]

describe.each(['1-way', '2-way'])('posture %s: every door gives one answer', (posture) => {
  test.each(CASES)('$name', async (c) => {
    const answers = {}
    const after = {}
    for (const [door, ask] of Object.entries(DOORS)) {
      seed({ posture, ...c })
      answers[door] = await ask()
      after[door] = storedTrust()
    }
    for (const door of Object.keys(DOORS)) {
      expect({ door, answer: answers[door] }).toEqual({ door, answer: answers.issue })
      // Viewing never writes: the admin screen leaves the store exactly as seeded.
      const expected = door === 'admin' ? (seed({ posture, ...c }), storedTrust()) : after.issue
      expect({ door, stored: after[door] }).toEqual({ door, stored: expected })
    }
  })
})

// The admit case and the rules themselves, pinned to values rather than to agreement alone.
describe('the shared answer itself', () => {
  test.each(Object.keys(DOORS))('%s: a stored scope is delivered; own records follow an upload-only posture (OFF)', async (door) => {
    seed({ posture: '1-way', trust: { syncTrustState: 'trusted', syncScope: SCOPE }, profile: {} })
    expect(await DOORS[door]()).toEqual({ locations: [{ value: SCOPE[0].path }], own: false })
  })

  test.each(Object.keys(DOORS))('%s: a self-registrant\'s own profile scope is never pinned before approval', async (door) => {
    seed({ posture: '2-way', trust: { syncTrustState: 'unconfirmed' }, profile: { syncScope: SCOPE } })
    await DOORS[door]()
    expect(storedTrust()).toEqual({ syncScope: undefined, syncCreatedByMe: undefined })
  })

  test.each(['issue', 'proxy', 'session'])('%s: a legacy scope of a pre-trust-store user is pinned once', async (door) => {
    seed({ posture: '2-way', trust: null, profile: { syncScope: SCOPE } })
    await DOORS[door]()
    expect(storedTrust().syncScope).toEqual(SCOPE)
  })

  test('admin: viewing a pre-trust-store user shows the legacy scope and writes nothing', async () => {
    seed({ posture: '2-way', trust: null, profile: { syncScope: SCOPE } })
    expect(await DOORS.admin()).toEqual({ locations: [{ value: SCOPE[0].path }], own: true })
    expect(storedTrust()).toBeNull()
  })

  // Approval is the moment of consent: the scope shown then is frozen, a later profile edit changes nothing.
  test('approving without a syncScope pins the suggested profile scope at approval', async () => {
    seed({ posture: '2-way', trust: { syncTrustState: 'unconfirmed' }, profile: { syncScope: SCOPE } })
    const res = { code: 200, status (c) { this.code = c; return this }, send () { return this } }
    await setUserTrust({ params: { groupId: G, userProfileId: U }, body: { trustState: 'trusted' } }, res)
    expect(res.code).toBe(200)
    expect(storedTrust().syncScope).toEqual(SCOPE)
    mockWorld.set(`${G}/${U}`, { _id: U, form: { id: 'user-profile' }, syncScope: OTHER })
    expect(await DOORS.proxy()).toEqual({ locations: [{ value: SCOPE[0].path }], own: true })
  })

  // A pin for a missing profile would freeze an empty scope that a profile created later never replaces.
  test.each(Object.keys(DOORS))('%s: a user id with no profile and no trust record pins nothing', async (door) => {
    seed({ posture: '2-way', trust: null, profile: null })
    await DOORS[door]()
    expect(storedTrust()).toBeNull()
  })
})
