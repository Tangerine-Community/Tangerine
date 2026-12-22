// `findAll` is spied on, not replaced: the real implementation still runs, so every other test in this
// file exercises the real paging. Only the CALL is observable, which is what the streaming contract is.
jest.mock('./paged-find', () => {
  const actual = jest.requireActual('./paged-find')
  return Object.assign({}, actual, { findAll: jest.fn(actual.findAll) })
})

const { findAll } = require('./paged-find')
const { reconcileResponseAccess, reconcileStudentLogAccess, reconcilePlacementLogAccess, isStampable, isStudentLog, classIdOf } = require('./reconcile-responses')

/**
 * A group database standing in for CouchDB. `find` dispatches on the two selectors the reconciler
 * sends — roster classes, and all responses — so a change to either shows up here.
 */
const fakeDb = (docs) => {
  const store = new Map(docs.map(d => [d._id, d]))
  return {
    find: async ({ selector }) => {
      const all = [...store.values()]
      if (selector.rosterClass === true) return { docs: all.filter(d => d.rosterClass === true) }
      if (selector.collection === 'TangyFormResponse') return { docs: all.filter(d => d.collection === 'TangyFormResponse') }
      return { docs: [] }
    },
    put: async (doc) => { store.set(doc._id, Object.assign({}, doc, { _rev: '2-x' })); return { ok: true } },
    read: id => store.get(id)
  }
}

const rosterClass = (id, teacherProfileIds) => ({ _id: id, rosterClass: true, teacherProfileIds })

const response = (id, over = {}) => Object.assign({
  _id: id, collection: 'TangyFormResponse', type: 'response'
}, over)

// Everyone is trusted unless a test says otherwise; the trust cases pass their own sets.
const ANYONE = { trusted: { has: () => true }, blocked: new Set(), stated: { has: () => true } }

describe('reconcileResponseAccess', () => {
  it('reports drift and writes nothing by default', async () => {
    const db = fakeDb([
      rosterClass('classA', ['t1', 't2']),
      response('r1', { classId: 'classA' })
    ])
    const result = await reconcileResponseAccess(db, { userTrust: ANYONE })
    expect(result.written).toBe(0)
    expect(result.drifted).toHaveLength(1)
    expect(result.drifted[0]).toMatchObject({ _id: 'r1', classId: 'classA', computed: ['t1', 't2'], missing: ['t1', 't2'] })
    expect(db.read('r1').accessUserIds).toBeUndefined()
  })

  it('stamps the class teachers when asked, patching only the one field', async () => {
    const db = fakeDb([
      rosterClass('classA', ['t2', 't1']),
      response('r1', { classId: 'classA', score: 35, items: [{ id: 'x' }] })
    ])
    const result = await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(1)
    expect(db.read('r1').accessUserIds).toEqual(['t1', 't2']) // normalized (deduped + sorted)
    expect(db.read('r1').score).toBe(35)
    expect(db.read('r1').items).toEqual([{ id: 'x' }])
  })

  it('stamps registers — attendance, behavior, scores — the same way', async () => {
    const db = fakeDb([
      rosterClass('classA', ['t1', 't2']),
      response('att', { type: 'attendance', classId: 'classA', form: { id: 'attendance' } }),
      response('beh', { type: 'behavior', classId: 'classA', form: { id: 'behavior' } }),
      response('sco', { type: 'scores', classId: 'classA', form: { id: 'scores' } })
    ])
    const result = await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(3)
    expect(db.read('att').accessUserIds).toEqual(['t1', 't2'])
    expect(db.read('beh').accessUserIds).toEqual(['t1', 't2'])
    expect(db.read('sco').accessUserIds).toEqual(['t1', 't2'])
  })

  it('resolves an assessment classId from studentRegistrationDoc metadata when top-level is absent', async () => {
    const db = fakeDb([
      rosterClass('classA', ['t1']),
      response('r1', { metadata: { studentRegistrationDoc: { id: 's1', classId: 'classA' } } })
    ])
    const result = await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(1)
    expect(db.read('r1').accessUserIds).toEqual(['t1'])
  })

  it('NEVER clobbers: a teacherless / unknown class is counted, not written empty', async () => {
    const db = fakeDb([
      rosterClass('classA', []),                                  // known but no teachers
      response('r1', { classId: 'classA', accessUserIds: ['t9'] }), // has a stale list already
      response('r2', { classId: 'ghostClass', accessUserIds: ['t9'] }) // class not in roster at all
    ])
    const result = await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(0)
    expect(result.teacherless).toBe(2)
    expect(db.read('r1').accessUserIds).toEqual(['t9']) // untouched, not erased
    expect(db.read('r2').accessUserIds).toEqual(['t9'])
  })

  it('removes a stale teacher no longer on the class (the list is the class truth)', async () => {
    const db = fakeDb([
      rosterClass('classA', ['t1']),
      response('r1', { classId: 'classA', accessUserIds: ['t1', 'tGone'] })
    ])
    const result = await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(1)
    expect(db.read('r1').accessUserIds).toEqual(['t1'])
  })

  it('is idempotent — a second run reports no drift and writes nothing', async () => {
    const db = fakeDb([
      rosterClass('classA', ['t1', 't2']),
      response('r1', { classId: 'classA' })
    ])
    await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    const second = await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(second.drifted).toHaveLength(0)
    expect(second.written).toBe(0)
  })

  it('excludes roster + derived documents', () => {
    expect(isStampable({ collection: 'TangyFormResponse', classId: 'c', form: { id: 'student-registration' } })).toBe(false)
    expect(isStampable({ collection: 'TangyFormResponse', classId: 'c', form: { id: 'class-registration' } })).toBe(false)
    expect(isStampable({ collection: 'TangyFormResponse', classId: 'c', type: 'placement-log' })).toBe(false)
    expect(isStampable({ collection: 'TangyFormResponse', classId: 'c', type: 'student-log' })).toBe(false)
    expect(isStampable({ collection: 'TangyFormResponse', classId: 'c', type: 'usage-log' })).toBe(false)
    expect(isStampable({ collection: 'TangyFormResponse', type: 'response' })).toBe(false) // no classId
    expect(isStampable({ collection: 'TangyFormResponse', classId: 'c', type: 'response' })).toBe(true)
  })

  it('classIdOf prefers the top-level classId over the metadata', () => {
    expect(classIdOf({ classId: 'top', metadata: { studentRegistrationDoc: { classId: 'meta' } } })).toBe('top')
    expect(classIdOf({ metadata: { studentRegistrationDoc: { classId: 'meta' } } })).toBe('meta')
    expect(classIdOf({})).toBe('')
  })

  it('does NOT stamp student-log through the plain reconciler', () => {
    expect(isStampable({ collection: 'TangyFormResponse', classId: 'c', form: { id: 'student-log' } })).toBe(false)
    expect(isStampable({ collection: 'TangyFormResponse', classId: 'c', type: 'student-log' })).toBe(false)
    expect(isStudentLog({ collection: 'TangyFormResponse', type: 'student-log' })).toBe(true)
  })

  /**
   * The response scan must stream: keep only matching rows per page, never the whole group in memory.
   */
  it('streams the response scan instead of holding the whole table', async () => {
    const seen = []
    const db = fakeDb([
      rosterClass('classA', ['t1', 't2']),
      response('r1', { classId: 'classA' })
    ])
    const find = db.find
    db.find = async (query) => { seen.push(query); return find(query) }
    findAll.mockClear()
    await reconcileResponseAccess(db, { userTrust: ANYONE })
    const responseRead = findAll.mock.calls.find(([, selector]) => selector && selector.collection === 'TangyFormResponse')
    expect(responseRead).toBeDefined()
    expect(typeof (responseRead[2] || {}).onPage).toBe('function')
  })

  /**
   * `scanned` still counts every document read, not only the ones retained.
   */
  it('counts every document read in `scanned`, not only the stampable ones', async () => {
    const db = fakeDb([
      rosterClass('classA', ['t1', 't2']),
      response('r1', { classId: 'classA' }),                       // stampable
      response('r2', { type: 'usage-log', classId: 'classA' }),    // not
      response('r3', {})                                            // not -- no classId
    ])
    const result = await reconcileResponseAccess(db, { userTrust: ANYONE })
    expect(result.scanned).toBe(3)
    expect(result.stampable).toBe(1)
  })
})

/**
 * A group database for the eval-log reconciler: it also dispatches the student-core selector, which the
 * plain reconciler never sends.
 */
const logDb = (docs) => {
  const store = new Map(docs.map(d => [d._id, d]))
  return {
    find: async ({ selector }) => {
      const all = [...store.values()]
      if (selector.rosterClass === true) return { docs: all.filter(d => d.rosterClass === true) }
      if (selector.rosterStudentCore === true) return { docs: all.filter(d => d.rosterStudentCore === true) }
      if (selector.collection === 'TangyFormResponse') return { docs: all.filter(d => d.collection === 'TangyFormResponse') }
      return { docs: [] }
    },
    put: async (doc) => { store.set(doc._id, Object.assign({}, doc, { _rev: '2-x' })); return { ok: true } },
    read: id => store.get(id)
  }
}

const rosterClassG = (id, teacherProfileIds, groupNodeId) => ({ _id: id, rosterClass: true, teacherProfileIds, groupNodeId })
const core = (id, classIds) => ({ _id: id, rosterStudentCore: true, items: [{ inputs: [{ name: 'classId', value: classIds }] }] })
const studentLog = (id, over = {}) => Object.assign({
  _id: id, collection: 'TangyFormResponse', type: 'student-log', form: { id: 'student-log' },
  items: [{ inputs: [] }]
}, over)
const withDest = (destGroup) => ({ items: [{ inputs: [{ name: 'destinationCurriculumId', value: destGroup }] }] })

describe('reconcileStudentLogAccess', () => {
  it('ADDS a teacher newly on the source class, without a re-save', async () => {
    const db = logDb([
      rosterClassG('classA', ['t1', 't2'], 'gA'),               // t2 was added after the row was written
      core('s1', ['classA']),
      studentLog('log1', { classId: 'classA', studentId: 's1', accessUserIds: ['t1'] })
    ])
    const result = await reconcileStudentLogAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(1)
    expect(db.read('log1').accessUserIds).toEqual(['t1', 't2'])
  })

  it('unions the destination class within the same subject, resolved by the enrolled group', async () => {
    const db = logDb([
      rosterClassG('classSrc', ['t1'], 'gSrc'),
      rosterClassG('classDest', ['t2'], 'gDest'),
      core('s1', ['classDest']),                                 // she now sits in the destination class
      studentLog('log1', Object.assign({ classId: 'classSrc', studentId: 's1', accessUserIds: ['t1'] }, withDest('gDest')))
    ])
    const result = await reconcileStudentLogAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(1)
    expect(db.read('log1').accessUserIds).toEqual(['t1', 't2'])
  })

  it('resolves a destination recorded as a curriculum FORM id, not only a group-node id', async () => {
    // `destinationCurriculumId` is the curriculum form id (`form-...`) the destination binds, not the group-node id.
    const dest = { _id: 'classDest', rosterClass: true, teacherProfileIds: ['t2'], groupNodeId: 'grade2-3kusimbua',
      items: [{ inputs: [{ name: 'curriculum', value: [{ name: 'form-52ea0c44' }] }] }] }
    const db = logDb([
      rosterClassG('classSrc', ['t1'], 'grade2-awali-maneno'),
      dest,
      core('s1', ['classDest']),                                  // she now sits in the destination class
      studentLog('log1', Object.assign({ classId: 'classSrc', studentId: 's1', accessUserIds: ['t1'] }, withDest('form-52ea0c44')))
    ])
    const result = await reconcileStudentLogAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(1)
    expect(db.read('log1').accessUserIds).toEqual(['t1', 't2'])
  })

  it('does NOT leak to a destination-group class the student is not enrolled in (per-subject isolation)', async () => {
    const db = logDb([
      rosterClassG('classSrc', ['t1'], 'gSrc'),
      rosterClassG('classDest', ['t2'], 'gDest'),               // exists, bound to gDest, but she is not in it
      core('s1', ['classSrc']),
      studentLog('log1', Object.assign({ classId: 'classSrc', studentId: 's1', accessUserIds: ['t1'] }, withDest('gDest')))
    ])
    const result = await reconcileStudentLogAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(0)
    expect(db.read('log1').accessUserIds).toEqual(['t1'])
  })

  it('NEVER subtracts — a teacher no longer on the class keeps her historical access', async () => {
    const db = logDb([
      rosterClassG('classA', ['t1'], 'gA'),
      core('s1', ['classA']),
      studentLog('log1', { classId: 'classA', studentId: 's1', accessUserIds: ['t1', 'tGone'] })
    ])
    const result = await reconcileStudentLogAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(0)                              // nothing to add; tGone stays put
    expect(db.read('log1').accessUserIds).toEqual(['t1', 'tGone'])
  })

  it('never writes empty over a stamped row whose class the roster does not know', async () => {
    const db = logDb([
      core('s1', []),
      studentLog('log1', { classId: 'ghostClass', studentId: 's1', accessUserIds: ['t9'] })
    ])
    const result = await reconcileStudentLogAccess(db, { userTrust: ANYONE, write: true })
    expect(result.written).toBe(0)
    expect(result.teacherless).toBe(1)
    expect(db.read('log1').accessUserIds).toEqual(['t9'])
  })

  it('is idempotent — a second run reports no drift and writes nothing', async () => {
    const db = logDb([
      rosterClassG('classA', ['t1', 't2'], 'gA'),
      core('s1', ['classA']),
      studentLog('log1', { classId: 'classA', studentId: 's1', accessUserIds: ['t1'] })
    ])
    await reconcileStudentLogAccess(db, { userTrust: ANYONE, write: true })
    const second = await reconcileStudentLogAccess(db, { userTrust: ANYONE, write: true })
    expect(second.drifted).toHaveLength(0)
    expect(second.written).toBe(0)
  })
})

/**
 * The placement-row reconciler reads the CORES and the rows — never the classes, because a row's
 * delivery list is the child's, not the class's.
 */
const placementDb = (docs) => {
  const store = new Map(docs.map(d => [d._id, d]))
  return {
    find: async ({ selector }) => {
      const all = [...store.values()]
      if (selector.rosterStudentCore === true) return { docs: all.filter(d => d.rosterStudentCore === true) }
      if (selector.collection === 'TangyFormResponse') return { docs: all.filter(d => d.collection === 'TangyFormResponse') }
      return { docs: [] }
    },
    allDocs: async ({ startkey, endkey }) => ({
      rows: [...store.values()]
        .filter(d => d._id >= startkey && d._id <= endkey)
        .map(doc => ({ id: doc._id, doc }))
    }),
    put: async (doc) => { store.set(doc._id, Object.assign({}, doc, { _rev: '2-x' })); return { ok: true } },
    read: id => store.get(id)
  }
}

const coreWithAccess = (id, accessUserIds) => ({ _id: id, rosterStudentCore: true, accessUserIds })
const placementRow = (id, over = {}) => Object.assign({
  _id: 'placement-log_' + id, collection: 'TangyFormResponse', type: 'placement-log'
}, over)

describe('reconcilePlacementLogAccess', () => {
  /**
   * The live failure, in one test: three of six rows were written before the co-teacher arrived, so her
   * device never received them — and because `classId` is a projection of this log, her tablet folded a
   * different current group for the same children.
   */
  it('gives a row written before a co-teacher arrived the child’s full delivery list', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      placementRow('a', { studentId: 's1', accessUserIds: ['t1'] })
    ])
    const result = await reconcilePlacementLogAccess(db, { write: true })
    expect(result.written).toBe(1)
    expect(db.read('placement-log_a').accessUserIds).toEqual(['t1', 't2'])
  })

  it('NEVER subtracts — a teacher no longer on the class keeps the row she already has', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1']),
      placementRow('a', { studentId: 's1', accessUserIds: ['t1', 'tGone'] })
    ])
    const result = await reconcilePlacementLogAccess(db, { write: true })
    expect(result.written).toBe(0)
    expect(db.read('placement-log_a').accessUserIds).toEqual(['t1', 'tGone'])
  })

  /** Writing an empty list would ERASE a delivery that is working, which is worse than doing nothing. */
  it('leaves a row alone when the child is unknown or carries no list, and counts it', async () => {
    const db = placementDb([
      coreWithAccess('s1', []),
      placementRow('a', { studentId: 's1', accessUserIds: ['t1'] }),
      placementRow('b', { studentId: 'GONE', accessUserIds: ['t1'] }),
      placementRow('c', { accessUserIds: ['t1'] })
    ])
    const result = await reconcilePlacementLogAccess(db, { write: true })
    expect(result.written).toBe(0)
    expect(result.unknownStudent).toBe(3)
    expect(db.read('placement-log_a').accessUserIds).toEqual(['t1'])
  })

  /** SEF's rows are not all `collection: TangyFormResponse`; a missed row is the whole bug. */
  it('finds rows by id prefix when they are not response documents', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      { _id: 'placement-log_z', studentId: 's1', accessUserIds: ['t1'] }
    ])
    const result = await reconcilePlacementLogAccess(db, { write: true })
    expect(result.written).toBe(1)
    expect(db.read('placement-log_z').accessUserIds).toEqual(['t1', 't2'])
  })

  it('reads the student from an input when there is no top-level studentId', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      placementRow('a', { accessUserIds: ['t1'], items: [{ inputs: [{ name: 'studentId', value: 's1' }] }] })
    ])
    expect((await reconcilePlacementLogAccess(db, { write: true })).written).toBe(1)
  })

  it('is idempotent — a second run reports no drift and writes nothing', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      placementRow('a', { studentId: 's1', accessUserIds: ['t1'] })
    ])
    await reconcilePlacementLogAccess(db, { write: true })
    const second = await reconcilePlacementLogAccess(db, { write: true })
    expect(second.drifted).toHaveLength(0)
    expect(second.written).toBe(0)
  })

  it('reports drift without writing when write is not passed', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      placementRow('a', { studentId: 's1', accessUserIds: ['t1'] })
    ])
    const result = await reconcilePlacementLogAccess(db)
    expect(result.drifted).toHaveLength(1)
    expect(result.written).toBe(0)
    expect(db.read('placement-log_a').accessUserIds).toEqual(['t1'])
  })
})

/**
 * The four defects found reviewing the placement-log reconciler on 2026-08-15. Each of these fails
 * against the code as committed in `a4e6552ef`; they are the specification for the fix, not a
 * description of current behaviour.
 */
describe('reconcilePlacementLogAccess — defects found in review', () => {
  /**
   * A group holding both row shapes must still reconcile the id-prefix rows, not only the response-selector ones.
   */
  it('reconciles rows of BOTH shapes when a group holds a mix', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      placementRow('a', { studentId: 's1', accessUserIds: ['t1'] }),      // a response document
      { _id: 'placement-log_b', studentId: 's1', accessUserIds: ['t1'] }  // SEF's shape: not one
    ])
    const result = await reconcilePlacementLogAccess(db, { write: true })
    expect(result.scanned).toBe(2)
    expect(result.written).toBe(2)
    expect(db.read('placement-log_a').accessUserIds).toEqual(['t1', 't2'])
    expect(db.read('placement-log_b').accessUserIds).toEqual(['t1', 't2'])
  })

  /** A row reached from both sources is one row, not two. */
  it('does not scan or write the same row twice', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      placementRow('a', { studentId: 's1', accessUserIds: ['t1'] })
    ])
    const result = await reconcilePlacementLogAccess(db, { write: true })
    expect(result.scanned).toBe(1)
    expect(result.written).toBe(1)
  })

  /**
   * A 409 conflict on one row must not stop the remaining rows from being stamped.
   */
  it('keeps stamping after one row write conflicts, and counts the conflict', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      placementRow('a', { studentId: 's1', accessUserIds: ['t1'] }),
      placementRow('b', { studentId: 's1', accessUserIds: ['t1'] })
    ])
    const put = db.put
    let conflicted = false
    db.put = async (doc) => {
      if (!conflicted) {
        conflicted = true
        const error = new Error('Document update conflict')
        error.status = 409
        throw error
      }
      return put(doc)
    }
    const result = await reconcilePlacementLogAccess(db, { write: true })
    expect(result.written).toBe(1)
    expect(result.conflicts).toBe(1)
    // Both rows are still reported as drifted: the conflicted one genuinely still is.
    expect(result.drifted).toHaveLength(2)
  })

  /**
   * THE PREFIX SCAN IS AN UNBOUNDED `include_docs` READ OF EVERY PLACEMENT ROW IN THE GROUP, on
   * every sync, for every group. Fine at SEF's six rows; a table scan at district scale. Read it in
   * pages the way the import path already chunks its writes.
   */
  it('reads the prefix range in bounded pages', async () => {
    const rows = []
    for (let n = 0; n < 250; n++) {
      rows.push(placementRow('r' + String(n).padStart(4, '0'), { studentId: 's1', accessUserIds: ['t1'] }))
    }
    const db = placementDb([coreWithAccess('s1', ['t1', 't2'])].concat(rows))
    const seen = []
    const allDocs = db.allDocs
    db.allDocs = async (options) => {
      seen.push(options)
      const page = await allDocs(options)
      return options.limit ? { rows: page.rows.slice(0, options.limit) } : page
    }
    const result = await reconcilePlacementLogAccess(db, { write: true })
    expect(result.scanned).toBe(250)
    expect(result.written).toBe(250)
    expect(seen.length).toBeGreaterThan(1)
    seen.forEach(options => {
      expect(options.limit).toBeDefined()
      expect(options.limit).toBeLessThanOrEqual(200)
    })
  })

  /**
   * The rule this reconciler defends: a row's delivery list is the CHILD's. Re-deriving it from the
   * classes would let the two drift, and the drift is invisible from the server. Pinned so that a
   * later "improvement" that reads `teacherProfileIds` here fails loudly.
   */
  it('never reads class documents', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      placementRow('a', { studentId: 's1', accessUserIds: ['t1'] })
    ])
    const find = db.find
    db.find = async (query) => {
      const selector = JSON.stringify(query.selector || {})
      if (selector.includes('rosterClass') || selector.includes('teacherProfileIds')) {
        throw new Error('the placement reconciler must not read classes')
      }
      return find(query)
    }
    const result = await reconcilePlacementLogAccess(db, { write: true })
    expect(result.written).toBe(1)
  })

  /** Delivery is a SET. A row carrying the same ids in another order has not drifted. */
  it('does not rewrite a row whose list is already correct but differently ordered', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      placementRow('a', { studentId: 's1', accessUserIds: ['t2', 't1'] })
    ])
    const result = await reconcilePlacementLogAccess(db, { write: true })
    expect(result.drifted).toHaveLength(0)
    expect(result.written).toBe(0)
  })

  /** An input present but empty is no student id at all — untouched and counted, never stamped. */
  it('counts a row whose studentId input is an empty string', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      placementRow('a', { accessUserIds: ['t1'], items: [{ inputs: [{ name: 'studentId', value: '' }] }] })
    ])
    const result = await reconcilePlacementLogAccess(db, { write: true })
    expect(result.written).toBe(0)
    expect(result.unknownStudent).toBe(1)
    expect(db.read('placement-log_a').accessUserIds).toEqual(['t1'])
  })
})

/**
 * Deactivation and the records: the one deliberate exception to "never write empty", and the three cases that must not write empty.
 */
const teacherAwareDb = (docs) => {
  const store = new Map(docs.map(d => [d._id, d]))
  return {
    find: async ({ selector }) => {
      const all = [...store.values()]
      if (selector.rosterClass === true) return { docs: all.filter(d => d.rosterClass === true) }
      if (selector.rosterTeacher === true) return { docs: all.filter(d => d.rosterTeacher === true) }
      if (selector.rosterStudentCore === true) return { docs: all.filter(d => d.rosterStudentCore === true) }
      if (selector.collection === 'TangyFormResponse') return { docs: all.filter(d => d.collection === 'TangyFormResponse') }
      return { docs: [] }
    },
    put: async (doc) => { store.set(doc._id, Object.assign({}, doc, { _rev: '2-x' })); return { ok: true } },
    read: id => store.get(id)
  }
}
const klass = (id, teacherProfileIds, over = {}) =>
  Object.assign({ _id: id, rosterClass: true, teacherProfileIds }, over)
const teacherDoc = (id, over = {}) => Object.assign({ _id: id, rosterTeacher: true }, over)

describe('reconcileResponseAccess and deactivation', () => {
  it('REVOKES the records of an archived class', async () => {
    const db = teacherAwareDb([
      klass('classA', ['t1', 't2'], { archive: true }),
      response('r1', { classId: 'classA', accessUserIds: ['t1', 't2'] })
    ])
    const result = await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('r1').accessUserIds).toEqual([])
    expect(result.revoked).toBe(1)
    expect(result.drifted[0]).toMatchObject({ _id: 'r1', deactivatedClass: true })
  })

  it('REVOKES the records of a `closed` class -- period close reached the cores but not these', async () => {
    const db = teacherAwareDb([
      klass('classA', ['t1'], { closed: true }),
      response('r1', { classId: 'classA', accessUserIds: ['t1'] })
    ])
    await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('r1').accessUserIds).toEqual([])
  })

  it('REVOKES when every named teacher has been deactivated', async () => {
    // The class itself is untouched, so the only reason its records stop delivering is the teacher. A
    // reconciler that filtered teachers but kept the "empty means unknown" guard would silently skip this.
    const db = teacherAwareDb([
      klass('classA', ['t1']),
      teacherDoc('t1', { archive: true }),
      response('r1', { classId: 'classA', accessUserIds: ['t1'] })
    ])
    const result = await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('r1').accessUserIds).toEqual([])
    expect(result.revoked).toBe(1)
  })

  it('NARROWS to the surviving teacher when only one of two is deactivated', async () => {
    const db = teacherAwareDb([
      klass('classA', ['t1', 't2']),
      teacherDoc('t1', { archive: true }),
      teacherDoc('t2'),
      response('r1', { classId: 'classA', accessUserIds: ['t1', 't2'] })
    ])
    const result = await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('r1').accessUserIds).toEqual(['t2'])
    // Narrowing is not the deliberate empty-write, so it is not counted as one.
    expect(result.revoked).toBe(0)
  })

  it('leaves an UNKNOWN class alone -- missing information is not an answer', async () => {
    const db = teacherAwareDb([
      response('r1', { classId: 'ghost', accessUserIds: ['t1'] })
    ])
    const result = await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('r1').accessUserIds).toEqual(['t1'])
    expect(result.written).toBe(0)
    expect(result.teacherless).toBe(1)
    expect(result.revoked).toBe(0)
  })

  it('leaves a class that has NEVER named a teacher alone -- assignment still pending', async () => {
    // The distinction that makes the revocation safe: a class awaiting its assignment file looks exactly
    // like a deactivated one if you only look at the computed list.
    const db = teacherAwareDb([
      klass('classA', []),
      response('r1', { classId: 'classA', accessUserIds: ['t1'] })
    ])
    const result = await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('r1').accessUserIds).toEqual(['t1'])
    expect(result.teacherless).toBe(1)
    expect(result.revoked).toBe(0)
  })

  it('RESTORES the records when the class is un-archived', async () => {
    const db = teacherAwareDb([
      klass('classA', ['t1'], { archive: true }),
      response('r1', { classId: 'classA', accessUserIds: ['t1'] })
    ])
    await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('r1').accessUserIds).toEqual([])

    const revived = db.read('classA')
    delete revived.archive
    await db.put(revived)
    await reconcileResponseAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('r1').accessUserIds).toEqual(['t1'])
  })
})

describe('reconcileStudentLogAccess and deactivation', () => {
  it('does NOT withdraw history from a deactivated teacher -- the eval log only ever adds', async () => {
    // Deliberate asymmetry, not an oversight: an eval-log row records an assessment that did happen, and
    // the teacher who held the child then keeps read-access to it. Revoking history is a separate problem.
    const db = teacherAwareDb([
      klass('classA', ['t1'], { archive: true }),
      teacherDoc('t1', { archive: true }),
      {
        _id: 'log1',
        collection: 'TangyFormResponse',
        type: 'student-log',
        classId: 'classA',
        accessUserIds: ['t1'],
        items: [{ inputs: [{ name: 'studentId', value: 's1' }] }]
      }
    ])
    await reconcileStudentLogAccess(db, { userTrust: ANYONE, write: true })
    expect(db.read('log1').accessUserIds).toEqual(['t1'])
  })
})

// Either flag archives a response (owner, 2026-11-09): the editor sets `archived`, Teach sets `archive`,
// and `archive` is to be retired (TBD, parked). An archived response is not stamped, on either flag.
describe('either archive flag excludes a response', () => {
  it.each([['archive'], ['archived']])('isStampable and isStudentLog refuse a response archived by %s', (flag) => {
    expect(isStampable({ collection: 'TangyFormResponse', classId: 'c', type: 'response', [flag]: true })).toBe(false)
    expect(isStudentLog({ collection: 'TangyFormResponse', type: 'student-log', [flag]: true })).toBe(false)
  })

  it('ADMIT: with neither flag both still accept', () => {
    expect(isStampable({ collection: 'TangyFormResponse', classId: 'c', type: 'response' })).toBe(true)
    expect(isStudentLog({ collection: 'TangyFormResponse', type: 'student-log' })).toBe(true)
  })
})

describe('reconcilePlacementLogAccess reports failures instead of swallowing them', () => {
  it('a row write that fails for any reason but 409 is counted failed and thrown after the pass', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      placementRow('a', { studentId: 's1', accessUserIds: ['t1'] }),
      placementRow('b', { studentId: 's1', accessUserIds: ['t1'] })
    ])
    const put = db.put
    db.put = async (doc) => {
      if (doc._id === 'placement-log_a') { throw Object.assign(new Error('server error'), { status: 500 }) }
      return put(doc)
    }
    const failure = await reconcilePlacementLogAccess(db, { write: true }).catch(e => e)
    expect(failure).toBeInstanceOf(Error)
    expect(failure.summary.failed).toBe(1)
    expect(failure.summary.conflicts).toBe(0)
    expect(failure.summary.written).toBe(1)
    expect(db.read('placement-log_b').accessUserIds).toEqual(['t1', 't2'])
  })

  it('a failed scan for type-marked rows is thrown, not read as "there are none"', async () => {
    const db = placementDb([
      coreWithAccess('s1', ['t1', 't2']),
      placementRow('a', { studentId: 's1', accessUserIds: ['t1'] })
    ])
    const find = db.find
    db.find = async (q) => {
      if (q.selector.collection === 'TangyFormResponse') { throw Object.assign(new Error('find down'), { status: 500 }) }
      return find(q)
    }
    await expect(reconcilePlacementLogAccess(db, { write: true })).rejects.toThrow('find down')
  })
})
