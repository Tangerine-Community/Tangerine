/**
 * `ensureTrust`: what an import may do to an existing trust document. Anything on record wins, except
 * that re-activating a teacher lifts the block here (no separate "restore" pass).
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const trustStore = new Map()
const puts = []

jest.mock('../../../routes/device-credential-issue.js', () => ({
  trustDocId: (userProfileId) => `user-trust:${userProfileId}`,
  ensureDevicesDb: jest.fn(async () => {}),
  devicesDb: () => ({
    get: async (id) => {
      if (!trustStore.has(id)) throw Object.assign(new Error('missing'), { status: 404 })
      return JSON.parse(JSON.stringify(trustStore.get(id)))
    },
    put: async (doc) => {
      // Another writer got there first (the sync-start `accessRevision` bump, a credential issue):
      // it changes the stored doc and this put loses with a 409, as CouchDB would answer.
      if (global.__trustRaceOnce) {
        delete global.__trustRaceOnce
        trustStore.set(doc._id, Object.assign({}, trustStore.get(doc._id) || { _id: doc._id }, { accessRevision: 7 }))
        throw Object.assign(new Error('Document update conflict'), { status: 409, name: 'conflict' })
      }
      puts.push(JSON.parse(JSON.stringify(doc))); trustStore.set(doc._id, doc); return { ok: true }
    }
  })
}))
jest.mock('../../../routes/group-accounts.js', () => ({
  accountsDb: () => ({}),
  ensureAccountsDb: async () => {},
  readAccountByProfile: async () => null,
  accountDocId: (u) => `account:${u}`,
  normalizeUsername: (u) => String(u || '').toLowerCase()
}))

const { ensureTrust } = require('./teacher-credentials')

const GROUP = 'g1'
const PROFILE = 'user-profile-amina'
const DOC = `user-trust:${PROFILE}`
// The shape the import passes: location-list nodes are {level, id, label} (teachers.js resolves them).
const SCHOOL = [{ level: 'School', id: 'SKMMS265', label: 'Kikwajuni' }]
// The same school as a stored scope path carries it: {level, value, label}.
const STORED_PATH = [{ level: 'School', value: 'SKMMS265', label: 'Kikwajuni' }]

const seed = (over) => trustStore.set(DOC, Object.assign({
  _id: DOC, type: 'user-trust', userProfileId: PROFILE
}, over))
const stored = () => trustStore.get(DOC)

beforeEach(() => {
  trustStore.clear()
  puts.length = 0
})

describe('the rule: anything already on record wins', () => {
  it('creates a trust document for a teacher who has none', async () => {
    const result = await ensureTrust(GROUP, PROFILE, 'unconfirmed', { locationPath: SCHOOL })
    expect(result).toMatchObject({ outcome: 'created', trustState: 'unconfirmed' })
    expect(stored().syncTrustState).toBe('unconfirmed')
  })

  it('does NOT knock a teacher an administrator has since trusted back to unconfirmed', async () => {
    seed({ syncTrustState: 'trusted', syncScope: [{ direction: 'up', path: STORED_PATH }] })
    const result = await ensureTrust(GROUP, PROFILE, 'unconfirmed', { locationPath: SCHOOL, archived: false })
    expect(result).toMatchObject({ outcome: 'preserved', trustState: 'trusted' })
    expect(puts).toHaveLength(0)
  })

  // Owner, 2026-11-04: "a locked or blocked or inactive that is imported as Active is trusted and active".
  it('lets a LOCKED user back in when the file says she is active', async () => {
    seed({ syncTrustState: 'locked', syncScope: [{ direction: 'up', path: STORED_PATH }] })
    const result = await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: SCHOOL, archived: false })
    expect(result).toMatchObject({ outcome: 'unblocked', trustState: 'trusted' })
    expect(stored().syncTrustState).toBe('trusted')
  })

  it('trusts an UNCONFIRMED user when the file says she is active', async () => {
    seed({ syncTrustState: 'unconfirmed', syncScope: [{ direction: 'up', path: STORED_PATH }] })
    const result = await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: SCHOOL, archived: false })
    expect(result).toMatchObject({ outcome: 'unblocked', trustState: 'trusted' })
    expect(stored().syncTrustState).toBe('trusted')
  })

  it('leaves a locked user locked when the caller omits the status', async () => {
    seed({ syncTrustState: 'locked', syncScope: [{ direction: 'up', path: STORED_PATH }] })
    const result = await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: SCHOOL })
    expect(result).toMatchObject({ outcome: 'preserved', trustState: 'locked' })
    expect(puts).toHaveLength(0)
  })

  it('repairs a stored state it does not know to unconfirmed, and reports that', async () => {
    seed({ syncTrustState: 'Trusted', syncScope: [{ direction: 'up', path: STORED_PATH }] })
    const result = await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: SCHOOL })
    expect(result).toMatchObject({ outcome: 'preserved', trustState: 'unconfirmed' })
    expect(stored().syncTrustState).toBe('unconfirmed')
  })

  it('lifts a stored state it does not know like unconfirmed when the file says she is active', async () => {
    seed({ syncTrustState: 'bogus', syncScope: [{ direction: 'up', path: STORED_PATH }] })
    const result = await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: SCHOOL, archived: false })
    expect(result).toMatchObject({ outcome: 'unblocked', trustState: 'trusted' })
    expect(stored().syncTrustState).toBe('trusted')
  })

  it('refuses to import a trust state that is not unconfirmed or trusted', async () => {
    await expect(ensureTrust(GROUP, PROFILE, 'blocked', { archived: false })).rejects.toThrow(/an import may set trust to/)
  })
})

describe('the exception: a blocked teacher the file says is ACTIVE', () => {
  const blocked = () => seed({ syncTrustState: 'blocked', syncScope: [{ direction: 'up', path: STORED_PATH }] })

  // THE REVERSAL. This file shipped saying it "will not touch a `blocked` user at all". The owner
  // overturned that on 2026-08-28; revoking the registration code at block time is what makes it safe.
  it('lets her back in', async () => {
    blocked()
    const result = await ensureTrust(GROUP, PROFILE, 'unconfirmed', { locationPath: SCHOOL, archived: false })
    expect(result).toMatchObject({ outcome: 'unblocked', trustState: 'unconfirmed' })
    expect(stored().syncTrustState).toBe('unconfirmed')
  })

  // Uses the group's own setting, so a returning teacher is treated like a newly imported one.
  // A re-import that lets her back in also clears the spent drain, else a later lock refuses her final upload.
  it('clears the spent final-drain flag when it lets her back in', async () => {
    seed({ syncTrustState: 'blocked', drained: true, drainedAt: 123, syncScope: [{ direction: 'up', path: STORED_PATH }] })
    await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: SCHOOL, archived: false })
    expect(stored().syncTrustState).toBe('trusted')
    expect(stored().drained).toBeUndefined()
    expect(stored().drainedAt).toBeUndefined()
  })

  it('leaves the drain flag alone when it keeps her blocked', async () => {
    seed({ syncTrustState: 'blocked', drained: true, syncScope: [{ direction: 'up', path: STORED_PATH }] })
    await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: SCHOOL, archived: true })
    expect(stored().drained).toBe(true)
  })

  it('restores her to whatever this group imports teachers as', async () => {
    blocked()
    await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: SCHOOL, archived: false })
    expect(stored().syncTrustState).toBe('trusted')
  })

  it('keeps her blocked when the same run ARCHIVES her', async () => {
    // The departure act blocks her a moment later; lifting it here would be the two halves fighting.
    blocked()
    const result = await ensureTrust(GROUP, PROFILE, 'unconfirmed', { locationPath: SCHOOL, archived: true })
    expect(result).toMatchObject({ outcome: 'preserved', trustState: 'blocked' })
    expect(stored().syncTrustState).toBe('blocked')
  })

  // `=== false`, NOT `!archived`. A caller that never learned the row's status must lift nothing.
  it('lifts NOTHING when the caller omits the status entirely', async () => {
    blocked()
    const result = await ensureTrust(GROUP, PROFILE, 'unconfirmed', { locationPath: SCHOOL })
    expect(result).toMatchObject({ outcome: 'preserved', trustState: 'blocked' })
    expect(stored().syncTrustState).toBe('blocked')
  })

  it('does not touch a scope an administrator already set while it unblocks her', async () => {
    blocked()
    // An administrator promotes the school the import stamped (the inline direction dropdown) -- same school.
    const promoted = [{ direction: 'down', path: [{ level: 'School', value: 'SKMMS265', label: 'Kikwajuni' }], subtree: true, collectedAt: false }]
    trustStore.get(DOC).syncScope = promoted
    await ensureTrust(GROUP, PROFILE, 'unconfirmed', { locationPath: SCHOOL, archived: false })
    expect(stored().syncScope).toEqual(promoted)
    expect(stored().syncTrustState).toBe('unconfirmed')
  })

  it('is idempotent — a second run finds her unblocked and preserves it', async () => {
    blocked()
    await ensureTrust(GROUP, PROFILE, 'unconfirmed', { locationPath: SCHOOL, archived: false })
    puts.length = 0
    const second = await ensureTrust(GROUP, PROFILE, 'unconfirmed', { locationPath: SCHOOL, archived: false })
    expect(second.outcome).toBe('preserved')
    expect(puts).toHaveLength(0)
  })
})

/**
 * An import stamps where a teacher works, not whether she downloads her own records back: that
 * belongs to the group's sync posture (`defaultSyncCreatedByMe`), so the field stays absent (a pin beats the posture).
 * Absence is safe: `userSyncFromDoc` returns null only for a doc with neither field.
 */
describe('an import does not decide own-records for a teacher', () => {
  it('stamps the scope WITHOUT inventing syncCreatedByMe', async () => {
    await ensureTrust(GROUP, PROFILE, 'unconfirmed', { locationPath: SCHOOL })
    expect(stored().syncScope).toHaveLength(1)
    expect(stored().scopeUpdatedAt).toEqual(expect.any(Number))
    expect('syncCreatedByMe' in stored()).toBe(false)
  })

  it('leaves an administrator\'s explicit choice alone', async () => {
    // The admit case: the import must not clear a real decision any more than it may invent one.
    seed({ syncCreatedByMe: true })
    await ensureTrust(GROUP, PROFILE, 'unconfirmed', { locationPath: SCHOOL })
    expect(stored().syncCreatedByMe).toBe(true)
  })

  it('leaves an explicit OFF alone too', async () => {
    seed({ syncCreatedByMe: false })
    await ensureTrust(GROUP, PROFILE, 'unconfirmed', { locationPath: SCHOOL })
    expect(stored().syncCreatedByMe).toBe(false)
  })
})

/**
 * Pinned 2026-11-09 before the multi-school change (plan Task 1): what `ensureTrust` does to a scope today.
 * These must stay green through Tasks 2-4 for a one-school person imported with the defaults.
 */
describe("today's scope rule, pinned", () => {
  it('no scope: stamps exactly one entry, direction up, subtree, collectedAt false', async () => {
    seed({ syncTrustState: 'trusted' })
    const result = await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: [{ level: 'School', id: 'SKMMS265', label: 'Kikwajuni' }], locationListId: 'locs' })
    expect(result.scope).toBe('stamped')
    expect(stored().syncScope).toEqual([{
      locationListId: 'locs',
      path: [{ level: 'School', value: 'SKMMS265', label: 'Kikwajuni' }],
      direction: 'up',
      subtree: true,
      collectedAt: false
    }])
  })

  it('scope on record, same school: preserved, nothing written', async () => {
    seed({ syncTrustState: 'trusted', syncScope: [{ path: [{ level: 'School', value: 'SKMMS265' }], direction: 'up', subtree: true, collectedAt: false }] })
    const result = await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: [{ level: 'School', id: 'SKMMS265', label: 'Kikwajuni' }] })
    expect(result.scope).toBe('preserved')
    expect(puts).toEqual([])
  })

  it("scope on record with direction 'both': preserved unchanged", async () => {
    const both = [{ path: [{ level: 'School', value: 'SKMMS265' }], direction: 'both', subtree: true, collectedAt: true }]
    seed({ syncTrustState: 'trusted', syncScope: both })
    const result = await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: [{ level: 'School', id: 'SKMMS265', label: 'Kikwajuni' }] })
    expect(result.scope).toBe('preserved')
    expect(stored().syncScope).toEqual(both)
    expect(puts).toEqual([])
  })
})

/** Plan Task 3: `ensureTrust` writes through `nextScope` (teacher-scope.js), the rule the preview uses. */
describe('ensureTrust writes the scope the scope rule decides', () => {
  const school = (id, label = id) => [{ level: 'Region', id: 'R1', label: 'R1' }, { level: 'School', id, label }]
  const stamped = (id, direction = 'up', collectedAt = false) => ({
    locationListId: 'locs', path: [{ level: 'Region', value: 'R1', label: 'R1' }, { level: 'School', value: id, label: id }],
    direction, subtree: true, collectedAt
  })

  it("location mode, two schools: two 'both' entries with collectedAt, scope 'changed'", async () => {
    seed({ syncTrustState: 'trusted', syncScope: [stamped('S1')] })
    const result = await ensureTrust(GROUP, PROFILE, 'trusted', {
      locationPaths: [school('S1'), school('S2')], locationListId: 'locs', syncMode: 'location'
    })
    expect(result.scope).toBe('changed')
    expect(result.redownload).toBe(true)
    expect(stored().syncScope).toEqual([stamped('S1', 'both', true), stamped('S2', 'both', true)])
    expect(stored().syncCreatedByMe).toBeUndefined()
  })

  it("assignment mode on a 'both' scope: back to 'up', and the tablet re-downloads", async () => {
    seed({ syncTrustState: 'trusted', syncScope: [stamped('S1', 'both', true)] })
    const result = await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: school('S1'), locationListId: 'locs', syncMode: 'assignment' })
    expect(result).toMatchObject({ scope: 'changed', redownload: true })
    expect(stored().syncScope).toEqual([stamped('S1')])
  })

  it('ADMIT: default mode, same school as an existing promoted entry: no write at all', async () => {
    seed({ syncTrustState: 'trusted', syncScope: [stamped('S1', 'down')] })
    const result = await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: school('S1'), locationListId: 'locs' })
    expect(result).toMatchObject({ scope: 'preserved', redownload: false })
    expect(puts).toEqual([])
  })

  it('Add locations: appends the new school and keeps the old one as it was', async () => {
    seed({ syncTrustState: 'trusted', syncScope: [stamped('S1', 'both', true)] })
    await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: school('S2'), locationListId: 'locs', addLocations: true })
    expect(stored().syncScope).toEqual([stamped('S1', 'both', true), stamped('S2')])
  })
})

/**
 * The trust document has other writers (access reconcile, credential issue, admin doors), so a plain
 * read-then-put could 409 or drop their field. `mutateDoc` (`util/couch-docs.js`) re-reads and re-applies.
 */
describe('a concurrent write to the trust document', () => {
  afterEach(() => { delete global.__trustRaceOnce })

  it('is retried, and the other writer’s field survives', async () => {
    seed({ syncTrustState: 'unconfirmed', syncScope: [{ direction: 'up', path: STORED_PATH }] })
    global.__trustRaceOnce = true
    const result = await ensureTrust(GROUP, PROFILE, 'trusted', { locationPath: SCHOOL, archived: false })
    expect(result).toMatchObject({ outcome: 'unblocked', trustState: 'trusted' })
    expect(stored().syncTrustState).toBe('trusted')
    expect(stored().accessRevision).toBe(7)
  })

  it('also when the document did not exist yet', async () => {
    global.__trustRaceOnce = true
    const result = await ensureTrust(GROUP, PROFILE, 'unconfirmed', { locationPath: SCHOOL })
    expect(stored().syncTrustState).toBe('unconfirmed')
    expect(stored().accessRevision).toBe(7)
    expect(result.trustState).toBe('unconfirmed')
  })
})
