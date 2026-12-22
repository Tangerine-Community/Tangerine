/**
 * `getUserSync` (GET /app/:groupId/user/:userProfileId/sync-scope) decides the "+ own records" toggle; its default must match `resolvePullScope`:
 * with no explicit value, own-records follows the group posture (upload-only OFF, two-way ON); an explicit stored value wins.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('pouchdb', () => function FakePouch () { return {} })
jest.mock('../user-block', () => ({ setTeacherBlocked: jest.fn() }))
jest.mock('../reconcile-on-sync', () => ({ runNow: jest.fn() }))

const readUserSync = jest.fn()
const writeUserSync = jest.fn()
const readLegacyProfileScope = jest.fn()
const readImprovedSyncConfig = jest.fn()
jest.mock('./device-credential-issue', () => ({
  grantDeviceAdmission: jest.fn(), readUserTrust: jest.fn(), writeUserTrust: jest.fn(),
  readLegacyProfileTrust: jest.fn(), readUserSync: (...a) => readUserSync(...a),
  writeUserSync: (...a) => writeUserSync(...a),
  readLegacyProfileScope: (...a) => readLegacyProfileScope(...a), readClaimConsumed: jest.fn(),
  writeClaimConsumed: jest.fn(), readImprovedSyncConfig: (...a) => readImprovedSyncConfig(...a),
  readUserToken: jest.fn(), writeUserToken: jest.fn(), migrateLegacyProfileToken: jest.fn(),
  // The real shared rules, fed by the mocked readers.
  resolveUserSync: (g, u) => require('../../../shared/sync/resolve-pull-scope.js').resolveSyncSettings({
    userProfileId: u, getTrustDoc: () => readUserSync(g, u), getProfile: () => readLegacyProfileScope(g, u),
    getGroupConfig: () => readImprovedSyncConfig(g)
  })
}))

const { getUserSync, setUserSync } = require('./improved-devices')

const GROUP = 'group-a'
const USER = 'user-profile-1'

async function get () {
  let status = 200
  let body = null
  const res = { status (c) { status = c; return this }, send (b) { body = b; return this } }
  await getUserSync({ params: { groupId: GROUP, userProfileId: USER } }, res)
  return { status, body }
}

async function post (body) {
  let status = 200
  let out = null
  const res = { status (c) { status = c; return this }, send (b) { out = b; return this } }
  await setUserSync({ params: { groupId: GROUP, userProfileId: USER }, body }, res)
  return { status, body: out }
}

beforeEach(() => {
  readUserSync.mockReset()
  writeUserSync.mockReset().mockResolvedValue(undefined)
  readLegacyProfileScope.mockReset().mockResolvedValue(null)
  readImprovedSyncConfig.mockReset()
})

describe('getUserSync own-records display default follows group posture', () => {

  it('unconfigured user in an upload-only group → toggle OFF', async () => {
    readUserSync.mockResolvedValue(null)
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '1-way' })
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.syncCreatedByMe).toBe(false)
    expect(body.syncScope).toEqual([])
  })

  it('unconfigured user in a two-way group → toggle ON', async () => {
    readUserSync.mockResolvedValue(null)
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way' })
    const { body } = await get()
    expect(body.syncCreatedByMe).toBe(true)
  })

  it('explicit stored OFF wins even in a two-way group', async () => {
    readUserSync.mockResolvedValue({ syncScope: [], syncCreatedByMe: false })
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way' })
    const { body } = await get()
    expect(body.syncCreatedByMe).toBe(false)
  })

  it('explicit stored ON wins even in an upload-only group', async () => {
    readUserSync.mockResolvedValue({ syncScope: [], syncCreatedByMe: true })
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '1-way' })
    const { body } = await get()
    expect(body.syncCreatedByMe).toBe(true)
  })

  it('stored scope but NO own-records field → posture default, not stale ON', async () => {
    readUserSync.mockResolvedValue({ syncScope: [{ path: [{ level: 'region', value: 'r1' }], direction: 'both' }] })
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '1-way' })
    const { body } = await get()
    expect(body.syncCreatedByMe).toBe(false)
    expect(body.syncScope.length).toBe(1)
  })
})

/**
 * The write and the echo must agree: `writeUserSync` sets `syncCreatedByMe` only for a real boolean, so the reply must come from the stored
 * document, not the body. Absence is a real third state meaning "follow the group posture".
 */
describe('setUserSync echoes what the STORE holds, not what the body said', () => {

  it('a body with no toggle over a stored OFF answers OFF, in a two-way group', async () => {
    readUserSync.mockResolvedValue({ syncScope: [], syncCreatedByMe: false })
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way' })
    const { status, body } = await post({ syncScope: [] })
    expect(status).toBe(200)
    expect(body.syncCreatedByMe).toBe(false)
  })

  it('a body with no toggle over a stored ON answers ON, in an upload-only group', async () => {
    readUserSync.mockResolvedValue({ syncScope: [], syncCreatedByMe: true })
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '1-way' })
    const { body } = await post({ syncScope: [] })
    expect(body.syncCreatedByMe).toBe(true)
  })

  it('passes the omitted toggle through as undefined, so the store keeps its own answer', async () => {
    // The write side of the same rule. `undefined` here is what leaves the field untouched; sending a
    // boolean would pin the user as a per-user override and stop the group posture reaching them.
    readUserSync.mockResolvedValue({ syncScope: [], syncCreatedByMe: false })
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way' })
    await post({ syncScope: [] })
    expect(writeUserSync).toHaveBeenCalledTimes(1)
    expect(writeUserSync.mock.calls[0][3]).toBeUndefined()
  })

  // --- ADMIT CASES. An echo that always answered the store would ignore a real edit. ---

  it('an explicit OFF in the body is written and echoed back', async () => {
    readUserSync.mockResolvedValue({ syncScope: [], syncCreatedByMe: false })
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way' })
    const { body } = await post({ syncScope: [], syncCreatedByMe: false })
    expect(writeUserSync.mock.calls[0][3]).toBe(false)
    expect(body.syncCreatedByMe).toBe(false)
  })

  it('an explicit ON in the body is written and echoed back', async () => {
    readUserSync.mockResolvedValue({ syncScope: [], syncCreatedByMe: true })
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '1-way' })
    const { body } = await post({ syncScope: [], syncCreatedByMe: true })
    expect(writeUserSync.mock.calls[0][3]).toBe(true)
    expect(body.syncCreatedByMe).toBe(true)
  })

  it('a user the store has never decided for falls back to the group posture', async () => {
    // No stored boolean at all: the reply follows the posture, which is what the enforcer does too.
    readUserSync.mockResolvedValue({ syncScope: [] })
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '1-way' })
    const { body } = await post({ syncScope: [] })
    expect(body.syncCreatedByMe).toBe(false)
  })

  it('still refuses a body whose syncScope is not an array', async () => {
    const { status, body } = await post({ syncScope: 'everywhere' })
    expect(status).toBe(400)
    expect(body.error).toBe('invalid_syncScope')
    expect(writeUserSync).not.toHaveBeenCalled()
  })
})

describe('getUserSync shows the stored scope in an open group', () => {
  const SCOPE = [{ path: [{ level: 'county', value: 'county1' }, { level: 'school', value: 'school2' }], subtree: true, direction: 'both' }]

  it('open group: returns the stored scope and flags the group open', async () => {
    readUserSync.mockResolvedValue({ syncScope: SCOPE })
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way', registrationMode: 'open' })
    const { status, body } = await get()
    expect(status).toBe(200)
    expect(body.syncScope.map(e => e.path[1].value)).toEqual(['school2'])
    expect(body.openGroup).toBe(true)
  })

  it('closed group: returns the stored scope, not flagged open', async () => {
    readUserSync.mockResolvedValue({ syncScope: SCOPE })
    readImprovedSyncConfig.mockResolvedValue({ syncLevel: '2-way', registrationMode: 'closed' })
    const { body } = await get()
    expect(body.syncScope.map(e => e.path[1].value)).toEqual(['school2'])
    expect(body.openGroup).toBe(false)
  })
})
