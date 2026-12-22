const { revokeDeactivatedAccess } = require('./revoke-deactivated')

/**
 * The subtraction pass: removes departed teachers from documents already naming them.
 * The admit case is asserted first in every rule (a live colleague must survive each subtraction).
 */

/**
 * A group database standing in for CouchDB. `find` dispatches on the two selectors this pass actually
 * sends — the teacher profiles, and the intersection query — so a change to either shows up here
 * instead of quietly returning everything.
 */
const fakeDb = (docs) => {
  const store = new Map(docs.map(d => [d._id, d]))
  const seen = []
  return {
    find: async ({ selector }) => {
      seen.push(selector)
      const all = [...store.values()]
      if (selector.rosterTeacher === true) return { docs: all.filter(d => d.rosterTeacher === true) }
      if (selector.accessUserIds && selector.accessUserIds.$elemMatch) {
        const wanted = new Set(selector.accessUserIds.$elemMatch.$in)
        return { docs: all.filter(d => (d.accessUserIds || []).some(id => wanted.has(id))) }
      }
      return { docs: [] }
    },
    put: async (doc) => { store.set(doc._id, Object.assign({}, doc, { _rev: '2-x' })); return { ok: true } },
    read: id => store.get(id),
    selectors: seen
  }
}

// Everyone this pass does not test for trust is trusted; the trust cases pass their own sets.
const trustOf = ({ trusted = [], blocked = [], stated = [] } = {}) =>
  ({ trusted: new Set(trusted), blocked: new Set(blocked), stated: new Set([...trusted, ...blocked, ...stated]) })
const ANYONE = { trusted: { has: () => true }, blocked: new Set(), stated: { has: () => true } }

const teacher = (id, over = {}) => Object.assign({ _id: id, rosterTeacher: true }, over)
const doc = (id, accessUserIds, over = {}) => Object.assign({ _id: id, accessUserIds }, over)

const LIVE = 'teacher-rehema'
const GONE = 'teacher-amina'

describe('revokeDeactivatedAccess', () => {
  it('reports what it would remove and writes nothing by default', async () => {
    const db = fakeDb([
      teacher(LIVE),
      teacher(GONE, { archive: true }),
      doc('student-log_r1', [LIVE, GONE])
    ])
    const result = await revokeDeactivatedAccess(db, { userTrust: ANYONE })
    expect(result.written).toBe(0)
    expect(result.drifted).toHaveLength(1)
    expect(result.drifted[0]).toMatchObject({ _id: 'student-log_r1', computed: [LIVE], removed: [GONE] })
    expect(db.read('student-log_r1').accessUserIds).toEqual([LIVE, GONE])
  })

  // ADMIT CASE. The whole point is that the colleague keeps receiving.
  it('leaves the live colleague on the document when it writes', async () => {
    const db = fakeDb([
      teacher(LIVE),
      teacher(GONE, { archive: true }),
      doc('student-log_r1', [LIVE, GONE], { studentId: 's1', keepMe: 'yes' })
    ])
    const result = await revokeDeactivatedAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(1)
    expect(db.read('student-log_r1').accessUserIds).toEqual([LIVE])
    expect(db.read('student-log_r1').keepMe).toBe('yes')
    expect(db.read('student-log_r1').studentId).toBe('s1')
  })

  it('does not touch a document that names nobody deactivated', async () => {
    const db = fakeDb([
      teacher(LIVE),
      teacher(GONE, { archive: true }),
      doc('response-1', [LIVE])
    ])
    const result = await revokeDeactivatedAccess(db, { userTrust: ANYONE, write: true })
    expect(result.scanned).toBe(0)
    expect(result.written).toBe(0)
    expect(db.read('response-1')._rev).toBeUndefined()
  })

  it('reaches EVERY family, because it keys on the field rather than on the document type', async () => {
    // The three that no other reconciler can subtract from, plus the two that can — one pass, one rule.
    const db = fakeDb([
      teacher(LIVE),
      teacher(GONE, { archive: true }),
      doc('student-log_r1', [LIVE, GONE], { type: 'student-log' }),
      doc('placement-log_s1_1', [LIVE, GONE], { type: 'placement-log' }),
      doc('usage-log_u1', [LIVE, GONE], { type: 'usage-log' }),
      doc('response-1', [LIVE, GONE], { collection: 'TangyFormResponse' }),
      doc('s1', [LIVE, GONE], { rosterStudentCore: true })
    ])
    const result = await revokeDeactivatedAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(5)
    for (const id of ['student-log_r1', 'placement-log_s1_1', 'usage-log_u1', 'response-1', 's1']) {
      expect(db.read(id).accessUserIds).toEqual([LIVE])
    }
  })

  it('counts a BLOCKED teacher as deactivated, from the trust the caller read', async () => {
    // Blocked lives in `{group}-devices`, not in the roster, so it arrives in the trust sets — the same
    // way every other reconciler receives it.
    const db = fakeDb([teacher(LIVE), teacher(GONE), doc('response-1', [LIVE, GONE])])
    const result = await revokeDeactivatedAccess(db, { write: true, userTrust: trustOf({ trusted: [LIVE], blocked: [GONE] }) })
    expect(result.written).toBe(1)
    expect(db.read('response-1').accessUserIds).toEqual([LIVE])
  })

  // Not-yet-confirmed is not revoked from history: that state is one she leaves, and the recompute
  // steps already stop listing her on everything they own.
  it.each([
    ['unconfirmed', { stated: ['pending'] }],
    ['locked', { stated: ['pending'] }],
    ['with no trust record', {}]
  ])('leaves a teacher who is %s on history it does not own', async (label, extra) => {
    const db = fakeDb([teacher(LIVE), teacher('pending'), doc('student-log_r1', [LIVE, 'pending'])])
    const result = await revokeDeactivatedAccess(db, { write: true, userTrust: trustOf(Object.assign({ trusted: [LIVE] }, extra)) })
    expect(result.written).toBe(0)
    expect(db.read('student-log_r1').accessUserIds).toEqual([LIVE, 'pending'])
  })

  it('refuses to run without the trust sets, and writes nothing', async () => {
    const db = fakeDb([teacher(GONE, { archive: true }), doc('response-1', [GONE])])
    await expect(revokeDeactivatedAccess(db, { write: true })).rejects.toThrow(/userTrust/)
    expect(db.read('response-1').accessUserIds).toEqual([GONE])
  })

  it('empties a document whose only named teacher is gone, and says that it did', async () => {
    // Undeliverable is the correct answer. Leaving her name on it so the list has "someone" is the
    // cosmetic revocation these reconcilers exist to prevent.
    const db = fakeDb([teacher(GONE, { archive: true }), doc('response-1', [GONE])])
    const result = await revokeDeactivatedAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(1)
    expect(result.emptied).toBe(1)
    expect(db.read('response-1').accessUserIds).toEqual([])
  })

  it('does nothing at all, and reads nothing, when no one is deactivated', async () => {
    const db = fakeDb([teacher(LIVE), doc('response-1', [LIVE])])
    const result = await revokeDeactivatedAccess(db, { userTrust: ANYONE, write: true })
    expect(result.deactivatedTeachers).toBe(0)
    expect(result.scanned).toBe(0)
    // Only the teacher-profile read happened; the group was never scanned to prove there was nothing.
    expect(db.selectors.filter(s => s.accessUserIds)).toHaveLength(0)
  })

  it('is idempotent -- a second run finds nothing left to remove', async () => {
    const db = fakeDb([
      teacher(LIVE),
      teacher(GONE, { archive: true }),
      doc('student-log_r1', [LIVE, GONE])
    ])
    await revokeDeactivatedAccess(db, { userTrust: ANYONE, write: true })
    const second = await revokeDeactivatedAccess(db, { userTrust: ANYONE, write: true })
    expect(second.written).toBe(0)
    expect(second.drifted).toHaveLength(0)
  })

  it('restores nobody -- reactivating the teacher is the recompute steps job, not this one', async () => {
    // This pass only ever subtracts. A teacher who is no longer deactivated is simply absent from its
    // set, and the additive steps put her back; a subtraction that also added would fight them.
    const db = fakeDb([teacher(LIVE), teacher(GONE), doc('response-1', [LIVE])])
    const result = await revokeDeactivatedAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('response-1').accessUserIds).toEqual([LIVE])
    expect(result.written).toBe(0)
  })

  it('one document conflict does not cost every document after it', async () => {
    const db = fakeDb([
      teacher(LIVE),
      teacher(GONE, { archive: true }),
      doc('response-1', [LIVE, GONE]),
      doc('response-2', [LIVE, GONE])
    ])
    const realPut = db.put
    db.put = async (d) => {
      if (d._id === 'response-1') { throw Object.assign(new Error('conflict'), { status: 409 }) }
      return realPut(d)
    }
    const result = await revokeDeactivatedAccess(db, { userTrust: ANYONE, write: true })
    expect(result.conflicts).toBe(1)
    expect(result.written).toBe(1)
    expect(db.read('response-2').accessUserIds).toEqual([LIVE])
  })
})

describe('a write that fails for any reason but 409 is a failure, not a conflict', () => {
  it('keeps going, then throws naming the failed count -- never reports it as a routine conflict', async () => {
    const db = fakeDb([
      teacher(LIVE),
      teacher(GONE, { archive: true }),
      doc('response-1', [LIVE, GONE]),
      doc('response-2', [LIVE, GONE])
    ])
    const realPut = db.put
    db.put = async (d) => {
      if (d._id === 'response-1') { throw Object.assign(new Error('forbidden'), { status: 403 }) }
      return realPut(d)
    }
    const failure = await revokeDeactivatedAccess(db, { userTrust: ANYONE, write: true }).catch(e => e)
    expect(failure).toBeInstanceOf(Error)
    expect(failure.message).toMatch(/1 of 2/)
    expect(failure.summary.failed).toBe(1)
    expect(failure.summary.conflicts).toBe(0)
    // The admit half: the row after it was still revoked.
    expect(failure.summary.written).toBe(1)
    expect(db.read('response-2').accessUserIds).toEqual([LIVE])
  })
})
