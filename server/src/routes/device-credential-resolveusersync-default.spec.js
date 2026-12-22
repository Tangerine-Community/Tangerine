/**
 * resolveUserSync: a new user's own-record default follows the group's sync posture (upload-only is OFF);
 * a stored explicit value still wins. Drives the real function with a fake PouchDB keyed by database name.
 */
process.env.T_COUCHDB_ENDPOINT = process.env.T_COUCHDB_ENDPOINT || 'http://admin:pw@localhost:5984/'

jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../create-group-database', () => ({ createServerOnlyGroupDatabase: jest.fn(async () => {}) }))

// A fake PouchDB whose behaviour is driven by module-level fixtures, selected by the db name in the URL.
let devicesDoc = null   // the user-trust doc, or null ⇒ get rejects (no doc)
let profileDoc = null   // the legacy profile doc, or null ⇒ get rejects
let groupDoc = null     // the group metadata doc (carries config.improvedSync)
jest.mock('pouchdb', () => function FakePouch (url) {
  const isDevices = /-devices$/.test(url)
  const isGroupsMeta = /\/groups$/.test(url)
  return {
    async get () {
      // A missing metadata doc is a 404, as CouchDB answers it. Any other read failure now throws
      // through readImprovedSyncConfig rather than reading as "no settings".
      if (isGroupsMeta) { if (groupDoc) return groupDoc; throw Object.assign(new Error('missing'), { status: 404 }) }
      if (isDevices) { if (devicesDoc) return devicesDoc; throw Object.assign(new Error('missing'), { status: 404 }) }
      if (profileDoc) return profileDoc
      throw Object.assign(new Error('missing'), { status: 404 })
    },
    async put () { return { ok: true } },
    async allDocs () { return { rows: [] } }
  }
})

const { resolveUserSync } = require('./device-credential-issue')

const GROUP = 'group-a'
const USER = 'user-profile-1'

const withConfig = (syncLevel) => ({ _id: GROUP, config: { improvedSync: { syncLevel } } })

beforeEach(() => {
  devicesDoc = null
  profileDoc = null
  groupDoc = null
})

describe('resolveUserSync new-user own-records default follows group posture', () => {

  it('new user, upload-only group → syncCreatedByMe OFF', async () => {
    groupDoc = withConfig('1-way')
    const r = await resolveUserSync(GROUP, USER)
    expect(r.syncScope).toEqual([])
    expect(r.syncCreatedByMe).toBe(false)
  })

  it('new user, two-way group → syncCreatedByMe ON', async () => {
    groupDoc = withConfig('2-way')
    const r = await resolveUserSync(GROUP, USER)
    expect(r.syncCreatedByMe).toBe(true)
  })

  it('new user, no group config readable → ON (prior behaviour, fail-open own-records only)', async () => {
    groupDoc = null
    const r = await resolveUserSync(GROUP, USER)
    expect(r.syncCreatedByMe).toBe(true)
  })

  it('stored explicit OFF wins even in a two-way group', async () => {
    groupDoc = withConfig('2-way')
    devicesDoc = { _id: `user-trust:${USER}`, type: 'user-trust', userProfileId: USER, syncScope: [], syncCreatedByMe: false }
    const r = await resolveUserSync(GROUP, USER)
    expect(r.syncCreatedByMe).toBe(false)
  })
})

/**
 * A stored document with a `syncScope` but no own-records flag: absence must survive the read
 * (`userSyncFromDoc`, `readLegacyProfileScope`), and `resolveUserSync` applies `defaultSyncCreatedByMe`.
 * An explicit value still wins in both directions.
 */
describe('a stored scope without an own-records flag follows the group posture', () => {

  const scoped = (extra = {}) => ({
    _id: `user-trust:${USER}`,
    type: 'user-trust',
    userProfileId: USER,
    syncScope: [ { path: [ { level: 'School', value: 'school-a' } ], direction: 'up' } ],
    ...extra
  })

  it('upload-only group, stored scope, NO flag → OFF', async () => {
    groupDoc = withConfig('1-way')
    devicesDoc = scoped()
    const r = await resolveUserSync(GROUP, USER)
    expect(r.syncScope).toHaveLength(1)
    expect(r.syncCreatedByMe).toBe(false)
  })

  it('two-way group, stored scope, NO flag → ON', async () => {
    groupDoc = withConfig('2-way')
    devicesDoc = scoped()
    const r = await resolveUserSync(GROUP, USER)
    expect(r.syncCreatedByMe).toBe(true)
  })

  it('an explicit ON still wins in an upload-only group', async () => {
    // The admit case. An administrator who deliberately turned own-records on for one user must keep
    // it, or this fix silently overrides a real decision — which is exactly why the stored values are
    // not being rewritten.
    groupDoc = withConfig('1-way')
    devicesDoc = scoped({ syncCreatedByMe: true })
    const r = await resolveUserSync(GROUP, USER)
    expect(r.syncCreatedByMe).toBe(true)
  })

  it('an explicit OFF still wins in a two-way group', async () => {
    groupDoc = withConfig('2-way')
    devicesDoc = scoped({ syncCreatedByMe: false })
    const r = await resolveUserSync(GROUP, USER)
    expect(r.syncCreatedByMe).toBe(false)
  })

  it('no group config readable → ON, the prior behaviour', async () => {
    groupDoc = null
    devicesDoc = scoped()
    const r = await resolveUserSync(GROUP, USER)
    expect(r.syncCreatedByMe).toBe(true)
  })
})

describe('a LEGACY profile scope without an own-records flag follows the group posture too', () => {
  // The migration path: no stored document at all, but the group-DB profile carries the scope an
  // admin authored before the server-only store existed. It is read once and pinned, so an invented
  // ON here is an invented ON forever.
  it('upload-only group, legacy scope, NO flag → OFF', async () => {
    groupDoc = withConfig('1-way')
    profileDoc = { _id: USER, syncScope: [ { path: [ { level: 'School', value: 'school-a' } ], direction: 'up' } ] }
    const r = await resolveUserSync(GROUP, USER)
    expect(r.syncScope).toHaveLength(1)
    expect(r.syncCreatedByMe).toBe(false)
  })

  it('upload-only group, legacy scope with an explicit ON → ON', async () => {
    groupDoc = withConfig('1-way')
    profileDoc = { _id: USER, syncScope: [ { path: [ { level: 'School', value: 'school-a' } ], direction: 'up' } ], syncCreatedByMe: true }
    const r = await resolveUserSync(GROUP, USER)
    expect(r.syncCreatedByMe).toBe(true)
  })
})
