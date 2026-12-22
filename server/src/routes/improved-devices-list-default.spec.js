/**
 * The Improved Devices listing's `syncCreatedByMe` must follow the group's sync posture (upload-only is OFF)
 * for a user with no stored value, like the enforcer and getUserSync. Drives the real `list` handler with a fake PouchDB.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../user-block', () => ({ setTeacherBlocked: jest.fn() }))
jest.mock('../reconcile-on-sync', () => ({ runNow: jest.fn() }))

const readUserSync = jest.fn()
const readLegacyProfileScope = jest.fn()
const readImprovedSyncConfig = jest.fn()
jest.mock('./device-credential-issue', () => ({
  grantDeviceAdmission: jest.fn(), readUserTrust: jest.fn(), writeUserTrust: jest.fn(),
  readLegacyProfileTrust: jest.fn(), readUserSync: (...a) => readUserSync(...a), writeUserSync: jest.fn(),
  readLegacyProfileScope: (...a) => readLegacyProfileScope(...a), readClaimConsumed: jest.fn(),
  writeClaimConsumed: jest.fn(), readImprovedSyncConfig: (...a) => readImprovedSyncConfig(...a),
  readUserToken: jest.fn(), writeUserToken: jest.fn(), migrateLegacyProfileToken: jest.fn()
}))

const USER = 'user-profile-1'
const DEVICE = { _id: 'dev1', type: 'improved-device', deviceId: 'dev1', inventory: {}, authorizedUsers: [{ userProfileId: USER }] }

// The listing reads the stored scope from the `user-trust:<id>` doc in the same `allDocs`, so seed the
// document; mocking `readUserSync` no longer reaches it.
let devicesDocs = [DEVICE]
let profileRows = []

jest.mock('pouchdb', () => function FakePouch (url) {
  if (/-devices$/.test(url)) {
    return { allDocs: async () => ({ rows: devicesDocs.map(doc => ({ doc })) }) }
  }
  // group data DB: the record-count view, and `userProfiles` for the no-device listing.
  return { query: async (view) => ({ rows: view === 'userProfiles' ? profileRows : [] }) }
})

const { list, unassignedUsers } = require('./improved-devices')

async function runList () {
  let status = 200
  let body = null
  const res = { status (c) { status = c; return this }, send (b) { body = b; return this } }
  await list({ params: { groupId: 'group-a' } }, res)
  return { status, body }
}

const own = (body) => body[0].authorizedUsers[0].syncCreatedByMe

beforeEach(() => {
  devicesDocs = [DEVICE]
  profileRows = []
  readUserSync.mockReset().mockResolvedValue(null)
  readLegacyProfileScope.mockReset().mockResolvedValue(null)
  readImprovedSyncConfig.mockReset()
})

describe('improved-devices list own-records default follows group posture', () => {

  it('unconfigured user, upload-only group → listing shows OFF', async () => {
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '1-way' })
    const { status, body } = await runList()
    expect(status).toBe(200)
    expect(own(body)).toBe(false)
  })

  it('unconfigured user, two-way group → listing shows ON', async () => {
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way' })
    const { body } = await runList()
    expect(own(body)).toBe(true)
  })

  it('explicit stored OFF wins even in a two-way group', async () => {
    devicesDocs = [DEVICE, { _id: `user-trust:${USER}`, type: 'user-trust', userProfileId: USER, syncScope: [], syncCreatedByMe: false }]
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way' })
    const { body } = await runList()
    expect(own(body)).toBe(false)
  })

  // The legacy path is still reachable for a user the store has never seen, and it still wins over
  // the posture default — the optimisation must not have quietly turned the fallback into "unset".
  it('a legacy profile-stamped OFF still wins for a user with no stored document', async () => {
    readLegacyProfileScope.mockResolvedValue({ syncScope: [], syncCreatedByMe: false })
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way' })
    const { body } = await runList()
    expect(own(body)).toBe(false)
  })
})

describe('improved-devices list trust state comes from the trust store', () => {
  const trust = (state) => ({ _id: `user-trust:${USER}`, type: 'user-trust', userProfileId: USER, syncTrustState: state })
  const stateOf = (body) => body[0].authorizedUsers[0].trustState

  it('a trusted store doc wins over a stale unconfirmed binding copy', async () => {
    devicesDocs = [{ ...DEVICE, authorizedUsers: [{ userProfileId: USER, trustState: 'unconfirmed' }] }, trust('trusted')]
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way' })
    const { body } = await runList()
    expect(stateOf(body)).toBe('trusted')
  })

  it('a locked store doc wins over a stale trusted binding copy', async () => {
    devicesDocs = [{ ...DEVICE, authorizedUsers: [{ userProfileId: USER, trustState: 'trusted' }] }, trust('locked')]
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way' })
    const { body } = await runList()
    expect(stateOf(body)).toBe('locked')
  })

  it('no store doc keeps the binding copy', async () => {
    devicesDocs = [{ ...DEVICE, authorizedUsers: [{ userProfileId: USER, trustState: 'unconfirmed' }] }]
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way' })
    const { body } = await runList()
    expect(stateOf(body)).toBe('unconfirmed')
  })
})

describe('improved-devices listings flag an open group on each user', () => {
  const both = [{ path: [{ level: 'school', value: 's1' }], direction: 'both' }]
  const trustDoc = { _id: `user-trust:${USER}`, type: 'user-trust', userProfileId: USER, syncTrustState: 'trusted', syncScope: both, syncCreatedByMe: true }

  it('list: open group marks the user openGroup true, stored scope kept', async () => {
    devicesDocs = [DEVICE, trustDoc]
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way', registrationMode: 'open' })
    const { status, body } = await runList()
    expect(status).toBe(200)
    expect(body[0].authorizedUsers[0].openGroup).toBe(true)
    expect(body[0].authorizedUsers[0].syncScope).toEqual(both)
  })

  it('list: closed group marks the user openGroup false', async () => {
    devicesDocs = [DEVICE, trustDoc]
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way', registrationMode: 'closed' })
    const { body } = await runList()
    expect(body[0].authorizedUsers[0].openGroup).toBe(false)
  })

  it('no-device listing: open group marks the user openGroup true', async () => {
    devicesDocs = [{ ...trustDoc, userProfileId: 'u2', _id: 'user-trust:u2' }]
    profileRows = [{ value: { _id: 'u2', items: [] } }]
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way', registrationMode: 'open' })
    let body = null
    const res = { status () { return this }, send (b) { body = b; return this } }
    await unassignedUsers({ params: { groupId: 'group-a' } }, res)
    expect(body.users[0].openGroup).toBe(true)
  })

  it('no-device listing: closed group marks the user openGroup false', async () => {
    profileRows = [{ value: { _id: 'u2', items: [] } }]
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way', registrationMode: 'closed' })
    let body = null
    const res = { status () { return this }, send (b) { body = b; return this } }
    await unassignedUsers({ params: { groupId: 'group-a' } }, res)
    expect(body.users[0].openGroup).toBe(false)
  })
})
