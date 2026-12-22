/**
 * The eval-log conflict pass reads only what changed since its last pass (a resolved row can only
 * conflict again through a new write). Runs against a real PouchDB so conflicts and sequences are real.
 */

jest.mock('tangy-log', () => ({ log: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }))

const os = require('os')
const path = require('path')
const PouchDB = require('pouchdb')

const { resolveEvalLogConflicts } = require('./eval-log-conflicts')

let db
let seq = 0

beforeEach(async () => {
  db = new PouchDB(path.join(os.tmpdir(), `eval-log-checkpoint-${process.pid}-${++seq}`))
})

afterEach(async () => { await db.destroy() })

const row = (id, rev, ts, score) => ({
  _id: id,
  _rev: rev,
  collection: 'TangyFormResponse',
  type: 'student-log',
  form: { id: 'student-log', title: 'Student Log' },
  timestamp: ts,
  tangerineModifiedOn: ts,
  items: [{ id: 'item1', inputs: [{ name: 'score', value: score }, { name: 'percentage', value: score }] }]
})

/** Two branches of one row, as a two-tablet sync leaves it. */
const conflict = (id, [revA, tsA, scoreA], [revB, tsB, scoreB]) =>
  db.bulkDocs([row(id, revA, tsA, scoreA), row(id, revB, tsB, scoreB)], { new_edits: false })

const rev = (gen, ch) => `${gen}-${ch.repeat(32)}`
const conflictsOf = async id => (await db.get(id, { conflicts: true }))._conflicts

it('a second pass with nothing written in between reads nothing', async () => {
  await conflict('student-log_a', [rev(1, 'a'), 1000, 78], [rev(1, 'b'), 2000, 56])
  await db.bulkDocs([row('student-log_b', undefined, 1000, 40)])

  const first = await resolveEvalLogConflicts(db, { write: true })
  expect(first).toMatchObject({ scanned: 2, conflicted: 1, resolved: 1 })

  const second = await resolveEvalLogConflicts(db, { write: true })
  // Its own write from the first pass is the one change left to see, and it is already resolved.
  expect(second.scanned).toBeLessThanOrEqual(1)
  expect(second).toMatchObject({ conflicted: 0, resolved: 0 })
  const third = await resolveEvalLogConflicts(db, { write: true })
  expect(third).toMatchObject({ scanned: 0, conflicted: 0 })
})

it('a row that conflicts AFTER a pass is resolved by the next one, and only it is read', async () => {
  await db.bulkDocs([row('student-log_a', undefined, 1000, 78), row('student-log_b', undefined, 1000, 40)])
  await resolveEvalLogConflicts(db, { write: true })
  await resolveEvalLogConflicts(db, { write: true })   // settle: nothing left to read

  // A second tablet's branch of row a arrives by sync.
  await db.bulkDocs([row('student-log_a', rev(1, 'c'), 3000, 56)], { new_edits: false })
  expect(await conflictsOf('student-log_a')).toHaveLength(1)

  const next = await resolveEvalLogConflicts(db, { write: true })
  expect(next).toMatchObject({ scanned: 1, conflicted: 1, resolved: 1 })
  expect(await conflictsOf('student-log_a')).toBeUndefined()
})

it('a row that failed to resolve is read again by the next pass', async () => {
  await conflict('student-log_a', [rev(1, 'a'), 1000, 78], [rev(1, 'b'), 2000, 56])
  const put = db.put.bind(db)
  // Only the row's own write fails: PouchDB's view indexing goes through `put` as well.
  db.put = async (doc, ...rest) => {
    if (doc && doc.type === 'student-log') { throw new Error('conflict: another device rewrote it') }
    return put(doc, ...rest)
  }
  const failed = await resolveEvalLogConflicts(db, { write: true })
  expect(failed).toMatchObject({ conflicted: 1, resolved: 0 })
  db.put = put

  const retried = await resolveEvalLogConflicts(db, { write: true })
  expect(retried).toMatchObject({ conflicted: 1, resolved: 1 })
  expect(await conflictsOf('student-log_a')).toBeUndefined()
})

it('a dry run does not move the checkpoint', async () => {
  await conflict('student-log_a', [rev(1, 'a'), 1000, 78], [rev(1, 'b'), 2000, 56])
  const dry = await resolveEvalLogConflicts(db, { write: false })
  expect(dry).toMatchObject({ conflicted: 1, resolved: 1 })

  const real = await resolveEvalLogConflicts(db, { write: true })
  expect(real).toMatchObject({ conflicted: 1, resolved: 1 })
  expect(await conflictsOf('student-log_a')).toBeUndefined()
})

it('other documents are not read at all', async () => {
  await db.bulkDocs([
    { _id: 'r1', collection: 'TangyFormResponse', form: { id: 'silabi' } },
    { _id: 'r2', collection: 'TangyFormResponse', form: { id: 'silabi' } },
    row('student-log_a', undefined, 1000, 78)
  ])
  const pass = await resolveEvalLogConflicts(db, { write: true })
  expect(pass.scanned).toBe(1)
})
