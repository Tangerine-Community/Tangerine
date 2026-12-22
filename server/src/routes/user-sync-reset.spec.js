/**
 * "Overwrite all users' configured options": reset of every per-user sync override. `syncScope` is emptied, never
 * deleted (the pull scope would fall back to the client-writable profile); `syncCreatedByMe` is deleted (follow
 * group posture); `syncTrustState` is untouched. `accessUserIds` is roster output, not a user setting.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: jest.fn(async () => {}) }))

const stores = new Map()
const allDocsCalls = []
let failNextBulk = false
const conflictIds = new Set()
// The group's improved-sync config, read through `readImprovedSyncConfig` off the groups meta DB.
let groupConfig = { syncLevel: '2-way' }

function docsOf (dbName) {
  if (!stores.has(dbName)) { stores.set(dbName, new Map()) }
  return stores.get(dbName)
}

// A PouchDB stand-in that honours the allDocs RANGE and the paging cursor. A mock that answered every
// request with the whole store would let a non-advancing loop pass every count-based assertion here.
jest.mock('pouchdb', () => function FakePouch (url) {
  const dbName = String(url).split('/').pop()
  return {
    // The groups meta DB is read for one document -- the group's config -- by readImprovedSyncConfig.
    async get (id) {
      if (groupConfig === null) { throw new Error('missing') }
      return { _id: id, config: { improvedSync: groupConfig } }
    },
    async allDocs (opts = {}) {
      allDocsCalls.push({ dbName, startkey: opts.startkey, endkey: opts.endkey, limit: opts.limit })
      const ids = [...docsOf(dbName).keys()].sort()
      const inRange = ids.filter(id =>
        (opts.startkey === undefined || id >= opts.startkey) &&
        (opts.endkey === undefined || id <= opts.endkey))
      const page = opts.limit ? inRange.slice(0, opts.limit) : inRange
      return { rows: page.map(id => ({ id, doc: JSON.parse(JSON.stringify(docsOf(dbName).get(id))) })) }
    },
    async bulkDocs (docs) {
      if (failNextBulk) { failNextBulk = false; throw new Error('conflict') }
      // Real PouchDB/CouchDB semantics: resolves with ONE OUTCOME PER DOCUMENT, and a per-document
      // failure is a row in that array, not a rejection.
      return docs.map(d => {
        if (conflictIds.has(d._id)) { return { id: d._id, error: 'conflict', reason: 'Document update conflict.' } }
        docsOf(dbName).set(d._id, JSON.parse(JSON.stringify(d)))
        return { ok: true, id: d._id, rev: '2-x' }
      })
    }
  }
})

const { clearAllUserSyncSettings } = require('./device-credential-issue')

const GROUP = 'group-a'
const DEVICES = `${GROUP}-devices`

const ENTRY = { locationListId: 'l1', path: [{ level: 'Region', value: 'r1' }], direction: 'both', subtree: true }

function trustDoc (id, extra = {}) {
  return { _id: `user-trust:${id}`, type: 'user-trust', userProfileId: id, syncTrustState: 'trusted', ...extra }
}

const stored = id => docsOf(DEVICES).get(`user-trust:${id}`)

beforeEach(() => {
  stores.clear()
  allDocsCalls.length = 0
  failNextBulk = false
  conflictIds.clear()
  groupConfig = { syncLevel: '2-way' }
  process.env.T_COUCHDB_ENDPOINT = 'http://couch/'
})

describe('clearAllUserSyncSettings', () => {
  test('empties the scope rather than deleting it, so the client-writable profile is never re-read', async () => {
    docsOf(DEVICES).set('user-trust:u1', trustDoc('u1', { syncScope: [ENTRY] }))

    await clearAllUserSyncSettings(GROUP)

    // THE SECURITY POINT. An absent `syncScope` sends `resolvePullScope` back to the group-DB profile,
    // which the device itself can write.
    expect(Array.isArray(stored('u1').syncScope)).toBe(true)
    expect(stored('u1').syncScope).toEqual([])
  })

  test('deletes the own-records override, so the group posture governs again', async () => {
    docsOf(DEVICES).set('user-trust:u1', trustDoc('u1', { syncCreatedByMe: true }))

    await clearAllUserSyncSettings(GROUP)

    expect(Object.prototype.hasOwnProperty.call(stored('u1'), 'syncCreatedByMe')).toBe(false)
    expect(stored('u1').scopeResetAt).toEqual(expect.any(Number))
  })

  test('leaves trust alone — a blocked user stays blocked', async () => {
    docsOf(DEVICES).set('user-trust:u1', trustDoc('u1', { syncTrustState: 'blocked', syncCreatedByMe: false }))

    await clearAllUserSyncSettings(GROUP)

    expect(stored('u1').syncTrustState).toBe('blocked')
    expect(stored('u1').userProfileId).toBe('u1')
  })

  test('touches only trust documents, never the device rows beside them', async () => {
    docsOf(DEVICES).set('device:d1', { _id: 'device:d1', type: 'device', syncScope: [ENTRY] })
    docsOf(DEVICES).set('user-trust:u1', trustDoc('u1', { syncScope: [ENTRY] }))

    const out = await clearAllUserSyncSettings(GROUP)

    expect(out.reset).toBe(1)
    // A device row that happens to carry a similarly-named field is not a user setting.
    expect(docsOf(DEVICES).get('device:d1').syncScope).toEqual([ENTRY])
    const range = allDocsCalls.find(c => c.dbName === DEVICES)
    expect(range.startkey).toBe('user-trust:')
    expect(range.endkey.startsWith('user-trust:')).toBe(true)
  })

  test('ADMIT CASE: a user already at the group default is not rewritten', async () => {
    // Pressing the button twice must not churn every document, because each rewrite that changes a
    // scope is a re-onboard on a real tablet.
    docsOf(DEVICES).set('user-trust:u1', trustDoc('u1', { syncScope: [] }))
    docsOf(DEVICES).set('user-trust:u2', trustDoc('u2'))

    const out = await clearAllUserSyncSettings(GROUP)

    expect(out.reset).toBe(0)
    expect(stored('u1').scopeResetAt).toBeUndefined()
    expect(stored('u2').scopeResetAt).toBeUndefined()
  })

  test('ADMIT CASE: a group with no trust documents at all is a no-op, not a crash', async () => {
    expect(await clearAllUserSyncSettings(GROUP)).toEqual({ reset: 0, resyncing: 0, reonboarding: 0 })
  })

  test('a failure is REPORTED, not swallowed', async () => {
    // Not best-effort: an admin is told what happened, so a failure must surface. Idempotent, so retry.
    docsOf(DEVICES).set('user-trust:u1', trustDoc('u1', { syncCreatedByMe: true }))
    failNextBulk = true

    await expect(clearAllUserSyncSettings(GROUP)).rejects.toThrow('conflict')
    expect(stored('u1').syncCreatedByMe).toBe(true)
  })

  test('a PER-DOCUMENT failure is reported too, not counted as a success', async () => {
    // - `bulkDocs` does not throw on a per-document failure: a conflict arrives as `{id, error: 'conflict'}`
    // in the resolved array, so the reset must inspect it or it reports conflicted users as reset.
    docsOf(DEVICES).set('user-trust:u1', trustDoc('u1', { syncCreatedByMe: true }))
    docsOf(DEVICES).set('user-trust:u2', trustDoc('u2', { syncCreatedByMe: true }))
    conflictIds.add('user-trust:u2')

    await expect(clearAllUserSyncSettings(GROUP)).rejects.toThrow(/conflict/i)

    // The one that succeeded stays reset — the pass is idempotent, so pressing save again finishes u2.
    expect(Object.prototype.hasOwnProperty.call(stored('u1'), 'syncCreatedByMe')).toBe(false)
    expect(stored('u2').syncCreatedByMe).toBe(true)
  })

  test('DRY RUN writes nothing and reports what would happen', async () => {
    docsOf(DEVICES).set('user-trust:u1', trustDoc('u1', { syncScope: [ENTRY] }))

    const out = await clearAllUserSyncSettings(GROUP, { dryRun: true })

    expect(out.reset).toBe(1)
    expect(stored('u1').syncScope).toEqual([ENTRY])
    expect(stored('u1').scopeResetAt).toBeUndefined()
  })

  test('counts the EFFECTIVE blast radius, not the number of documents it rewrites', async () => {
    // The count is devices affected, not documents with an override: an override already agreeing with
    // the group posture changes nothing. Group is 1-way, so the own-records default is OFF.
    groupConfig = { syncLevel: '1-way' }
    docsOf(DEVICES).set('user-trust:scoped', trustDoc('scoped', { syncScope: [ENTRY] }))
    docsOf(DEVICES).set('user-trust:differs', trustDoc('differs', { syncCreatedByMe: true }))
    docsOf(DEVICES).set('user-trust:agrees', trustDoc('agrees', { syncCreatedByMe: false }))

    const out = await clearAllUserSyncSettings(GROUP, { dryRun: true })

    // All three documents carry an override and would be rewritten.
    expect(out.reset).toBe(3)
    // But only two users see their selector change...
    expect(out.resyncing).toBe(2)
    // ...and only the scoped one destroys and rebuilds her local database, because only a change to
    // `deviceSyncLocations` is what the device reads as a scope change.
    expect(out.reonboarding).toBe(1)
  })

  test('a two-way group flips which own-records overrides matter', async () => {
    // ADMIT CASE for the posture arithmetic: the same two documents, opposite group posture, opposite
    // answer. A count that ignored the posture would report the same number both ways.
    groupConfig = { syncLevel: '2-way' }
    docsOf(DEVICES).set('user-trust:differs', trustDoc('differs', { syncCreatedByMe: false }))
    docsOf(DEVICES).set('user-trust:agrees', trustDoc('agrees', { syncCreatedByMe: true }))

    const out = await clearAllUserSyncSettings(GROUP, { dryRun: true })

    expect(out.reset).toBe(2)
    expect(out.resyncing).toBe(1)
    expect(out.reonboarding).toBe(0)
  })

  test('the real run reports the same numbers it predicted', async () => {
    groupConfig = { syncLevel: '1-way' }
    docsOf(DEVICES).set('user-trust:scoped', trustDoc('scoped', { syncScope: [ENTRY] }))
    docsOf(DEVICES).set('user-trust:agrees', trustDoc('agrees', { syncCreatedByMe: false }))

    const predicted = await clearAllUserSyncSettings(GROUP, { dryRun: true })
    const actual = await clearAllUserSyncSettings(GROUP)

    expect(actual).toEqual(predicted)
    expect(stored('scoped').syncScope).toEqual([])
  })

  test('pages, and the cursor advances', async () => {
    // 1200 users is three pages of 500. A loop that re-requested page one would reset the same 500
    // users forever and still return a plausible-looking number.
    for (let i = 0; i < 1200; i++) {
      const id = `u${String(i).padStart(4, '0')}`
      docsOf(DEVICES).set(`user-trust:${id}`, trustDoc(id, { syncCreatedByMe: true }))
    }

    const out = await clearAllUserSyncSettings(GROUP)

    expect(out.reset).toBe(1200)
    const ranges = allDocsCalls.filter(c => c.dbName === DEVICES)
    expect(ranges.length).toBeGreaterThan(1)
    expect(Math.max(...ranges.map(r => r.limit))).toBeLessThanOrEqual(500)
    expect(new Set(ranges.map(r => r.startkey)).size).toBe(ranges.length)
    // Every user, not just the first page.
    expect(Object.prototype.hasOwnProperty.call(stored('u1199'), 'syncCreatedByMe')).toBe(false)
  })
})
