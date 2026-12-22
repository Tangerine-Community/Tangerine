const { reconcileGroup, reconcileClassAccess, accessIdsDriftCheck } = require('./reconcile')

const DEFINITION = {
  id: 'class-group',
  caseRoles: [
    { id: 'student', access: 'none' },
    { id: 'teacher', access: 'edit' }
  ]
}
const loadDefinitions = async () => [DEFINITION]

const student = studentId => ({ id: `p-${studentId}`, caseRoleId: 'student', inactive: false, data: { studentId } })
const teacher = userId => ({ id: `p-${userId}`, caseRoleId: 'teacher', inactive: false, data: { userId } })

/**
 * A group database standing in for CouchDB. `find` dispatches on the selector the reconciler actually
 * sends, so a change to either selector shows up here rather than silently returning everything.
 */
const fakeDb = (docs) => {
  const store = new Map(docs.map(d => [d._id, d]))
  return {
    find: async ({ selector }) => {
      const all = [...store.values()]
      if (selector.type === 'case') return { docs: all.filter(d => d.type === 'case') }
      if (selector.rosterStudentCore === true) return { docs: all.filter(d => d.rosterStudentCore === true) }
      if (selector.rosterClass === true) return { docs: all.filter(d => d.rosterClass === true) }
      if (selector.rosterTeacher === true) return { docs: all.filter(d => d.rosterTeacher === true) }
      return { docs: [] }
    },
    put: async (doc) => { store.set(doc._id, Object.assign({}, doc, { _rev: '2-x' })); return { ok: true } },
    read: id => store.get(id)
  }
}

const core = (id, over = {}) => Object.assign({ _id: id, rosterStudentCore: true, rosterOwned: true }, over)

/** A core carrying an enrolment, which lives on a `classId` INPUT rather than at the top level. */
const enrolled = (id, classId, over = {}) => core(id, Object.assign({
  items: [{ inputs: [{ name: 'student_name', value: id }, { name: 'classId', value: classId }] }]
}, over))
const rosterClass = (id, teacherProfileIds) => ({ _id: id, rosterClass: true, teacherProfileIds })
const rosterTeacher = (id, over = {}) => Object.assign({ _id: id, rosterTeacher: true }, over)
const kase = (id, participants) => ({ _id: id, type: 'case', caseDefinitionId: 'class-group', participants })

// Everyone is trusted unless a test says otherwise; the trust cases pass their own sets.
const ANYONE = { trusted: { has: () => true }, blocked: new Set(), stated: { has: () => true } }

describe('reconcileGroup', () => {
  it('reports drift and writes nothing by default', async () => {
    const db = fakeDb([core('s1'), kase('c1', [student('s1'), teacher('t1')])])
    const result = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions })
    expect(result.written).toBe(0)
    expect(result.drifted).toHaveLength(1)
    expect(result.drifted[0]).toMatchObject({ _id: 's1', missing: ['t1'], extra: [], computed: ['t1'] })
    expect(db.read('s1').accessUserIds).toBeUndefined()
  })

  it('writes the union when asked, patching only the one field', async () => {
    const db = fakeDb([
      core('s1', { sisId: 'SIS-1', someOtherField: 'keep me' }),
      kase('c1', [student('s1'), teacher('t1')])
    ])
    const result = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(result.written).toBe(1)
    expect(db.read('s1').accessUserIds).toEqual(['t1'])
    expect(db.read('s1').someOtherField).toBe('keep me')
    expect(db.read('s1').rosterOwned).toBe(true)
  })

  it('is idempotent -- a second run reports no drift and writes nothing', async () => {
    const db = fakeDb([core('s1'), kase('c1', [student('s1'), teacher('t1')])])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    const second = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(second.drifted).toHaveLength(0)
    expect(second.written).toBe(0)
  })

  it('corrects a device\'s best-effort partial write', async () => {
    // The tablet held only the Mathematics case, so it wrote one id. The server sees both.
    const db = fakeDb([
      core('s1', { accessUserIds: ['maths'] }),
      kase('c-maths', [student('s1'), teacher('maths')]),
      kase('c-kisw', [student('s1'), teacher('kisw')])
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['kisw', 'maths'])
  })

  it('empties a core whose enrolments have all closed', async () => {
    // Skipping a student enrolled in nothing would preserve a stale array, which is how a transferred
    // child keeps arriving on her old teacher's tablet.
    const db = fakeDb([core('s1', { accessUserIds: ['old-teacher'] })])
    const result = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(result.drifted[0]).toMatchObject({ extra: ['old-teacher'], computed: [] })
    expect(db.read('s1').accessUserIds).toEqual([])
  })

  it('reports an enrolment pointing at a core that does not exist', async () => {
    const db = fakeDb([kase('c1', [student('ghost'), teacher('t1')])])
    const result = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions })
    expect(result.unknownStudents).toEqual(['ghost'])
  })

  it('leaves a correct core alone rather than rewriting its _rev', async () => {
    const db = fakeDb([
      Object.assign(core('s1', { accessUserIds: ['t1'] }), { _rev: '1-a' }),
      kase('c1', [student('s1'), teacher('t1')])
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1')._rev).toBe('1-a')
  })

  it('fails closed when the group has no case definitions', async () => {
    // Nothing grants access, so nothing is delivered. Wrong in the safe direction.
    const db = fakeDb([core('s1', { accessUserIds: ['t1'] }), kase('c1', [student('s1'), teacher('t1')])])
    const result = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: async () => [] })
    expect(result.drifted[0]).toMatchObject({ extra: ['t1'], computed: [] })
  })
})

describe('ACCESS_IDS_DRIFT', () => {
  it('is ok on a reconciled group', async () => {
    const db = fakeDb([core('s1', { accessUserIds: ['t1'] }), kase('c1', [student('s1'), teacher('t1')])])
    const check = await accessIdsDriftCheck(db, { userTrust: ANYONE, loadDefinitions })
    expect(check).toMatchObject({ code: 'ACCESS_IDS_DRIFT', severity: 'blocking', ok: true, count: 0 })
  })

  it('is blocking and names the affected cores when drifted', async () => {
    const db = fakeDb([core('s1'), kase('c1', [student('s1'), teacher('t1')])])
    const check = await accessIdsDriftCheck(db, { userTrust: ANYONE, loadDefinitions })
    expect(check.ok).toBe(false)
    expect(check.count).toBe(1)
    expect(check.findings[0]._id).toBe('s1')
  })

  it('never writes -- it is a check', async () => {
    const db = fakeDb([core('s1'), kase('c1', [student('s1'), teacher('t1')])])
    await accessIdsDriftCheck(db, { userTrust: ANYONE, loadDefinitions })
    expect(db.read('s1').accessUserIds).toBeUndefined()
  })
})

describe('the union from roster classes', () => {
  it('gives a child the teachers of the class she is enrolled in', async () => {
    const db = fakeDb([enrolled('s1', 'class-maths'), rosterClass('class-maths', ['t1', 't2'])])
    const result = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(result.classes).toBe(1)
    expect(db.read('s1').accessUserIds).toEqual(['t1', 't2'])
  })

  // The point of the whole exercise: one shared class of children, a different teacher per subject.
  it('unions across subjects for a child enrolled in several classes', async () => {
    const db = fakeDb([
      enrolled('s1', ['class-maths', 'class-science']),
      rosterClass('class-maths', ['maths-teacher']),
      rosterClass('class-science', ['science-teacher'])
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['maths-teacher', 'science-teacher'])
  })

  // Period close marks classes rather than deleting them, and this is the whole of how the mark takes
  // effect: the class is still in the database, still queryable, still holding its teachers -- and it stops
  // contributing to any child's union. Nothing was subtracted; the union was simply rebuilt without it.
  it('gives a child NOTHING from a class that has been closed', async () => {
    const closed = Object.assign(rosterClass('class-maths', ['t1', 't2']), { closed: true })
    // She starts holding the teachers the class granted her, so the close is visible as a REMOVAL rather
    // than as a core that never had anything.
    const db = fakeDb([enrolled('s1', 'class-maths', { accessUserIds: ['t1', 't2'] }), closed])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual([])
  })

  it('keeps the OPEN classes of a child whose other class was closed', async () => {
    const db = fakeDb([
      enrolled('s1', ['class-maths', 'class-science']),
      Object.assign(rosterClass('class-maths', ['maths-teacher']), { closed: true }),
      rosterClass('class-science', ['science-teacher'])
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['science-teacher'])
  })

  it('keeps a scalar enrolment working', async () => {
    const db = fakeDb([enrolled('s1', 'class-maths'), rosterClass('class-maths', ['t1'])])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['t1'])
  })

  it('merges a case-granted teacher with a class-granted one', async () => {
    const db = fakeDb([
      enrolled('s1', 'class-maths'),
      rosterClass('class-maths', ['class-teacher']),
      kase('c1', [student('s1'), teacher('case-teacher')])
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['case-teacher', 'class-teacher'])
  })

  // A child who has left every class must be recomputed to empty, not skipped. Skipping is how a
  // transferred student keeps arriving on her old teacher's tablet.
  it('empties the union for a child enrolled in nothing', async () => {
    const db = fakeDb([enrolled('s1', '', { accessUserIds: ['t1'] })])
    const result = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual([])
    expect(result.drifted[0]).toMatchObject({ extra: ['t1'] })
  })

  // An enrolment naming a class that is gone grants nothing. There is no drift to fix -- an absent array
  // and an empty union are the same state -- so the core is left untouched rather than rewritten.
  it('grants nothing for an enrolment naming a class that does not exist', async () => {
    const db = fakeDb([enrolled('s1', 'class-deleted', { accessUserIds: ['t1'] })])
    const result = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual([])
    expect(result.drifted[0]).toMatchObject({ extra: ['t1'] })
  })

  it('does not duplicate a teacher who teaches two of a child\'s classes', async () => {
    const db = fakeDb([
      enrolled('s1', ['class-maths', 'class-science']),
      rosterClass('class-maths', ['t1']),
      rosterClass('class-science', ['t1'])
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['t1'])
  })
})

// Recomputes the class document's own `accessUserIds`, so a departed teacher stops pulling her old class.
describe('reconcileClassAccess', () => {
  // Admit case first: a recompute that emptied every class would pass every revocation test.
  it('leaves a class whose teachers are all active exactly as it is', async () => {
    const db = fakeDb([
      Object.assign(rosterClass('class-maths', ['t1', 't2']), { accessUserIds: ['t1', 't2'] }),
      rosterTeacher('t1'), rosterTeacher('t2')
    ])
    const result = await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(result.drifted).toHaveLength(0)
    expect(result.written).toBe(0)
    expect(db.read('class-maths').accessUserIds).toEqual(['t1', 't2'])
  })

  it('stamps delivery onto a class written before the field existed', async () => {
    const db = fakeDb([rosterClass('class-maths', ['t1']), rosterTeacher('t1')])
    await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('class-maths').accessUserIds).toEqual(['t1'])
  })

  // The finding itself.
  it('drops a deactivated teacher from the class she is still named on', async () => {
    const db = fakeDb([
      Object.assign(rosterClass('class-maths', ['gone', 'stays']), { accessUserIds: ['gone', 'stays'] }),
      rosterTeacher('gone', { archive: true }), rosterTeacher('stays')
    ])
    const result = await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('class-maths').accessUserIds).toEqual(['stays'])
    expect(result.drifted[0]).toMatchObject({ _id: 'class-maths', extra: ['gone'] })
    expect(result.deactivatedTeachers).toBe(1)
  })

  // `teacherProfileIds` is the roster's record of who was ASSIGNED; `accessUserIds` is delivery. Rewriting
  // the first would destroy the history and make re-activation a re-import rather than a recompute.
  it('does not touch teacherProfileIds, nor anything else on the document', async () => {
    const db = fakeDb([
      Object.assign(rosterClass('class-maths', ['gone', 'stays']),
        { accessUserIds: ['gone', 'stays'], grade: 'P3', schoolName: 'keep me' }),
      rosterTeacher('gone', { archive: true }), rosterTeacher('stays')
    ])
    await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('class-maths').teacherProfileIds).toEqual(['gone', 'stays'])
    expect(db.read('class-maths').schoolName).toBe('keep me')
    expect(db.read('class-maths').rosterClass).toBe(true)
  })

  // Re-activation has to be a recompute, not a re-import. It only is if the assignment survived.
  it('restores delivery when the teacher is re-activated, from the class alone', async () => {
    const db = fakeDb([
      Object.assign(rosterClass('class-maths', ['t1']), { accessUserIds: ['t1'] }),
      rosterTeacher('t1', { archive: true })
    ])
    await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('class-maths').accessUserIds).toEqual([])

    delete db.read('t1').archive
    await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('class-maths').accessUserIds).toEqual(['t1'])
  })

  // A closed class is delivered to nobody. An ARCHIVED class keeps the list it had (owner, 2026-11-13):
  // emptying it meant the revision carrying the archive flag never reached the tablets holding the class,
  // so the class stayed on screen. Kept, the flag arrives and Teach hides it.
  it('delivers a closed class to nobody and leaves an archived class its list', async () => {
    const db = fakeDb([
      Object.assign(rosterClass('closed-one', ['t1']), { accessUserIds: ['t1'], closed: true }),
      Object.assign(rosterClass('archived-one', ['t1']), { accessUserIds: ['t1'], archive: true }),
      rosterTeacher('t1')
    ])
    await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('closed-one').accessUserIds).toEqual([])
    expect(db.read('archived-one').accessUserIds).toEqual(['t1'])
  })

  // The class import merges the incoming teachers into the stored list and never subtracts -- right for a
  // file covering one school, and it leaves a genuinely dropped teacher in the array forever.
  it('heals the additive drift the class import leaves behind', async () => {
    const db = fakeDb([
      Object.assign(rosterClass('class-maths', ['still-teaches']),
        { accessUserIds: ['still-teaches', 'dropped-from-the-class'] }),
      rosterTeacher('still-teaches'), rosterTeacher('dropped-from-the-class')
    ])
    await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('class-maths').accessUserIds).toEqual(['still-teaches'])
  })

  it('reports drift and writes nothing by default', async () => {
    const db = fakeDb([
      Object.assign(rosterClass('class-maths', ['gone']), { accessUserIds: ['gone'] }),
      rosterTeacher('gone', { archive: true })
    ])
    const result = await reconcileClassAccess(db, { userTrust: ANYONE })
    expect(result.written).toBe(0)
    expect(result.drifted).toHaveLength(1)
    expect(db.read('class-maths').accessUserIds).toEqual(['gone'])
  })

  it('is idempotent', async () => {
    const db = fakeDb([
      Object.assign(rosterClass('class-maths', ['gone', 'stays']), { accessUserIds: ['gone', 'stays'] }),
      rosterTeacher('gone', { archive: true }), rosterTeacher('stays')
    ])
    await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    const second = await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(second.drifted).toHaveLength(0)
    expect(second.written).toBe(0)
  })
})

/**
 * Only a trusted, unarchived profile is listed in `accessUserIds` (an allow list). Trust arrives as `{trusted, blocked, stated}` sets
 * from `readUserTrustSets`; only an id with no stated trust falls back to the legacy `syncTrustState` stamp, as the download gate does.
 */
describe('only a trusted profile is listed in accessUserIds', () => {
  const trustOf = ({ trusted = [], blocked = [], stated = [] } = {}) =>
    ({ trusted: new Set(trusted), blocked: new Set(blocked), stated: new Set([...trusted, ...blocked, ...stated]) })

  /**
   * The matrix: teacher `t` plus a colleague `ok` trusted in every row. Columns: store (`user-trust:t` state), legacy (roster `syncTrustState`),
   * archive, before (already in stored `accessUserIds`), listed (whether the recompute lists her).
   */
  const MATRIX = [
    // store         legacy       archive before  listed
    ['trusted',      null,        false,  false,  true],   // confirmed, newly assigned -> added
    ['trusted',      null,        false,  true,   true],   // confirmed, already listed -> kept
    ['trusted',      null,        true,   true,   false],  // confirmed but archived -> removed
    ['unconfirmed',  null,        false,  false,  false],  // not confirmed -> never added
    ['unconfirmed',  null,        false,  true,   false],  // not confirmed, id already in list -> removed
    ['locked',       null,        false,  true,   false],  // locked -> removed
    ['blocked',      null,        false,  true,   false],  // blocked -> removed
    ['none',         null,        false,  true,   false],  // no trust record at all -> removed
    ['stateless',    null,        false,  true,   false],  // record carries only a sync scope -> removed
    ['none',         'trusted',   false,  false,  false],  // profile stamp alone never lists her (store only)
    ['stateless',    'trusted',   false,  false,  false],  // scope doc + profile stamp: still not trusted
    ['none',         'blocked',   false,  true,   false],  // no store trust -> removed
    ['none',         'trusted',   true,   true,   false],  // legacy-trusted but archived -> removed
    ['locked',       'trusted',   false,  true,   false],  // "locked but trusted": the store wins -> removed
    ['blocked',      'trusted',   false,  true,   false],  // "blocked but trusted": the store wins -> removed
    ['unconfirmed',  'trusted',   false,  true,   false],  // client-writable stamp cannot confirm her -> removed
    ['trusted',      'blocked',   false,  false,  true]    // a stale legacy stamp cannot unconfirm her -> listed
  ]

  const trustFor = (store) => trustOf({
    trusted: ['ok', ...(store === 'trusted' ? ['t'] : [])],
    blocked: store === 'blocked' ? ['t'] : [],
    stated: ['unconfirmed', 'locked'].includes(store) ? ['t'] : []
  })

  it.each(MATRIX)('store=%s legacy=%s archive=%s alreadyListed=%s -> listed=%s', async (store, legacy, archive, before, listed) => {
    const profile = rosterTeacher('t', Object.assign({}, legacy ? { syncTrustState: legacy } : {}, archive ? { archive: true } : {}))
    const stored = before ? ['ok', 't'] : ['ok']
    const db = fakeDb([
      enrolled('s1', 'class-maths', { accessUserIds: stored }),
      Object.assign(rosterClass('class-maths', ['ok', 't']), { accessUserIds: stored }),
      profile, rosterTeacher('ok')
    ])
    const userTrust = trustFor(store)
    await reconcileGroup(db, { loadDefinitions, write: true, userTrust })
    await reconcileClassAccess(db, { write: true, userTrust })

    const expected = listed ? ['ok', 't'] : ['ok']
    expect(db.read('s1').accessUserIds).toEqual(expected)
    expect(db.read('class-maths').accessUserIds).toEqual(expected)
    // The assignment itself is history and is never rewritten, whatever her trust.
    expect(db.read('class-maths').teacherProfileIds).toEqual(['ok', 't'])
  })

  // THE SEF CASE. A profile a device created -- not roster-imported, so no roster profile and no legacy
  // stamp to fall back on -- named on a class. Without a trusted store record she is not listed.
  it('does not list a device-created profile with no trust record that is named on a class', async () => {
    const db = fakeDb([
      enrolled('s1', 'class-maths', { accessUserIds: ['ok', 'self-registered'] }),
      Object.assign(rosterClass('class-maths', ['ok', 'self-registered']), { accessUserIds: ['ok', 'self-registered'] }),
      rosterTeacher('ok')
    ])
    const userTrust = trustOf({ trusted: ['ok'] })
    await reconcileGroup(db, { loadDefinitions, write: true, userTrust })
    await reconcileClassAccess(db, { write: true, userTrust })
    expect(db.read('s1').accessUserIds).toEqual(['ok'])
    expect(db.read('class-maths').accessUserIds).toEqual(['ok'])
  })

  // ADMIT CASE for the same profile: once her store record says trusted she is listed, roster or not.
  it('lists a device-created profile once her store record says trusted', async () => {
    const db = fakeDb([enrolled('s1', 'class-maths'), rosterClass('class-maths', ['self-registered'])])
    await reconcileGroup(db, { loadDefinitions, write: true, userTrust: trustOf({ trusted: ['self-registered'] }) })
    expect(db.read('s1').accessUserIds).toEqual(['self-registered'])
  })

  // Confirming a teacher is a RECOMPUTE, not a re-import: the assignment survived on `teacherProfileIds`.
  it('adds her on the recompute after she is confirmed, and removes her if she is locked again', async () => {
    // She starts listed (the pollution case), so "not listed" reads as a removal rather than as an absent
    // array -- which the reconciler rightly treats as the same state as an empty one.
    const db = fakeDb([enrolled('s1', 'class-maths', { accessUserIds: ['t'] }), rosterClass('class-maths', ['t']), rosterTeacher('t')])
    await reconcileGroup(db, { loadDefinitions, write: true, userTrust: trustOf({ stated: ['t'] }) })
    expect(db.read('s1').accessUserIds).toEqual([])

    await reconcileGroup(db, { loadDefinitions, write: true, userTrust: trustOf({ trusted: ['t'] }) })
    expect(db.read('s1').accessUserIds).toEqual(['t'])

    await reconcileGroup(db, { loadDefinitions, write: true, userTrust: trustOf({ stated: ['t'] }) })
    expect(db.read('s1').accessUserIds).toEqual([])
  })

  // The rule is about the PERSON, whichever source named her. A case participant who is not confirmed
  // must not ride in through the case half of the union.
  it('applies to case-granted teachers as well as class-granted ones', async () => {
    const db = fakeDb([
      enrolled('s1', 'class-maths'),
      rosterClass('class-maths', ['class-teacher']),
      kase('c1', [student('s1'), teacher('case-trusted'), teacher('case-unconfirmed')])
    ])
    await reconcileGroup(db, { loadDefinitions, write: true, userTrust: trustOf({ trusted: ['class-teacher', 'case-trusted'] }) })
    expect(db.read('s1').accessUserIds).toEqual(['case-trusted', 'class-teacher'])
  })

  it('reports how many roster teachers it is not listing', async () => {
    const db = fakeDb([
      rosterClass('class-maths', ['a', 'b', 'c']),
      rosterTeacher('a'), rosterTeacher('b', { archive: true }), rosterTeacher('c')
    ])
    const result = await reconcileClassAccess(db, { write: true, userTrust: trustOf({ trusted: ['a', 'b'] }) })
    // b is archived, c is not trusted.
    expect(result.deactivatedTeachers).toBe(2)
  })

  // FAIL-CLOSED. A caller that never read the trust store must not be able to list anyone -- nor to
  // silently fall back to "everyone the roster names", which is what the old omitted-set default did.
  it.each([
    ['reconcileGroup', (db) => reconcileGroup(db, { loadDefinitions, write: true })],
    ['reconcileClassAccess', (db) => reconcileClassAccess(db, { write: true })],
    ['accessIdsDriftCheck', (db) => accessIdsDriftCheck(db, { loadDefinitions })]
  ])('%s refuses to run without the trust sets, and writes nothing', async (name, run) => {
    const db = fakeDb([
      enrolled('s1', 'class-maths', { accessUserIds: ['t1'] }),
      Object.assign(rosterClass('class-maths', ['t1']), { accessUserIds: ['t1'] }),
      rosterTeacher('t1')
    ])
    await expect(run(db)).rejects.toThrow(/userTrust/)
    expect(db.read('s1').accessUserIds).toEqual(['t1'])
    expect(db.read('class-maths').accessUserIds).toEqual(['t1'])
  })

  // The check has to see what the fix sees, or it reports drift the apply then "introduces".
  it('the drift check applies the same rule', async () => {
    const db = fakeDb([
      enrolled('s1', 'class-maths', { accessUserIds: ['unconfirmed-teacher'] }),
      rosterClass('class-maths', ['unconfirmed-teacher']), rosterTeacher('unconfirmed-teacher')
    ])
    const confirmed = await accessIdsDriftCheck(db, { loadDefinitions, userTrust: trustOf({ trusted: ['unconfirmed-teacher'] }) })
    expect(confirmed.ok).toBe(true)

    const unconfirmed = await accessIdsDriftCheck(db, { loadDefinitions, userTrust: trustOf({ stated: ['unconfirmed-teacher'] }) })
    expect(unconfirmed.ok).toBe(false)
    expect(unconfirmed.findings[0]).toMatchObject({ _id: 's1', extra: ['unconfirmed-teacher'] })
  })
})

describe('deactivatedTeacherIds', () => {
  const { deactivatedTeacherIds } = require('./reconcile')
  const trustOf = ({ trusted = [], blocked = [], stated = [] } = {}) =>
    ({ trusted: new Set(trusted), blocked: new Set(blocked), stated: new Set([...trusted, ...blocked, ...stated]) })

  // `revocable` is what the subtraction pass (`revoke-deactivated.js`) removes from EVERY list, history
  // included. Only a permanent decision belongs there: archived or blocked. Not-yet-confirmed is a
  // state a teacher leaves, and subtracting her from additive history (the eval log) would be permanent.
  it('marks only archived and blocked teachers as revocable', () => {
    const profiles = [rosterTeacher('archived', { archive: true }), rosterTeacher('legacy-blocked', { syncTrustState: 'blocked' })]
    const result = deactivatedTeacherIds(profiles, trustOf({ blocked: ['blocked'], stated: ['unconfirmed', 'locked'] }))
    expect([...result.revocable].sort()).toEqual(['archived', 'blocked'])
    for (const id of ['archived', 'blocked', 'legacy-blocked', 'unconfirmed', 'locked', 'no-record']) {
      expect(result.has(id)).toBe(true)
    }
  })

  it('does not deactivate a trusted, unarchived teacher', () => {
    const result = deactivatedTeacherIds([rosterTeacher('t1')], trustOf({ trusted: ['t1'] }))
    expect(result.has('t1')).toBe(false)
    expect(result.revocable.size).toBe(0)
  })

  it('throws a TypeError when the trust sets are missing or malformed', () => {
    expect(() => deactivatedTeacherIds([], undefined)).toThrow(TypeError)
    expect(() => deactivatedTeacherIds([], new Set(['t1']))).toThrow(TypeError)
    expect(() => deactivatedTeacherIds([], { trusted: new Set() })).toThrow(TypeError)
  })
})

// Either flag archives, and an archived record keeps its frozen list (so the archive still reaches tablets); un-archiving recomputes.
describe('either archive flag archives; an archived record keeps its list', () => {
  const { deactivatedTeacherIds } = require('./reconcile')
  const { isArchived } = require('./index')
  const FLAGS = [['archive'], ['archived']]

  it.each(FLAGS)('an archived child (%s) keeps the list she had, so the archive reaches her tablets', async (flag) => {
    const db = fakeDb([enrolled('s1', 'class-maths', { accessUserIds: ['t1'], [flag]: true }), rosterClass('class-maths', ['t1'])])
    const result = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['t1'])
    expect(result.drifted).toEqual([])
  })

  it.each(FLAGS)('an archived child (%s) is FROZEN: a teacher added to her class later does not receive her', async (flag) => {
    const db = fakeDb([
      enrolled('s1', 'class-maths', { accessUserIds: ['t1'], [flag]: true }),
      rosterClass('class-maths', ['t1', 'newcomer']), rosterTeacher('t1'), rosterTeacher('newcomer')
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['t1'])
  })

  it.each(FLAGS)('ADMIT: un-archiving a child (%s) recomputes her list from her classes', async (flag) => {
    const db = fakeDb([
      enrolled('s1', 'class-maths', { accessUserIds: ['t1'], [flag]: true }),
      rosterClass('class-maths', ['t1', 'newcomer']), rosterTeacher('t1'), rosterTeacher('newcomer')
    ])
    delete db.read('s1')[flag]
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['newcomer', 't1'])
  })

  it.each(FLAGS)('an archived class (%s) gives its children nothing and keeps its own list', async (flag) => {
    const db = fakeDb([
      enrolled('s1', 'class-maths', { accessUserIds: ['t1'] }),
      Object.assign(rosterClass('class-maths', ['t1']), { accessUserIds: ['t1'], [flag]: true }),
      rosterTeacher('t1')
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('s1').accessUserIds).toEqual([])
    expect(db.read('class-maths').accessUserIds).toEqual(['t1'])
  })

  it.each(FLAGS)('an archived teacher (%s) is left off and revocable', (flag) => {
    const trust = { trusted: new Set(['t1']), blocked: new Set(), stated: new Set(['t1']) }
    const result = deactivatedTeacherIds([rosterTeacher('t1', { [flag]: true })], trust)
    expect(result.has('t1')).toBe(true)
    expect([...result.revocable]).toEqual(['t1'])
  })

  it('ADMIT: with neither flag the child, the class and the teacher still deliver', async () => {
    const db = fakeDb([enrolled('s1', 'class-maths'), rosterClass('class-maths', ['t1']), rosterTeacher('t1')])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    await reconcileClassAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['t1'])
    expect(db.read('class-maths').accessUserIds).toEqual(['t1'])
    const trust = { trusted: new Set(['t1']), blocked: new Set(), stated: new Set(['t1']) }
    expect(deactivatedTeacherIds([rosterTeacher('t1')], trust).has('t1')).toBe(false)
  })

  it('isArchived: only a literal true archives, on either flag', () => {
    expect(isArchived({ archive: true })).toBe(true)
    expect(isArchived({ archived: true })).toBe(true)
    expect(isArchived({})).toBe(false)
    expect(isArchived({ archive: false, archived: false })).toBe(false)
    expect(isArchived({ archived: 'true' })).toBe(false)
    expect(isArchived(undefined)).toBe(false)
  })
})
