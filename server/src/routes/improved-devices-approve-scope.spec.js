/**
 * Approving a user writes the trust AND the admin-approved scope in one request. The body scope is
 * attacker-controlled, so it gets the location-list check; a refused scope writes nothing (no scope, no trust).
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('pouchdb', () => function FakePouch () { return { allDocs: async () => ({ rows: [] }) } })
jest.mock('../user-block', () => ({ setTeacherBlocked: jest.fn() }))
jest.mock('../reconcile-on-sync', () => ({ runNow: jest.fn() }))

const calls = []
jest.mock('./device-credential-issue', () => ({
  grantDeviceAdmission: jest.fn(),
  readUserTrust: jest.fn(async () => 'unconfirmed'),
  writeUserTrust: jest.fn(async (...a) => { calls.push(['trust', ...a]) }),
  writeUserSync: jest.fn(async (...a) => { calls.push(['scope', ...a]) }),
  readLegacyProfileTrust: jest.fn(), readUserSync: jest.fn(), readLegacyProfileScope: jest.fn(),
  readClaimConsumed: jest.fn(), writeClaimConsumed: jest.fn(), readImprovedSyncConfig: jest.fn(),
  readUserToken: jest.fn(), writeUserToken: jest.fn(), migrateLegacyProfileToken: jest.fn()
}))

const readList = jest.fn()
jest.mock('../modules/roster/services/location-store', () => {
  const actual = jest.requireActual('../modules/roster/services/location-store')
  return { ...actual, readList: (...a) => readList(...a) }
})

const { setUserTrust } = require('./improved-devices')

const LIST = {
  id: 'location-list',
  locationsLevels: ['Region', 'School'],
  locations: { r1: { id: 'r1', label: 'R', children: { s1: { id: 's1', label: 'S', children: {} } } } }
}
const GROUP = 'group-a'
const USER = 'user-profile-1'
const SCHOOL = { path: [{ level: 'Region', value: 'r1' }, { level: 'School', value: 's1' }], direction: 'both' }

async function approve (body) {
  let status = 200
  let sent = null
  const res = { status (c) { status = c; return this }, send (b) { sent = b; return this } }
  await setUserTrust({ params: { groupId: GROUP, userProfileId: USER }, body, user: { name: 'admin' } }, res)
  return { status, body: sent }
}

beforeEach(() => { calls.length = 0; readList.mockReset(); readList.mockResolvedValue(LIST) })

describe('approving a user writes the approved scope with the trust', () => {
  it('ADMIT: writes the approved scope, then the trust', async () => {
    const r = await approve({ trustState: 'trusted', syncScope: [SCHOOL] })
    expect(r.status).toBe(200)
    expect(calls).toEqual([['scope', GROUP, USER, [SCHOOL], undefined], ['trust', GROUP, USER, 'trusted']])
  })

  it('refuses a scope naming a location not on the list, and writes neither scope nor trust', async () => {
    const ghost = { path: [{ level: 'School', value: 'ghost' }], direction: 'both' }
    const r = await approve({ trustState: 'trusted', syncScope: [ghost] })
    expect(r.status).toBe(400)
    expect(r.body.error).toBe('unknown_location')
    expect(calls).toEqual([])
  })

  it('refuses a syncScope that is not an array, and writes nothing', async () => {
    const r = await approve({ trustState: 'trusted', syncScope: 'all' })
    expect(r.status).toBe(400)
    expect(calls).toEqual([])
  })

  it('a trust change with no syncScope leaves the stored scope alone (lock, unconfirm)', async () => {
    const r = await approve({ trustState: 'locked' })
    expect(r.status).toBe(200)
    expect(calls).toEqual([['trust', GROUP, USER, 'locked']])
  })

  it('only an approval (trusted) carries a scope: a scope sent with a lock is refused', async () => {
    const r = await approve({ trustState: 'locked', syncScope: [SCHOOL] })
    expect(r.status).toBe(400)
    expect(calls).toEqual([])
  })
})
