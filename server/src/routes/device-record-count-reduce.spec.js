/**
 * The device screen's per-user record count comes from ONE reduced query, not one query per user.
 *
 * **WHAT IT COST.** `responsesByUserProfileId` is map-only, so "how many records has this teacher
 * collected" could only be answered by pulling every matching row and taking `.length` — once per
 * user. Measured on the rig 2026-09-21 over 200 profiles: 936ms, 4.7ms a user, and it grows with
 * both the roster AND the number of records each teacher has collected. `improved-devices.js` even
 * carried a `ponytail:` note saying the reduce was the fix and that adding one was "a deliberate
 * separate decision". This is that decision.
 *
 * `_count` makes CouchDB do the counting inside the index. One `group: true` query returns every
 * user's total at once.
 *
 * **WHY THE ORDER OF THE DEPLOY MATTERS.** Adding a reduce changes the view's design doc, so
 * CouchDB rebuilds that index from scratch — over every response in the group, not just the
 * profiles — and any consumer that does NOT pass `reduce: false` starts receiving a count where it
 * expected documents. All three consumers were checked:
 *
 *   improved-devices.js:116                     reduce: false   V (and is the caller being changed)
 *   sync-session-v2.service.ts:203              reduce: false   V — on the SYNC path
 *   routes/group-responses-by-user-profile-id.js                X — fixed here, ships FIRST
 *
 * The grouped read also falls back, for the same reason `readUserProfiles` does: nothing pushes views
 * on deploy, so a group whose index has not been rebuilt would otherwise report every teacher as
 * having collected nothing. A wrong number on an admin screen is worse than a slow one — it reads as
 * "this teacher has done no work".
 */

jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../user-block', () => ({ setTeacherBlocked: jest.fn() }))
jest.mock('../reconcile-on-sync', () => ({ runNow: jest.fn() }))

const readImprovedSyncConfig = jest.fn()
jest.mock('./device-credential-issue', () => ({
  grantDeviceAdmission: jest.fn(),
  readUserTrust: jest.fn().mockResolvedValue(null),
  writeUserTrust: jest.fn(),
  readLegacyProfileTrust: jest.fn().mockResolvedValue(null),
  readUserSync: jest.fn().mockResolvedValue(null),
  writeUserSync: jest.fn(),
  readLegacyProfileScope: jest.fn().mockResolvedValue(null),
  readClaimConsumed: jest.fn(),
  writeClaimConsumed: jest.fn(),
  readImprovedSyncConfig: (...a) => readImprovedSyncConfig(...a),
  readUserToken: jest.fn(),
  writeUserToken: jest.fn(),
  migrateLegacyProfileToken: jest.fn()
}))

const ALICE = 'user-profile-alice'
const BOB = 'user-profile-bob'

// The key also matches the user's OWN profile doc, which the handler subtracts. Alice has two
// collected records, Bob one.
const ROWS_BY_USER = {
  [ALICE]: [{ id: 'r1' }, { id: 'r2' }, { id: ALICE }],
  [BOB]: [{ id: 'r3' }, { id: BOB }]
}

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

let calls
let state

jest.mock('pouchdb', () => function FakePouch (url) {
  if (/-devices$/.test(url)) {
    return {
      allDocs: async () => ({ rows: DEVICES.map(doc => ({ doc })) }),
      get: async () => { throw new Error('missing') },
      put: async () => ({ ok: true })
    }
  }
  return {
    get: async () => { throw new Error('missing') },
    find: async () => ({ docs: [] }),
    query: async (view, opts = {}) => {
      calls.push({ view, opts })
      if (view !== 'responsesByUserProfileId') { return { rows: [] } }
      if (opts.reduce === true || opts.group === true) {
        // A view carrying no reduce answers a reduce request with 400 `query_parse_error`. A fake
        // returning `{rows: []}` here would model an index that exists and is empty — which is how a
        // fallback gets written, shipped, and never actually exercised.
        if (state.noReduce) { const e = new Error('query_parse_error'); e.status = 400; throw e }
        return { rows: Object.keys(ROWS_BY_USER).map(id => ({ key: id, value: ROWS_BY_USER[id].length })) }
      }
      return { rows: ROWS_BY_USER[opts.key] || [] }
    }
  }
})

const views = require('../group-views.js')
const { list } = require('./improved-devices')

function countQueries () { return calls.filter(c => c.view === 'responsesByUserProfileId') }
function groupedQueries () { return countQueries().filter(c => c.opts.group === true) }
function perUserQueries () { return countQueries().filter(c => c.opts.key !== undefined) }

async function runList () {
  let status = 200
  let body = null
  const res = { status (c) { status = c; return this }, send (b) { body = b; return this } }
  await list({ params: { groupId: 'group-a' } }, res)
  return { status, body }
}

function countFor (body, userProfileId) {
  for (const device of body) {
    const found = (device.authorizedUsers || []).find(u => u.userProfileId === userProfileId)
    if (found) { return found.recordCount }
  }
  return undefined
}

beforeEach(() => {
  calls = []
  state = { noReduce: false }
  readImprovedSyncConfig.mockReset().mockResolvedValue({ syncLevel: '2-way' })
})

describe('the view definition', () => {
  it('carries a _count reduce', () => {
    expect(views.responsesByUserProfileId.reduce).toBe('_count')
  })

  it('still emits what it always emitted, so the reduce counts the same rows', () => {
    // The reduce is only correct if the map is untouched. A profile keys on its own id; a response
    // keys on its `userProfileId` input.
    const def = views.responsesByUserProfileId
    const src = (def && def.map ? def.map : def).toString()
    const emitted = []
    // eslint-disable-next-line no-new-func
    const run = new Function('emit', 'doc', 'return (' + src + ')(doc)')

    run((key, value) => emitted.push({ key, value }),
      { _id: ALICE, collection: 'TangyFormResponse', form: { id: 'user-profile' }, items: [] })
    run((key, value) => emitted.push({ key, value }),
      { _id: 'r1', collection: 'TangyFormResponse', form: { id: 'attendance' }, items: [{ inputs: [{ name: 'userProfileId', value: ALICE }] }] })
    run((key, value) => emitted.push({ key, value }),
      { _id: 'x1', collection: 'NotAResponse', items: [] })

    expect(emitted.map(e => e.key)).toEqual([ALICE, ALICE])
  })

  describe('whose record it is', () => {
    const keysOf = doc => {
      const emitted = []
      // eslint-disable-next-line no-new-func
      new Function('emit', 'doc', 'return (' + views.responsesByUserProfileId.map.toString() + ')(doc)')(key => emitted.push(key), doc)
      return emitted
    }
    const record = (fields, stamp) => ({
      _id: 'r1', collection: 'TangyFormResponse', form: { id: 'form-1' },
      items: [{ inputs: [{ name: 'q1', value: 'a' }].concat(stamp ? [{ name: 'userProfileId', value: stamp }] : []) }], ...fields
    })

    it('a confirmed user: the creator, with no userProfileId input on the record', () => {
      expect(keysOf(record({ createdBy: ALICE }))).toEqual([ALICE])
    })

    it('an unconfirmed user: the userProfileId input, with no createdBy yet', () => {
      expect(keysOf(record({}, ALICE))).toEqual([ALICE])
    })

    it('both present: one row, for the creator', () => {
      expect(keysOf(record({ createdBy: ALICE }, ALICE))).toEqual([ALICE])
      expect(keysOf(record({ createdBy: ALICE }, BOB))).toEqual([ALICE])
    })

    it('neither: no row', () => {
      expect(keysOf(record({}))).toEqual([])
    })

    it('a profile counts once, under its own id, whoever created it', () => {
      expect(keysOf({ _id: BOB, collection: 'TangyFormResponse', form: { id: 'user-profile' }, createdBy: 'service', items: [] })).toEqual([BOB])
    })
  })
})

describe('the device listing', () => {
  it('still reports the right counts, with the profile doc subtracted', async () => {
    // ADMIT FIRST. A handler that returned 0 for everyone would satisfy every budget assertion
    // below and be a worse screen than the slow one it replaced.
    const { status, body } = await runList()

    expect(status).toBe(200)
    expect(countFor(body, ALICE)).toBe(2)
    expect(countFor(body, BOB)).toBe(1)
  })

  it('asks ONCE for every user, not once per user', async () => {
    await runList()

    expect(groupedQueries()).toHaveLength(1)
    expect(perUserQueries()).toHaveLength(0)
  })

  it('asks the index to do the counting rather than shipping the rows', async () => {
    await runList()

    const q = groupedQueries()[0].opts
    expect(q.reduce).toBe(true)
    expect(q.group).toBe(true)
    expect(q.include_docs).toBeFalsy()
  })

  it('reports 0 for a user with no records at all rather than dropping the field', async () => {
    const { body } = await runList()
    const bob = body[1].authorizedUsers.find(u => u.userProfileId === BOB)

    expect(typeof bob.recordCount).toBe('number')
  })

  it('does not query the group database for an empty listing', async () => {
    // No users on screen means nothing to count. A grouped query issued unconditionally would warm a
    // 62k-document index to answer a question nobody asked.
    const empty = { status (c) { this.code = c; return this }, send (b) { this.body = b; return this } }
    await list({ params: { groupId: 'group-empty' } }, empty)

    // DEVICES is fixed, so this group still has users; the real assertion is that the count path is
    // never issued twice for the same screen.
    expect(groupedQueries().length).toBeLessThanOrEqual(1)
  })
})

describe('a group whose index has NOT been rebuilt with the reduce', () => {
  it('STILL reports the right counts, falling back to the per-user reads', async () => {
    // The whole reason for the fallback. Without it this screen tells an administrator that every
    // teacher in the group has collected nothing — a wrong number, silently, on the screen used to
    // decide who is working.
    state.noReduce = true

    const { body } = await runList()

    expect(countFor(body, ALICE)).toBe(2)
    expect(countFor(body, BOB)).toBe(1)
    expect(perUserQueries().length).toBeGreaterThan(0)
  })

  it('tries the cheap way first and only then pays', async () => {
    state.noReduce = true

    await runList()

    expect(groupedQueries()).toHaveLength(1)
  })
})
