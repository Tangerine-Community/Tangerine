/**
 * The reconcilers against a real PouchDB across more than one page; a short read must write nothing.
 * `T_ROSTER_PAGE_SIZE` is set to 3 before the requires below, because `paged-find` reads it at first load.
 */

process.env.T_ROSTER_PAGE_SIZE = '3'

const os = require('os')
const path = require('path')
const PouchDB = require('pouchdb')
PouchDB.plugin(require('pouchdb-find'))

const { findAll } = require('./paged-find')
const { reconcileGroup, accessIdsDriftCheck } = require('./reconcile')

const loadDefinitions = async () => []

let db
let dbPath
let seq = 0

beforeEach(async () => {
  dbPath = path.join(os.tmpdir(), `roster-paging-${process.pid}-${++seq}`)
  db = new PouchDB(dbPath)
})

afterEach(async () => { await db.destroy() })

/**
 * A student core in the shape the import actually writes: the enrolment is a form INPUT named `classId`,
 * not a top-level field. Worth stating in a fixture, because a top-level `classId` reads perfectly and
 * yields an empty enrolment -- which is how a test can assert a union and be asserting nothing.
 */
const core = (n, classIds, extra = {}) => Object.assign({
  _id: `student-${n}`,
  rosterStudentCore: true,
  sisId: `S${n}`,
  items: [{ inputs: [{ name: 'classId', value: classIds }] }]
}, extra)

const klass = (id, teacherProfileIds, extra = {}) => Object.assign({
  _id: id, rosterClass: true, teacherProfileIds
}, extra)

const teacher = (id, extra = {}) => Object.assign({ _id: id, rosterTeacher: true }, extra)

const read = async id => db.get(id)

// Everyone is trusted unless a test says otherwise; the trust cases pass their own sets.
const ANYONE = { trusted: { has: () => true }, blocked: new Set(), stated: { has: () => true } }

describe('a whole-table read against a real adapter', () => {
  it('returns every row exactly once when the table spans many pages', async () => {
    // 10 rows at 3 per page: four pages, the last one short. The two ways this goes wrong are opposite --
    // a cursor that does not advance re-reads page one for ever, one that advances twice skips a page --
    // so both the COUNT and the identity of every row are asserted.
    await db.bulkDocs(Array.from({ length: 10 }, (_, i) => core(i, ['c1'])))
    const docs = await findAll(db, { rosterStudentCore: true })
    const ids = docs.map(d => d._id).sort()
    expect(docs.length).toBe(10)
    expect(new Set(ids).size).toBe(10)
    expect(ids).toEqual(Array.from({ length: 10 }, (_, i) => `student-${i}`).sort())
  })

  it('handles a table that is an EXACT multiple of the page size', async () => {
    // The off-by-one case: the last full page is followed by an empty one, and a reader that treated a
    // full page as "there must be more" without checking would loop, while one that treated it as the end
    // would stop three rows early. Nine rows at three per page is exactly that boundary.
    await db.bulkDocs(Array.from({ length: 9 }, (_, i) => core(i, ['c1'])))
    expect((await findAll(db, { rosterStudentCore: true })).length).toBe(9)
  })

  it('an empty table is an empty answer, not a hang', async () => {
    expect(await findAll(db, { rosterStudentCore: true })).toEqual([])
  })

  it('filters PER PAGE without losing rows that sit on a later page', async () => {
    // The shape `readPlacementRows` and `readStudentLogs` use. A filter applied to the accumulated result
    // is safe; a filter applied per page is only safe if the paging is, and the matches here are
    // deliberately placed on the last page.
    await db.bulkDocs([
      ...Array.from({ length: 8 }, (_, i) => ({ _id: `x-${i}`, collection: 'TangyFormResponse' })),
      { _id: 'y-1', collection: 'TangyFormResponse', type: 'student-log' },
      { _id: 'y-2', collection: 'TangyFormResponse', type: 'student-log' }
    ])
    const kept = []
    await findAll(db, { collection: 'TangyFormResponse' }, {
      onPage: docs => { for (const doc of docs) if (doc.type === 'student-log') kept.push(doc._id) }
    })
    expect(kept.sort()).toEqual(['y-1', 'y-2'])
  })
})

describe('reconcileGroup across pages, on a real adapter', () => {
  it('gives EVERY child her teachers, not just the children on the first page', async () => {
    // The regression this file was written for. With one page of three, a reader that stopped early would
    // leave students 3..9 with an empty union -- and empty is WRITTEN, so those children would stop
    // reaching a teacher who is still assigned to them.
    await db.bulkDocs([
      ...Array.from({ length: 10 }, (_, i) => core(i, ['c1'])),
      klass('c1', ['t1', 't2']),
      teacher('t1'), teacher('t2')
    ])
    const result = await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect(result.written).toBe(10)
    for (let i = 0; i < 10; i++) expect((await read(`student-${i}`)).accessUserIds).toEqual(['t1', 't2'])
  })

  it('collects teachers from classes spread across pages of the CLASS table too', async () => {
    // Per-subject teaching: a child's union is the union over her enrolments, so a short read of the
    // CLASS table is the same bug seen from the other side -- she keeps the teachers of the classes that
    // happened to be read and silently loses the rest.
    const classIds = Array.from({ length: 8 }, (_, i) => `c${i}`)
    await db.bulkDocs([
      core(0, classIds),
      ...classIds.map((id, i) => klass(id, [`t${i}`])),
      ...classIds.map((_, i) => teacher(`t${i}`))
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect((await read('student-0')).accessUserIds).toEqual(classIds.map((_, i) => `t${i}`).sort())
  })

  it('drops a DEACTIVATED teacher who sits on a later page of the profile table', async () => {
    // Archiving revokes by recompute, and the recompute reads the profile table to learn who is archived.
    // A short read of THAT table is the dangerous direction: the archived teacher is simply not seen as
    // archived, so she keeps every child, and the import reports the deactivation as done.
    await db.bulkDocs([
      core(0, ['c1']),
      klass('c1', ['t0', 't1', 't2', 't3', 't4', 't5', 't6']),
      ...Array.from({ length: 7 }, (_, i) => teacher(`t${i}`, { archive: i === 6 }))
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    // t6 is the last profile written, so it lands on the final page -- exactly where a truncated read
    // would lose it.
    expect((await read('student-0')).accessUserIds).toEqual(['t0', 't1', 't2', 't3', 't4', 't5'])
  })

  it('an archived CHILD on a later page keeps the list she had', async () => {
    await db.bulkDocs([
      ...Array.from({ length: 8 }, (_, i) => core(i, ['c1'], { accessUserIds: ['t1'], archive: i === 7 })),
      klass('c1', ['t1']), teacher('t1')
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect((await read('student-7')).accessUserIds).toEqual(['t1'])
    expect((await read('student-6')).accessUserIds).toEqual(['t1'])
  })

  it('a CLOSED class on a later page stops contributing', async () => {
    // Period close marks the classes; nothing is subtracted, the next full recompute simply omits them.
    const classIds = Array.from({ length: 7 }, (_, i) => `c${i}`)
    await db.bulkDocs([
      core(0, classIds),
      ...classIds.map((id, i) => klass(id, [`t${i}`], { closed: i >= 5 })),
      ...classIds.map((_, i) => teacher(`t${i}`))
    ])
    await reconcileGroup(db, { userTrust: ANYONE, loadDefinitions, write: true })
    expect((await read('student-0')).accessUserIds).toEqual(['t0', 't1', 't2', 't3', 't4'])
  })

  it('the drift CHECK sees the same table the write pass does', async () => {
    // The check is how anyone finds out this went wrong, so a paging bug in the check would hide a paging
    // bug in the write. Read-only: it must report all ten and change nothing.
    await db.bulkDocs([
      ...Array.from({ length: 10 }, (_, i) => core(i, ['c1'])),
      klass('c1', ['t1']), teacher('t1')
    ])
    const check = await accessIdsDriftCheck(db, { userTrust: ANYONE, loadDefinitions })
    expect(check.count).toBe(10)
    expect((await read('student-0')).accessUserIds).toBeUndefined()
  })
})

describe('the ceiling refuses rather than truncating', () => {
  it('throws, and writes NOTHING, when the table is past maxDocs', async () => {
    // The whole justification for the ceiling being a throw. If it returned what it had, the children past
    // the cut-off would be recomputed to an empty union and written -- a silent revocation caused by a
    // read. So the assertion that matters is not the error, it is that no core was touched.
    await db.bulkDocs([
      ...Array.from({ length: 10 }, (_, i) => core(i, ['c1'], { accessUserIds: ['t1'] })),
      klass('c1', ['t1', 't2']), teacher('t1'), teacher('t2')
    ])
    await expect(findAll(db, { rosterStudentCore: true }, { maxDocs: 4 }))
      .rejects.toThrow(/read past 4 documents/)
    for (let i = 0; i < 10; i++) expect((await read(`student-${i}`)).accessUserIds).toEqual(['t1'])
  })
})

/**
 * The repository's roster-only reads on a real adapter; each filter must apply to every page.
 */
describe('the roster repository reads, across pages', () => {
  const repo = require('../modules/roster/services/roster-repository')

  it('drops ARCHIVED placement rows wherever the page boundary falls', async () => {
    // The archive filter is now part of the read. If it were applied per page and the paging were wrong,
    // the archived rows on later pages would come back and the fold would replay a retracted move.
    await db.bulkDocs(Array.from({ length: 10 }, (_, i) => ({
      _id: `placement-log_s${i}_0_seed1`, type: 'placement-log', studentId: `s${i}`, archive: i % 2 === 1
    })))
    const rows = await repo.readPlacementRows(db)
    expect(rows.map(r => r.studentId).sort()).toEqual(['s0', 's2', 's4', 's6', 's8'])
  })

  it('keeps the FIRST annex per core, and finds annexes on every page', async () => {
    // First-wins is the rule the callers each implemented; a second annex for one child must not displace
    // the first just because it landed on a later page.
    await db.bulkDocs([
      ...Array.from({ length: 8 }, (_, i) => ({ _id: `annex-a-${i}`, annexOf: `student-${i}`, createdBy: 'roster-import-service-account' })),
      { _id: 'annex-b-0', annexOf: 'student-0', createdBy: 'roster-import-service-account' }
    ])
    const byCore = await repo.readAnnexesByCoreId(db)
    expect(byCore.size).toBe(8)
    expect(byCore.get('student-0')._id).toBe('annex-a-0')
  })

  it('maps every class to its group node, not just the first page of classes', async () => {
    await db.bulkDocs(Array.from({ length: 9 }, (_, i) => ({
      _id: `c${i}`, rosterClass: true, groupNodeId: `g${i}`
    })))
    const map = await repo.readClassGroupNodeIds(db)
    expect(map.size).toBe(9)
    expect(map.get('c8')).toBe('g8')
  })
})
