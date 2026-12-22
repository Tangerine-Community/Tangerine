/**
 * A sync-scope entry may only name a location that exists on the group's location-list, checked at the write
 * boundary (`setUserSync`), so a school not yet created cannot be pre-authorised. Drives the real handler.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('pouchdb', () => function FakePouch () { return {} })
jest.mock('../user-block', () => ({ setTeacherBlocked: jest.fn() }))
jest.mock('../reconcile-on-sync', () => ({ runNow: jest.fn() }))

const writeUserSync = jest.fn(async () => {})
jest.mock('./device-credential-issue', () => ({
  grantDeviceAdmission: jest.fn(), readUserTrust: jest.fn(), writeUserTrust: jest.fn(),
  readLegacyProfileTrust: jest.fn(), readUserSync: jest.fn(), writeUserSync: (...a) => writeUserSync(...a),
  readLegacyProfileScope: jest.fn(), readClaimConsumed: jest.fn(), writeClaimConsumed: jest.fn(),
  readImprovedSyncConfig: jest.fn(), readUserToken: jest.fn(), writeUserToken: jest.fn(),
  migrateLegacyProfileToken: jest.fn(),
  // The real shared rules over an empty store.
  resolveUserSync: (g, u) => require('../../../shared/sync/resolve-pull-scope.js').resolveSyncSettings({
    userProfileId: u, getTrustDoc: async () => null, getProfile: async () => null,
    getGroupConfig: async () => null
  })
}))

// Real loc-tree (flatten + the existence helper); only the disk read is stubbed.
const readList = jest.fn()
jest.mock('../modules/roster/services/location-store', () => {
  const actual = jest.requireActual('../modules/roster/services/location-store')
  return { ...actual, readList: (...a) => readList(...a) }
})

const { setUserSync } = require('./improved-devices')

// A geographic list with exactly one real school under one real region.
const LIST = {
  id: 'location-list',
  name: 'Location List',
  locationsLevels: ['Region', 'School'],
  locations: {
    r1: { id: 'r1', label: 'Region One', children: {
      'school-real': { id: 'school-real', label: 'Real School', children: {} }
    } }
  }
}

const GROUP = 'group-a'
const USER = 'user-profile-1'

async function setScope (syncScope, syncCreatedByMe) {
  let status = 200
  let body = null
  const res = { status (c) { status = c; return this }, send (b) { body = b; return this } }
  await setUserSync({ params: { groupId: GROUP, userProfileId: USER }, body: { syncScope, syncCreatedByMe } }, res)
  return { status, body }
}

const entry = (path, direction = 'both') => ({ path, direction })

beforeEach(() => {
  writeUserSync.mockClear()
  readList.mockReset()
  readList.mockResolvedValue(LIST)
})

describe('setUserSync rejects a scope naming a location not on the list', () => {

  it('refuses a school that is not on the list, and writes nothing (the forged pre-empt)', async () => {
    const res = await setScope([entry([{ level: 'School', value: 'school-ghost' }])])
    expect(res.status).toBe(400)
    expect(res.body.error).toBe('unknown_location')
    expect(writeUserSync).not.toHaveBeenCalled()
  })

  it('refuses a right id at the WRONG level (node.level must match)', async () => {
    const res = await setScope([entry([{ level: 'Region', value: 'school-real' }])])
    expect(res.status).toBe(400)
    expect(writeUserSync).not.toHaveBeenCalled()
  })

  it('refuses a multi-level path whose LAST element is unknown even if the prefix is real', async () => {
    const res = await setScope([entry([{ level: 'Region', value: 'r1' }, { level: 'School', value: 'school-ghost' }])])
    expect(res.status).toBe(400)
    expect(writeUserSync).not.toHaveBeenCalled()
  })

  it('refuses the whole request if ANY entry is unknown, even alongside a valid one', async () => {
    const res = await setScope([
      entry([{ level: 'School', value: 'school-real' }]),
      entry([{ level: 'School', value: 'school-ghost' }])
    ])
    expect(res.status).toBe(400)
    expect(writeUserSync).not.toHaveBeenCalled()
  })

  it('refuses everything when the group has NO location list (fail closed)', async () => {
    readList.mockResolvedValue(null)
    const res = await setScope([entry([{ level: 'School', value: 'school-real' }])])
    expect(res.status).toBe(400)
    expect(writeUserSync).not.toHaveBeenCalled()
  })

  it('ADMIT: a school that IS on the list is written through', async () => {
    const res = await setScope([entry([{ level: 'School', value: 'school-real' }])])
    expect(res.status).toBe(200)
    expect(writeUserSync).toHaveBeenCalledWith(GROUP, USER, [entry([{ level: 'School', value: 'school-real' }])], undefined)
  })

  it('ADMIT: a full real path (Region -> School) is written through', async () => {
    const scope = [entry([{ level: 'Region', value: 'r1' }, { level: 'School', value: 'school-real' }])]
    const res = await setScope(scope)
    expect(res.status).toBe(200)
    expect(writeUserSync).toHaveBeenCalledWith(GROUP, USER, scope, undefined)
  })

  it('ADMIT: an empty scope (own-records-only) needs no list and is written through', async () => {
    readList.mockResolvedValue(null)
    const res = await setScope([])
    expect(res.status).toBe(200)
    expect(writeUserSync).toHaveBeenCalledWith(GROUP, USER, [], undefined)
  })

  it('ADMIT: a bare Region scope resolves against the region node', async () => {
    const res = await setScope([entry([{ level: 'Region', value: 'r1' }])])
    expect(res.status).toBe(200)
    expect(writeUserSync).toHaveBeenCalled()
  })
})
