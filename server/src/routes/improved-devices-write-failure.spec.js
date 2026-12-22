/**
 * A trust-store save that did not land must never be answered as done: the writers throw
 * `unavailable('trust_write_failed')` and each route answers 503.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('pouchdb', () => function FakePouch () { return { allDocs: async () => ({ rows: [] }) } })
jest.mock('../user-block', () => ({ setTeacherBlocked: jest.fn() }))
jest.mock('../reconcile-on-sync', () => ({ runNow: jest.fn() }))

const { unavailable } = require('../util/couch-docs')
const mockWriters = {
  writeUserTrust: jest.fn(), writeUserToken: jest.fn(), writeClaimConsumed: jest.fn(), readUserTrust: jest.fn()
}
jest.mock('./device-credential-issue', () => ({
  grantDeviceAdmission: jest.fn(), readUserTrust: (...a) => mockWriters.readUserTrust(...a),
  writeUserTrust: (...a) => mockWriters.writeUserTrust(...a),
  readLegacyProfileTrust: jest.fn(), readUserSync: jest.fn(), writeUserSync: jest.fn(),
  readLegacyProfileScope: jest.fn(), readClaimConsumed: jest.fn(),
  writeClaimConsumed: (...a) => mockWriters.writeClaimConsumed(...a),
  readImprovedSyncConfig: jest.fn(), readUserToken: jest.fn(),
  writeUserToken: (...a) => mockWriters.writeUserToken(...a),
  migrateLegacyProfileToken: jest.fn()
}))

const routes = require('./improved-devices')

async function call (handler, body = {}) {
  let status = 200
  let sent = null
  const res = { status (c) { status = c; return this }, send (b) { sent = b; return this } }
  await handler({ params: { groupId: 'group-a', userProfileId: 'teacher-1' }, body, user: { name: 'admin' } }, res)
  return { status, body: sent }
}

const CASES = [
  ['revokeUserToken', 'writeUserToken', {}],
  ['mintUserToken', 'writeUserToken', {}],
  ['allowClaimReuse', 'writeClaimConsumed', {}],
  ['setUserTrust', 'writeUserTrust', { trustState: 'locked' }]
]

beforeEach(() => {
  for (const f of Object.values(mockWriters)) f.mockReset()
  mockWriters.readUserTrust.mockResolvedValue('trusted')
})

describe.each(CASES)('%s', (route, writer, body) => {
  it('answers 503 trust_write_failed, not ok, when the save does not land', async () => {
    mockWriters[writer].mockRejectedValue(unavailable('trust_write_failed', 'boom'))
    const res = await call(routes[route], body)
    expect(res.status).toBe(503)
    expect(res.body).toEqual({ error: 'trust_write_failed' })
  })

  it('ADMIT: answers ok when the save lands', async () => {
    mockWriters[writer].mockResolvedValue(true)
    const res = await call(routes[route], body)
    expect(res.status).toBe(200)
    expect(res.body.ok).toBe(true)
  })
})
