const { parseStatus, statusDiff, applyStatus, statusOf, ACTIVE, INACTIVE } = require('./record-status')

// Everyone is trusted unless a test says otherwise; the trust cases pass their own sets.
const ANYONE = { trusted: { has: () => true }, blocked: new Set(), stated: { has: () => true } }

describe('parseStatus', () => {
  it('returns null when the row has no status column at all', () => {
    // THE GUARD THAT MATTERS: null means "this file says nothing about status", which must leave an
    // archived record archived. Treating an unmapped column as active would un-hide every hidden
    // record on the next import of a file that never mentioned status.
    expect(parseStatus({ sourcedId: 's1' })).toEqual({ wanted: null, unrecognised: null })
  })

  it('treats a BLANK cell as active -- a mapped column with an empty cell is a statement', () => {
    expect(parseStatus({ status: '' })).toEqual({ wanted: ACTIVE, unrecognised: null })
    expect(parseStatus({ status: '   ' })).toEqual({ wanted: ACTIVE, unrecognised: null })
    expect(parseStatus({ status: null })).toEqual({ wanted: ACTIVE, unrecognised: null })
  })

  it('reads the OneRoster vocabulary', () => {
    expect(parseStatus({ status: 'active' }).wanted).toBe(ACTIVE)
    expect(parseStatus({ status: 'tobedeleted' }).wanted).toBe(INACTIVE)
  })

  it('reads the spellings a spreadsheet actually contains, case and space insensitive', () => {
    for (const token of ['inactive', 'INACTIVE', ' Archived ', 'archived', 'false', '0', 'no', 'toBeDeleted']) {
      expect(parseStatus({ status: token }).wanted).toBe(INACTIVE)
    }
    for (const token of ['Active', 'true', '1', 'yes']) {
      expect(parseStatus({ status: token }).wanted).toBe(ACTIVE)
    }
  })

  it('refuses a token it does not know rather than guessing active', () => {
    // Guessing active on "Withdrawn" would leave a child visible that the ministry says is gone -- the
    // same defect as an unmapped option value written as a blank.
    expect(parseStatus({ status: 'Withdrawn' })).toEqual({ wanted: null, unrecognised: 'Withdrawn' })
  })
})

describe('statusOf', () => {
  it('is inactive only when archive is literally true', () => {
    expect(statusOf({})).toBe(ACTIVE)
    expect(statusOf({ archive: false })).toBe(ACTIVE)
    expect(statusOf({ archive: true })).toBe(INACTIVE)
  })

  it('is inactive when the platform flag archived is true, whoever set it', () => {
    expect(statusOf({ archived: true })).toBe(INACTIVE)
    expect(statusOf({ archived: false })).toBe(ACTIVE)
  })
})

describe('statusDiff', () => {
  it('is no change when the file agrees with the record', () => {
    expect(statusDiff({ archive: true }, INACTIVE)).toBe(null)
    expect(statusDiff({}, ACTIVE)).toBe(null)
  })

  it('is no change when the file says nothing', () => {
    expect(statusDiff({ archive: true }, null)).toBe(null)
  })

  it('reports archiving an active record', () => {
    expect(statusDiff({}, INACTIVE)).toEqual({ field: 'status', from: ACTIVE, to: INACTIVE })
  })

  it('reports UN-archiving, which is the consequential direction', () => {
    expect(statusDiff({ archive: true }, ACTIVE)).toEqual({ field: 'status', from: INACTIVE, to: ACTIVE })
  })
})

describe('applyStatus', () => {
  it('sets BOTH archive (tablets) and archived (exports, editor, digests) when inactive', () => {
    const doc = {}
    expect(applyStatus(doc, INACTIVE)).toBe(true)
    expect(doc.archive).toBe(true)
    expect(doc.archived).toBe(true)
  })

  it('adds the missing half to a record archived by only one of the two flags', () => {
    const tabletOnly = { archive: true }
    expect(applyStatus(tabletOnly, INACTIVE)).toBe(true)
    expect(tabletOnly.archived).toBe(true)
    const editorOnly = { archived: true }
    expect(applyStatus(editorOnly, INACTIVE)).toBe(true)
    expect(editorOnly.archive).toBe(true)
  })

  it('DELETES both flags when restoring, so neither end still hides her', () => {
    const doc = { archive: true, archived: true }
    expect(applyStatus(doc, ACTIVE)).toBe(true)
    expect('archive' in doc).toBe(false)
    expect('archived' in doc).toBe(false)
  })

  it('DELETES archive rather than setting it false, so the views that test !doc.archive agree', () => {
    const doc = { archive: true }
    expect(applyStatus(doc, ACTIVE)).toBe(true)
    expect('archive' in doc).toBe(false)
  })

  it('touches nothing and reports no write when the file says nothing', () => {
    const doc = { archive: true }
    expect(applyStatus(doc, null)).toBe(false)
    expect(doc.archive).toBe(true)
  })

  it('reports no write when the value already matches', () => {
    const doc = {}
    expect(applyStatus(doc, ACTIVE)).toBe(false)
    expect('archive' in doc).toBe(false)
  })
})

/**
 * Archiving a student, class or teacher revokes delivery via the real `reconcileGroup` recompute.
 * Seed `accessUserIds` first (the reconciler writes only on drift); it does not remove synced copies from tablets.
 */
const { reconcileGroup } = require('../../../access-user-ids/reconcile')

const archiveFakeDb = (docs) => {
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
const noDefinitions = async () => []
const enrolledCore = (id, classId, over = {}) => Object.assign({
  _id: id,
  rosterStudentCore: true,
  rosterOwned: true,
  items: [{ inputs: [{ name: 'student_name', value: id }, { name: 'classId', value: classId }] }]
}, over)
const klass = (id, teacherProfileIds, over = {}) =>
  Object.assign({ _id: id, rosterClass: true, teacherProfileIds }, over)
const teacher = (id, over = {}) => Object.assign({ _id: id, rosterTeacher: true }, over)

describe('archiving and accessUserIds delivery', () => {
  it('an archived student KEEPS her list -- the archived revision must reach the tablets that hold her', async () => {
    // Owner, 2026-11-13. A tablet pulls only documents naming its user; an emptied list hid the archive
    // from the very tablets still showing her.
    const db = archiveFakeDb([
      enrolledCore('s1', 'class-1', { archive: true, accessUserIds: ['t1', 't2'] }),
      klass('class-1', ['t1', 't2'])
    ])
    const result = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: noDefinitions, write: true })
    expect(result.written).toBe(0)
    expect(db.read('s1').accessUserIds).toEqual(['t1', 't2'])
    expect(db.read('s1').archive).toBe(true)
  })

  it('REVOKES an archived class -- and a classmate in an untouched class is unaffected', async () => {
    const db = archiveFakeDb([
      enrolledCore('s1', 'class-1', { accessUserIds: ['t1'] }),
      enrolledCore('s2', 'class-2', { accessUserIds: ['t2'] }),
      klass('class-1', ['t1'], { archive: true }),
      klass('class-2', ['t2'])
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: noDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual([])
    // The blast radius is the archived class and nothing else. A reconciler that revoked too widely would
    // look identical to a correct one from the acting admin's side.
    expect(db.read('s2').accessUserIds).toEqual(['t2'])
  })

  it('REVOKES a `closed` class too -- period close and archive share one mechanism', async () => {
    const db = archiveFakeDb([
      enrolledCore('s1', 'class-1', { accessUserIds: ['t1'] }),
      klass('class-1', ['t1'], { closed: true })
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: noDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual([])
  })

  it('REVOKES an archived TEACHER while her co-teacher keeps the same children', async () => {
    const db = archiveFakeDb([
      enrolledCore('s1', 'class-1', { accessUserIds: ['t1', 't2'] }),
      klass('class-1', ['t1', 't2']),
      teacher('t1', { archive: true }),
      teacher('t2')
    ])
    const result = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: noDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['t2'])
    expect(result.deactivatedTeachers).toBe(1)
  })

  it('leaves the CLASS DOCUMENT alone when a teacher is deactivated -- assignment history survives', async () => {
    const db = archiveFakeDb([
      enrolledCore('s1', 'class-1', { accessUserIds: ['t1'] }),
      klass('class-1', ['t1'], { _rev: '1-a' }),
      teacher('t1', { archive: true })
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: noDefinitions, write: true })
    // Filtered at derivation, never edited out of the roster's record of who was assigned -- which is also
    // what makes reactivation a one-field edit instead of a re-import.
    expect(db.read('class-1').teacherProfileIds).toEqual(['t1'])
    expect(db.read('class-1')._rev).toBe('1-a')
  })

  it('a teacher with no profile document is NOT treated as deactivated', async () => {
    // The profile read is a FILTER, not an allow-list. Reading it as an allow-list would revoke every
    // teacher in any group whose profiles are not marked `rosterTeacher` -- a total blackout dressed up as
    // a tidy-up, and one no import asked for.
    const db = archiveFakeDb([
      enrolledCore('s1', 'class-1'),
      klass('class-1', ['t1'])
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: noDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['t1'])
  })

  it('RE-ACTIVATING recomputes delivery on the next reconcile -- the archived list was frozen, not final', async () => {
    const db = archiveFakeDb([
      enrolledCore('s1', 'class-1', { archive: true, accessUserIds: ['old-teacher'] }),
      klass('class-1', ['t1'])
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: noDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['old-teacher'])

    const doc = db.read('s1')
    expect(applyStatus(doc, ACTIVE)).toBe(true)
    expect('archive' in doc).toBe(false)
    await db.put(doc)
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions: noDefinitions, write: true })
    expect(db.read('s1').accessUserIds).toEqual(['t1'])
  })
})
