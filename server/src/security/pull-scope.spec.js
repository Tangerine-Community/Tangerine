/**
 * Server-side pull scoping: `docInPullScope` evaluates the same `$or` clauses as the client selector on the
 * server, per document, before it is put on the wire. See `docs/security/pull-scope-enforcement.md`.
 */
const { docInPullScope, resolveSyncDetails } = require('./pull-scope.js')

const ME = 'user-profile-me'
const OTHER = 'user-profile-other'

// The shape `resolveSyncDetails` returns: an upload-only user with `+own records` (the common
// improved case — `pullOwnRecordsOnly`).
const OWN_ONLY = {
  createdByUserId: ME,
  pullOwnRecordsOnly: true,
  deviceSyncLocations: [],
  collectedAtLocations: [],
  syncCreatedByMe: true,
  formInfos: []
}

const SCOPED = {
  createdByUserId: ME,
  pullOwnRecordsOnly: false,
  deviceSyncLocations: [{ value: [{ level: 'School', value: 'school-a' }] }],
  collectedAtLocations: [],
  syncCreatedByMe: true,
  formInfos: [
    { id: 'reading', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } }
  ]
}

describe('docInPullScope', () => {
  it('lets a user read a record they created', () => {
    expect(docInPullScope({ _id: 'r1', createdBy: ME }, OWN_ONLY)).toBe(true)
  })

  it('REFUSES another user\'s record — the whole point', () => {
    expect(docInPullScope({ _id: 'r2', createdBy: OTHER }, OWN_ONLY)).toBe(false)
  })

  it('refuses a record with no provenance at all', () => {
    // An unstamped record matches no clause. It is not readable by anyone on this axis, which is
    // the safe direction: `createdBy` is written by the collecting device, and the backfill in
    // `sync-session-v2.service.ts` is what makes a user's own history reachable.
    expect(docInPullScope({ _id: 'r3' }, OWN_ONLY)).toBe(false)
  })

  it('lets a user read their own profile doc', () => {
    expect(docInPullScope({ _id: ME }, OWN_ONLY)).toBe(true)
  })

  it('refuses ANOTHER user\'s profile doc', () => {
    expect(docInPullScope({ _id: OTHER, form: { id: 'user-profile' } }, OWN_ONLY)).toBe(false)
  })

  it('honours the assignment axis (accessUserIds)', () => {
    expect(docInPullScope({ _id: 'student-1', accessUserIds: [OTHER, ME] }, OWN_ONLY)).toBe(true)
    expect(docInPullScope({ _id: 'student-2', accessUserIds: [OTHER] }, OWN_ONLY)).toBe(false)
  })

  it('honours the location axis for a scoped user', () => {
    const inScope = { _id: 'r4', form: { id: 'reading' }, location: { School: 'school-a' }, createdBy: OTHER }
    const outOfScope = { _id: 'r5', form: { id: 'reading' }, location: { School: 'school-b' }, createdBy: OTHER }
    expect(docInPullScope(inScope, SCOPED)).toBe(true)
    expect(docInPullScope(outOfScope, SCOPED)).toBe(false)
  })

  it('refuses a form that is not pull-enabled even inside the location', () => {
    const doc = { _id: 'r6', form: { id: 'secret' }, location: { School: 'school-a' }, createdBy: OTHER }
    expect(docInPullScope(doc, SCOPED)).toBe(false)
  })

  it('refuses everything when the scope could not be resolved', () => {
    // `resolveProfileScope` fails closed, and so must this: no axes ⇒ nothing but the user's own.
    const none = { createdByUserId: null, pullOwnRecordsOnly: true, deviceSyncLocations: [], collectedAtLocations: [], formInfos: [] }
    expect(docInPullScope({ _id: 'r7', createdBy: ME }, none)).toBe(false)
    expect(docInPullScope({ _id: 'r7' }, none)).toBe(false)
  })

  it('never lets a design document through', () => {
    // `_design/*` is not user data and no clause should match it, but assert it explicitly: a
    // design doc carries the map functions and the roster guard.
    expect(docInPullScope({ _id: '_design/roster-guard', createdBy: ME }, OWN_ONLY)).toBe(false)
  })

  it('is the SAME clause set the client builds', () => {
    // If the two ever diverge, the client's copy is the one that stops being the security control.
    const { getPullSelector } = require('../../../shared/sync/pull-selector.js')
    const selector = getPullSelector(OWN_ONLY, 'client')
    const doc = { _id: 'r8', createdBy: ME }
    const clientWould = selector.$or.some(clause =>
      require('../../../shared/sync/pull-selector.js').docMatchesFlatClause(doc, clause))
    expect(docInPullScope(doc, OWN_ONLY)).toBe(clientWould)
  })
})

describe('resolveSyncDetails', () => {
  it('is a function the route can call with a group and a profile id', () => {
    expect(typeof resolveSyncDetails).toBe('function')
  })
})
