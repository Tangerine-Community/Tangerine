/**
 * One document's whole life across both halves of sync: the real client rules and the real server rules
 * run against one document in device order. It reaches across `client/` on purpose (ts-jest is configured).
 */
const { validateDocUpdateSource } = require('./validate-doc-update.js')
const { docInPullScope } = require('./pull-scope.js')
const { stampFor } = require('../../../client/src/app/sync/steward-stamp.ts')
const { preserveProvenance } = require('../../../client/src/app/class/_services/preserve-provenance.ts')
const { isPushableDoc } = require('../../../client/src/app/sync/push-doc-filter.ts')
const { healImmutableStampErrors } = require('../../../client/src/app/sync/heal-provenance.ts')

const validate = validateDocUpdateSource()

const TEACHER_A = 'user-profile-teacher-a'
const TEACHER_B = 'user-profile-teacher-b'
const STRANGER = 'user-profile-stranger'

/** How the proxy authenticates a device upstream: the pushing user's identity is a CouchDB role. */
const asUser = (profileId) => ({ name: `sync-${profileId}`, roles: ['tangerine-sync', `createdBy-${profileId}`] })
/** The legacy device path carries no identity, so the provenance rule has nothing to enforce. */
const asLegacyDevice = { name: 'device-1', roles: ['tablet-user'] }

const stewardLocation = { School: 'school-a' }

const READING = { id: 'reading', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } }

/** An upload-only teacher: her own records, her own profile, plus anything assigned to her. */
const sessionFor = (profileId) => ({
  createdByUserId: profileId,
  userProfileId: profileId,
  pullOwnRecordsOnly: true,
  deviceSyncLocations: [],
  collectedAtLocations: [],
  syncCreatedByMe: true,
  formInfos: [READING]
})

/**
 * The device's write pipeline, in the order `saveDoc` then the pre-push stamper run it.
 * `serverCopy` is what the group database already holds, which is what an upsert reads back.
 */
async function deviceWrite (doc, { userId, serverCopy = null, preserve = true }) {
  const db = {
    get: async (id) => {
      if (!serverCopy || serverCopy._id !== id) { throw { status: 404 } }
      return { ...serverCopy }
    }
  }
  const saved = preserve ? await preserveProvenance({ ...doc }, db) : { ...doc }
  return stampFor(saved, { stewardLocation, userId }) || saved
}

/** A `student-log` row as the Teach writer rebuilds it: a fresh object carrying only `_rev`. */
const rebuiltLog = (rev) => {
  const doc = {
    _id: 'student-log_child-1_curriculum-1_item-1',
    collection: 'TangyFormResponse',
    form: { id: 'reading' },
    type: 'student-log',
    accessUserIds: [TEACHER_A, TEACHER_B]
  }
  if (rev) { doc._rev = rev }
  return doc
}

describe('a shared row, two teachers, one group', () => {

  it('teacher A creates it: stamped as hers, accepted, delivered back to her', async () => {
    const created = await deviceWrite(rebuiltLog(), { userId: TEACHER_A })
    expect(created.createdBy).toBe(TEACHER_A)
    expect(created.collectedAt).toEqual(stewardLocation)
    expect(isPushableDoc(created)).toBe(true)
    expect(() => validate(created, null, asUser(TEACHER_A))).not.toThrow()
    expect(docInPullScope(created, sessionFor(TEACHER_A))).toBe(true)
  })

  it('teacher B upserts the same row and the push is ACCEPTED — the 2026-08-26 regression', async () => {
    const onServer = await deviceWrite(rebuiltLog(), { userId: TEACHER_A })
    onServer._rev = '1-a'

    // Exactly what the writer hands over: everything rebuilt, only `_rev` carried across.
    const fromB = await deviceWrite(rebuiltLog('1-a'), { userId: TEACHER_B, serverCopy: onServer })

    expect(fromB.createdBy).toBe(TEACHER_A)
    expect(() => validate(fromB, onServer, asUser(TEACHER_B))).not.toThrow()
  })

  it('and without the preservation step the SAME push is refused, which is what happened', async () => {
    const onServer = await deviceWrite(rebuiltLog(), { userId: TEACHER_A })
    onServer._rev = '1-a'

    const fromB = await deviceWrite(rebuiltLog('1-a'), { userId: TEACHER_B, serverCopy: onServer, preserve: false })

    expect(fromB.createdBy).toBe(TEACHER_B)
    expect(() => validate(fromB, onServer, asUser(TEACHER_B)))
      .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('immutable') }))
  })

  it('order matters: preserving must run BEFORE stamping, or the stamper claims the orphan first', async () => {
    const onServer = { ...rebuiltLog('1-a'), createdBy: TEACHER_A, collectedAt: stewardLocation }
    const db = { get: async () => ({ ...onServer }) }

    const stampedFirst = await preserveProvenance(
      stampFor(rebuiltLog('1-a'), { stewardLocation, userId: TEACHER_B }), db
    )
    expect(stampedFirst.createdBy).toBe(TEACHER_B)
    expect(() => validate(stampedFirst, onServer, asUser(TEACHER_B))).toThrow()
  })

  it('delivers the shared row to BOTH teachers and to nobody else', async () => {
    const doc = await deviceWrite(rebuiltLog(), { userId: TEACHER_A })
    expect(docInPullScope(doc, sessionFor(TEACHER_A))).toBe(true)   // she wrote it
    expect(docInPullScope(doc, sessionFor(TEACHER_B))).toBe(true)   // it is assigned to her
    expect(docInPullScope(doc, sessionFor(STRANGER))).toBe(false)
  })
})

describe('what a device may and may not claim', () => {

  it('relays a record it did not write and cannot attribute — accepted by design', () => {
    // A co-teacher's edit and a shared-class merge both travel this way. See decision 13.
    const relayed = { _id: 'r-1', form: { id: 'reading' }, value: 1 }
    expect(() => validate(relayed, null, asUser(TEACHER_B))).not.toThrow()
  })

  it('refuses a NEW record attributed to somebody else', () => {
    const forged = { _id: 'r-2', form: { id: 'reading' }, createdBy: TEACHER_A }
    expect(() => validate(forged, null, asUser(TEACHER_B)))
      .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('another user') }))
  })

  it('refuses CLEARING a stamp, which would let the next push claim the record', () => {
    const onServer = { _id: 'r-3', form: { id: 'reading' }, createdBy: TEACHER_A }
    expect(() => validate({ _id: 'r-3', form: { id: 'reading' } }, onServer, asUser(TEACHER_B))).toThrow()
  })

  it('enforces nothing on the legacy device path, where no single user owns the session', () => {
    const onServer = { _id: 'r-4', form: { id: 'reading' }, createdBy: TEACHER_A }
    const rewritten = { _id: 'r-4', form: { id: 'reading' }, createdBy: TEACHER_B }
    expect(() => validate(rewritten, onServer, asLegacyDevice)).not.toThrow()
  })

  it('never offers a roster-owned record, and the server refuses it too', () => {
    const core = { _id: 'student-1', rosterOwned: true, form: { id: 'student-registration' } }
    expect(isPushableDoc(core)).toBe(false)
    expect(() => validate(core, null, asUser(TEACHER_B))).toThrow()
  })

  it('never offers a local purge tombstone, which would delete the record on the server', () => {
    expect(isPushableDoc({ _id: 'r-5', localPurge: true })).toBe(false)
  })
})

describe('a device that already diverged repairs itself', () => {

  it('adopts the server stamp on refusal, and the retry is accepted', async () => {
    const onServer = { _id: 'student-log_x', _rev: '9-s', form: { id: 'reading' }, createdBy: TEACHER_A }
    const local = { _id: 'student-log_x', _rev: '9-l', form: { id: 'reading' }, createdBy: TEACHER_B, value: 7 }

    // What CouchDB actually answers with: a 2xx `_bulk_docs` body carrying per-document failures.
    let refusal
    try { validate(local, onServer, asUser(TEACHER_B)) } catch (e) { refusal = e }
    const errors = [{ id: local._id, error: 'forbidden', reason: refusal.forbidden }]

    const db = {
      get: async () => ({ ...local }),
      put: async (doc) => { Object.assign(local, doc); return { ok: true } }
    }
    const healed = await healImmutableStampErrors(errors, db, async () => ({ ...onServer }))

    expect(healed).toBe(1)
    expect(local.createdBy).toBe(TEACHER_A)
    expect(local.value).toBe(7)                                   // the teacher's own edit survives
    expect(() => validate(local, onServer, asUser(TEACHER_B))).not.toThrow()
  })

  it('the repair keys off the exact wording the server throws', () => {
    // The client recognises the refusal by a substring of the message this validator throws. Nothing
    // links the two files, so a harmless-looking edit to the wording would silently disable the
    // repair and every diverged device would be stuck again, with no error anywhere to explain it.
    const onServer = { _id: 'r-6', createdBy: TEACHER_A }
    let refusal
    try { validate({ _id: 'r-6', createdBy: TEACHER_B }, onServer, asUser(TEACHER_B)) } catch (e) { refusal = e }
    const IMMUTABLE_STAMP = require('fs')
      .readFileSync(require('path').join(__dirname, '../../../client/src/app/sync/heal-provenance.ts'), 'utf8')
      .match(/const IMMUTABLE_STAMP = '([^']+)'/)[1]
    expect(refusal.forbidden).toContain(IMMUTABLE_STAMP)
  })
})

describe('deleting a record, which is the one verb the guard never mentioned', () => {

  /**
   * A tombstone is a write like any other: `_deleted: true` with the original stamp must still be refused.
   * Deletion is otherwise unreachable from a device by design (removal is by re-onboard).
   */
  const stampedBy = (who, over = {}) => ({ _id: 'r-del', _rev: '3-x', form: { id: 'reading' }, createdBy: who, ...over })

  it('refuses a tombstone for a record created by somebody else', () => {
    const onServer = stampedBy(TEACHER_A)
    const tombstone = stampedBy(TEACHER_A, { _deleted: true })
    expect(() => validate(tombstone, onServer, asUser(TEACHER_B)))
      .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('created by another user') }))
  })

  it('still lets a teacher delete a record she created herself', () => {
    const onServer = stampedBy(TEACHER_A)
    const tombstone = stampedBy(TEACHER_A, { _deleted: true })
    expect(() => validate(tombstone, onServer, asUser(TEACHER_A))).not.toThrow()
  })

  it('refuses a BARE tombstone of somebody else\'s record, which is what PouchDB actually sends', () => {
    // `db.remove()` strips the document to `{_id, _rev, _deleted}`, so the stamp is gone and this is
    // already refused as a cleared stamp. Recorded because it means the attack has to be
    // hand-crafted: the ordinary delete path never reaches the new rule.
    const onServer = stampedBy(TEACHER_A)
    expect(() => validate({ _id: 'r-del', _rev: '3-x', _deleted: true }, onServer, asUser(TEACHER_B)))
      .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('immutable') }))
  })

  it('refuses a tombstone that also re-attributes the record, for the more precise reason', () => {
    const onServer = stampedBy(TEACHER_A)
    expect(() => validate(stampedBy(TEACHER_B, { _deleted: true }), onServer, asUser(TEACHER_B)))
      .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('immutable') }))
  })

  it('allows deleting an UNSTAMPED record, because there is no owner to protect', () => {
    // Import-born records carry no device stamp, and a record nobody is attributed cannot be said to
    // belong to a victim. Enforcing here would refuse legitimate cleanup and protect nothing.
    const onServer = { _id: 'r-del', _rev: '3-x', form: { id: 'reading' } }
    expect(() => validate({ _id: 'r-del', _rev: '3-x', _deleted: true }, onServer, asUser(TEACHER_B))).not.toThrow()
  })

  it('keeps refusing the deletion of a roster-owned record, for the roster reason', () => {
    const onServer = { _id: 'student-1', _rev: '3-x', rosterOwned: true, createdBy: TEACHER_A }
    expect(() => validate({ _id: 'student-1', _rev: '3-x', _deleted: true }, onServer, asUser(TEACHER_A)))
      .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('roster import') }))
  })

  it('enforces nothing on the legacy device path, where the session names no user', () => {
    const onServer = stampedBy(TEACHER_A)
    expect(() => validate(stampedBy(TEACHER_A, { _deleted: true }), onServer, asLegacyDevice)).not.toThrow()
  })

  it('does not refuse an ordinary UPDATE to another user\'s record — the relay must keep working', () => {
    // The narrowest possible reading of the fix: it is about `_deleted`, not about who may write.
    const onServer = stampedBy(TEACHER_A)
    expect(() => validate(stampedBy(TEACHER_A, { value: 7 }), onServer, asUser(TEACHER_B))).not.toThrow()
  })
})
