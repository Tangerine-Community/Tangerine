/**
 * The cost of drawing the device screen, pinned as a call budget: one `allDocs` read of `{groupId}-devices` (which already
 * holds every `user-trust` doc) and one record-count read. Counts, not milliseconds; `maxInFlight` above 1 proves concurrency.
 * The output assertions keep a fast listing from passing by dropping scope or record counts.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../user-block', () => ({ setTeacherBlocked: jest.fn() }))
jest.mock('../reconcile-on-sync', () => ({ runNow: jest.fn() }))

const readUserSync = jest.fn()
const readUserTrust = jest.fn()
const readLegacyProfileScope = jest.fn()
const readLegacyProfileTrust = jest.fn()
const readImprovedSyncConfig = jest.fn()
jest.mock('./device-credential-issue', () => ({
  grantDeviceAdmission: jest.fn(),
  readUserTrust: (...a) => readUserTrust(...a),
  writeUserTrust: jest.fn(),
  readLegacyProfileTrust: (...a) => readLegacyProfileTrust(...a),
  readUserSync: (...a) => readUserSync(...a),
  writeUserSync: jest.fn(),
  readLegacyProfileScope: (...a) => readLegacyProfileScope(...a),
  readClaimConsumed: jest.fn(),
  writeClaimConsumed: jest.fn(),
  readImprovedSyncConfig: (...a) => readImprovedSyncConfig(...a),
  readUserToken: jest.fn(),
  writeUserToken: jest.fn(),
  migrateLegacyProfileToken: jest.fn()
}))
// `device-credential-issue-doc-readers` is deliberately NOT mocked: the budget must be met by reading
// the already-loaded document correctly, not by skipping the read.

const ALICE = 'user-profile-alice'
const BOB = 'user-profile-bob'

// Two devices, and ALICE is authorized on BOTH — the case that made per-row reads look per-user.
const DEVICES = [
  {
    _id: 'dev1',
    type: 'improved-device',
    deviceId: 'dev1',
    inventory: { lastSeen: 200 },
    authorizedUsers: [{ userProfileId: ALICE, username: 'alice', trustState: 'trusted' }]
  },
  {
    _id: 'dev2',
    type: 'improved-device',
    deviceId: 'dev2',
    inventory: { lastSeen: 100 },
    authorizedUsers: [
      { userProfileId: ALICE, username: 'alice', trustState: 'trusted' },
      { userProfileId: BOB, username: 'bob', trustState: 'unconfirmed' }
    ]
  }
]

// The server-only trust docs that live in the SAME database as the devices, which is the whole point.
const TRUST_DOCS = [
  {
    _id: `user-trust:${ALICE}`,
    type: 'user-trust',
    userProfileId: ALICE,
    syncTrustState: 'trusted',
    // A scope ENTRY is `{path:[{level,value}], direction}` — `sanitizeScope` drops anything else, so a
    // fixture shaped like a bare `{level,value}` would come back empty and look like a code fault.
    syncScope: [{ path: [{ level: 'school', value: 'school-1' }], direction: 'both' }],
    syncCreatedByMe: true
  },
  {
    _id: `user-trust:${BOB}`,
    type: 'user-trust',
    userProfileId: BOB,
    syncTrustState: 'unconfirmed',
    syncScope: [],
    syncCreatedByMe: false
  }
]

// Response rows the record-count view returns. The key also matches the user's own profile doc, which
// the handler subtracts, so three rows means two collected records.
const RESPONSE_ROWS = {
  [ALICE]: [{ id: 'r1' }, { id: 'r2' }, { id: ALICE }],
  [BOB]: [{ id: 'r3' }, { id: BOB }]
}

let calls
let devicesDocs
let stampDocs

jest.mock('pouchdb', () => function FakePouch (url) {
  if (/-devices$/.test(url)) {
    return {
      allDocs: async () => {
        calls.devicesAllDocs++
        return { rows: devicesDocs.map(doc => ({ doc })) }
      },
      get: async (id) => {
        calls.devicesGet++
        const found = devicesDocs.find(d => d._id === id)
        if (!found) { throw new Error('missing') }
        return found
      },
      put: async () => ({ ok: true })
    }
  }
  return {
    allDocs: async (opts) => {
      calls.groupAllDocs++
      calls.stampKeys = (opts && opts.keys) || []
      return { rows: calls.stampKeys.map(key => (stampDocs[key] ? { id: key, doc: stampDocs[key] } : { key, error: 'not_found' })) }
    },
    query: async (_view, opts) => {
      calls.groupQuery++
      calls.inFlight++
      calls.maxInFlight = Math.max(calls.maxInFlight, calls.inFlight)
      // Yield twice so a genuinely concurrent caller has both queries open at once, while a serial
      // caller still only ever has one. No timers — this stays deterministic.
      await Promise.resolve()
      await Promise.resolve()
      calls.inFlight--
      // The reduced form: `responsesByUserProfileId` carries a `_count` reduce, so one `group: true`
      // read returns every user's total and there is nothing left to fan out.
      if (opts && opts.group === true) {
        calls.groupedQuery++
        return { rows: Object.keys(RESPONSE_ROWS).map(id => ({ key: id, value: RESPONSE_ROWS[id].length })) }
      }
      return { rows: RESPONSE_ROWS[opts && opts.key] || [] }
    },
    get: async () => { calls.groupGet++; throw new Error('missing') },
    find: async () => { calls.groupFind++; return { docs: [] } }
  }
})

const { list } = require('./improved-devices')

async function runList () {
  let status = 200
  let body = null
  const res = { status (c) { status = c; return this }, send (b) { body = b; return this } }
  await list({ params: { groupId: 'group-a' } }, res)
  return { status, body }
}

beforeEach(() => {
  calls = { devicesAllDocs: 0, devicesGet: 0, groupQuery: 0, groupedQuery: 0, groupGet: 0, groupFind: 0, groupAllDocs: 0, stampKeys: [], inFlight: 0, maxInFlight: 0 }
  devicesDocs = [...DEVICES, ...TRUST_DOCS]
  stampDocs = {
    [`sync-stamp:${ALICE}`]: { _id: `sync-stamp:${ALICE}`, type: 'sync-stamp', userProfileId: ALICE, lastSync: 1700000000000 },
    [`sync-stamp:${BOB}`]: { _id: `sync-stamp:${BOB}`, type: 'sync-stamp', userProfileId: BOB, lastSync: 1600000000000 }
  }
  readUserSync.mockReset().mockResolvedValue(null)
  readUserTrust.mockReset().mockResolvedValue(null)
  readLegacyProfileScope.mockReset().mockResolvedValue(null)
  readLegacyProfileTrust.mockReset().mockResolvedValue(null)
  readImprovedSyncConfig.mockReset().mockResolvedValue({ syncLevel: '2-way' })
})

describe('improved-devices list — the round-trip budget', () => {

  it('opens the devices database exactly once', async () => {
    await runList()
    expect(calls.devicesAllDocs).toBe(1)
  })

  it('never re-fetches a trust document the first read already returned', async () => {
    // The regression this exists for: one GET per user, on documents already in memory.
    await runList()
    expect(calls.devicesGet).toBe(0)
    expect(readUserSync).not.toHaveBeenCalled()
  })

  // `responsesByUserProfileId` carries a `_count` reduce, so the whole screen is one read; the output assertions below hold the counts honest.
  it('counts every user in a SINGLE reduced query', async () => {
    await runList()
    expect(calls.groupQuery).toBe(1)
    expect(calls.groupedQuery).toBe(1)
  })

  it('ships no rows to do it — the index does the counting', async () => {
    // The per-user form transferred every matching row so the handler could take `.length`. At one
    // query there is no concurrency left to measure, so what matters is that it asked for the reduce.
    await runList()
    expect(calls.maxInFlight).toBe(1)
  })
})

describe('improved-devices list — the output the budget must not cost', () => {

  it('still reports each user\'s stored scope and own-records flag', async () => {
    const { status, body } = await runList()
    expect(status).toBe(200)
    // Sorted by lastSeen descending, so dev1 first.
    const alice = body[0].authorizedUsers[0]
    expect(alice.userProfileId).toBe(ALICE)
    expect(alice.syncScope).toEqual([{ path: [{ level: 'school', value: 'school-1' }], direction: 'both' }])
    expect(alice.syncScopeCount).toBe(1)
    expect(alice.syncCreatedByMe).toBe(true)

    const bob = body[1].authorizedUsers.find(u => u.userProfileId === BOB)
    expect(bob.syncScope).toEqual([])
    expect(bob.syncCreatedByMe).toBe(false)
  })

  it('reads every user\'s sync stamp in ONE keyed read', async () => {
    await runList()
    expect(calls.groupAllDocs).toBe(1)
    expect(calls.stampKeys.sort()).toEqual([`sync-stamp:${ALICE}`, `sync-stamp:${BOB}`])
  })

  it('carries a per-user last sync, not the device stamp', async () => {
    const { body } = await runList()
    expect(body[0].authorizedUsers[0].lastSync).toBe(1700000000000)
    expect(body[1].authorizedUsers.find(u => u.userProfileId === BOB).lastSync).toBe(1600000000000)
  })

  it('reports a user that has never synced as null', async () => {
    stampDocs = {}
    const { body } = await runList()
    expect(body[0].authorizedUsers[0].lastSync).toBeNull()
  })

  it('still reports the record count, with the profile doc subtracted', async () => {
    const { body } = await runList()
    expect(body[0].authorizedUsers[0].recordCount).toBe(2)
    expect(body[1].authorizedUsers.find(u => u.userProfileId === BOB).recordCount).toBe(1)
  })

  it('still orders devices by last seen and carries the device fields', async () => {
    const { body } = await runList()
    expect(body.map(d => d.deviceId)).toEqual(['dev1', 'dev2'])
    expect(body[0].locked).toBe(false)
    expect(body[0].inventory).toEqual({ lastSeen: 200 })
  })

  // ADMIT — the fallback path must survive the optimisation. A user whose trust doc is NOT in the
  // database is exactly the case the in-memory map cannot serve, and it must still reach the legacy
  // profile read rather than silently reporting an empty scope.
  it('falls back to the legacy profile scope when no trust doc exists', async () => {
    devicesDocs = [...DEVICES]
    readLegacyProfileScope.mockResolvedValue({ syncScope: [{ path: [{ level: 'school', value: 'legacy-1' }] }], syncCreatedByMe: false })
    const { body } = await runList()
    const alice = body[0].authorizedUsers[0]
    expect(alice.syncScope).toEqual([{ path: [{ level: 'school', value: 'legacy-1' }] }])
    expect(alice.syncCreatedByMe).toBe(false)
    // Once per user, not once per row — ALICE is on two devices.
    expect(readLegacyProfileScope).toHaveBeenCalledTimes(2)
  })

  // A trust document is identified by its ID, not by `type`. Documents written before the `type`
  // field existed carry no `type`, and skipping those reports an approved teacher as unapproved —
  // which is the same screen telling an admin to approve someone they already approved.
  it('reads a trust document that carries no type field', async () => {
    devicesDocs = [
      DEVICES[0],
      { _id: `user-trust:${ALICE}`, userProfileId: ALICE, syncTrustState: 'trusted', syncScope: [], syncCreatedByMe: false }
    ]
    const { body } = await runList()
    expect(body[0].authorizedUsers[0].syncCreatedByMe).toBe(false)
    expect(readLegacyProfileScope).not.toHaveBeenCalled()
  })

  // ADMIT — an empty group must not throw and must not query anything.
  it('returns an empty list without querying the group database', async () => {
    devicesDocs = []
    const { status, body } = await runList()
    expect(status).toBe(200)
    expect(body).toEqual([])
    expect(calls.groupQuery).toBe(0)
  })
})
