/**
 * Eval-log conflict pass against a real PouchDB of 40,000 docs. The conflicted row sorts last
 * (`student-log_` ids follow UUIDs), so a pass that stops at the cap must not report `conflicted: 0`.
 */

jest.mock('tangy-log', () => ({ log: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }))

const os = require('os')
const path = require('path')
const crypto = require('crypto')
const PouchDB = require('pouchdb')

const { resolveEvalLogConflicts } = require('./eval-log-conflicts')

const FILLER = 40000
const LOG_ID = 'student-log_kid-1_form-silabi_item1'

jest.setTimeout(10 * 60 * 1000)

let db

beforeAll(async () => {
  db = new PouchDB(path.join(os.tmpdir(), `eval-log-40k-${process.pid}`))
  for (let start = 0; start < FILLER; start += 2000) {
    const batch = []
    for (let n = start; n < Math.min(start + 2000, FILLER); n++) {
      batch.push({ _id: crypto.randomUUID(), collection: 'TangyFormResponse', form: { id: 'silabi' }, items: [] })
    }
    await db.bulkDocs(batch)
  }
  const row = (rev, ts, score) => ({
    _id: LOG_ID,
    _rev: rev,
    collection: 'TangyFormResponse',
    type: 'student-log',
    form: { id: 'student-log', title: 'Student Log' },
    timestamp: ts,
    tangerineModifiedOn: ts,
    items: [{ id: 'item1', inputs: [{ name: 'score', value: score }, { name: 'percentage', value: score }] }]
  })
  await db.bulkDocs([row('1-' + 'a'.repeat(32), 1000, 78), row('1-' + 'b'.repeat(32), 2000, 56)], { new_edits: false })
})

afterAll(async () => { await db.destroy() })

it('resolves a conflicted eval-log row that sorts after 40,000 responses', async () => {
  const before = await db.get(LOG_ID, { conflicts: true })
  expect(before._conflicts).toHaveLength(1)   // the fixture really is conflicted

  const summary = await resolveEvalLogConflicts(db, { write: true })

  expect(summary.cappedAt).toBeNull()
  expect(summary.conflicted).toBe(1)
  expect(summary.resolved).toBe(1)

  const after = await db.get(LOG_ID, { conflicts: true })
  expect(after._conflicts).toBeUndefined()
  // The admit case: newest wins (no source response to match), and the losing mark is kept visible.
  const score = after.items[0].inputs.find(i => i.name === 'score').value
  const contested = after.items[0].inputs.find(i => i.name === 'contestedScore').value
  expect([score, contested]).toEqual([56, 78])
})
