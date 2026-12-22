/**
 * A response and its eval-log row must resolve to the same teacher's revision; the log row is re-derived from the response.
 */

jest.mock('tangy-log', () => ({ log: { warn: jest.fn(), info: jest.fn(), error: jest.fn() } }))

const {
  resolveEvalLogConflicts, chooseLogRevision, isEvalLogRow, sourceResponseIdOf, timeOf
} = require('./eval-log-conflicts')

const RESPONSE_ID = '4e102735'
const LOG_ID = 'student-log_kid-1_form-silabi_item1'

const logRow = (rev, ts, score, over = {}) => Object.assign({
  _id: LOG_ID,
  _rev: rev,
  collection: 'TangyFormResponse',
  type: 'student-log',
  form: { id: 'student-log', title: 'Student Log' },
  studentId: 'kid-1',
  timestamp: ts,
  tangerineModifiedOn: ts,
  items: [{
    id: 'item1',
    title: 'Student Log',
    inputs: [
      { name: 'studentId', value: 'kid-1' },
      { name: 'score', value: score },
      { name: 'percentage', value: score },
      { name: 'sourceResponseId', value: RESPONSE_ID }
    ]
  }]
}, over)

/**
 * A store keyed by `<id>@<rev>` as well as by id, so a conflicting revision is a real, separately
 * readable thing rather than a field on the winner. Keyed by id alone it could not tell a promotion
 * from a no-op.
 */
let mockDbs = 0
function conflictDb (docs, revisions = {}) {
  const store = new Map(docs.map(d => [d._id, JSON.parse(JSON.stringify(d))]))
  const byRev = new Map(Object.entries(revisions).map(([k, v]) => [k, JSON.parse(JSON.stringify(v))]))
  return {
    store, byRev, removed: [], puts: [],
    // A fresh name per store: the pass keys its checkpoint by database name.
    name: `mock-${++mockDbs}`,
    // The whole filtered feed on every call. `since` is ignored; the checkpoint is proven against a
    // real PouchDB in `eval-log-conflicts-checkpoint.integration.spec.js`.
    async changes ({ selector }) {
      const results = [...store.values()].filter(d => d.type === selector.type)
        .map(d => ({ id: d._id, seq: 'mock', doc: JSON.parse(JSON.stringify(d)) }))
      return { results, last_seq: 'mock' }
    },
    async get (id, opts) {
      if (opts && opts.rev) {
        const k = `${id}@${opts.rev}`
        if (!byRev.has(k)) { const e = new Error('missing'); e.status = 404; throw e }
        return JSON.parse(JSON.stringify(byRev.get(k)))
      }
      if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return JSON.parse(JSON.stringify(store.get(id)))
    },
    async put (doc) {
      this.puts.push(JSON.parse(JSON.stringify(doc)))
      const next = Object.assign({}, doc)
      delete next._conflicts
      store.set(doc._id, JSON.parse(JSON.stringify(next)))
      return { ok: true, id: doc._id, rev: doc._rev }
    },
    async remove (id, rev) { this.removed.push(`${id}@${rev}`); byRev.delete(`${id}@${rev}`); return { ok: true } },
    read: id => store.get(id)
  }
}

// ---------------------------------------------------------------------------------------------

describe('chooseLogRevision — the rule', () => {
  const a = logRow('7-f097', 1000, 78)
  const b = logRow('4-e9fd', 2000, 56)

  it('REGRESSION: the revision matching the WINNING response wins, whatever CouchDB picked', () => {
    // The whole finding. A is the revision-hash winner and is newer by nothing; the response the
    // server is serving was modified at B's time, so B's summary is the true one.
    expect(chooseLogRevision([a, b], 2000)._rev).toBe('4-e9fd')
    // …and the other way round, so this is the rule and not a preference for one of them.
    expect(chooseLogRevision([a, b], 1000)._rev).toBe('7-f097')
  })

  it('falls back to newest-wins when the response is unreadable', () => {
    // Deleted, or never synced. The same rule the device merge uses, so the two cannot disagree.
    expect(chooseLogRevision([a, b], null)._rev).toBe('4-e9fd')
  })

  it('falls back to newest-wins when NO revision matches the response', () => {
    // A response edited after the last log write. Nothing here summarises it yet, so the newest
    // summary stands until the device writes a fresh one.
    expect(chooseLogRevision([a, b], 9999)._rev).toBe('4-e9fd')
  })

  it('breaks a tie on `_rev`, so two servers reach the same answer', () => {
    const x = logRow('3-aaa', 5000, 1)
    const y = logRow('3-bbb', 5000, 2)
    expect(chooseLogRevision([x, y], null)._rev).toBe('3-bbb')
    expect(chooseLogRevision([y, x], null)._rev).toBe('3-bbb')
  })

  it('ADMIT CASE: one revision and no conflict returns that revision', () => {
    expect(chooseLogRevision([a], null)._rev).toBe('7-f097')
    expect(chooseLogRevision([], null)).toBe(null)
  })
})

describe('isEvalLogRow / sourceResponseIdOf / timeOf', () => {
  it('only a student-log row qualifies', () => {
    expect(isEvalLogRow(logRow('1-a', 1, 1))).toBe(true)
    expect(isEvalLogRow({ type: 'student-log' })).toBe(false)          // no form
    expect(isEvalLogRow({ form: { id: 'student-log' } })).toBe(false)  // no type
    expect(isEvalLogRow({ collection: 'TangyFormResponse', form: { id: 'form-silabi' } })).toBe(false)
    expect(isEvalLogRow(null)).toBe(false)
  })

  it('reads the source response id off the row', () => {
    expect(sourceResponseIdOf(logRow('1-a', 1, 1))).toBe(RESPONSE_ID)
    expect(sourceResponseIdOf({ items: [{ inputs: [] }] })).toBe(null)
    expect(sourceResponseIdOf({})).toBe(null)
  })

  it('reads a numeric or an ISO time, and 0 for neither', () => {
    expect(timeOf({ timestamp: 1500 })).toBe(1500)
    expect(timeOf({ lastModified: '2026-08-29T00:00:00.000Z' })).toBe(Date.parse('2026-08-29T00:00:00.000Z'))
    expect(timeOf({})).toBe(0)
    expect(timeOf(null)).toBe(0)
  })
})

describe('resolveEvalLogConflicts — finding 77 end to end', () => {
  const makeDb = () => {
    const winner = Object.assign(logRow('7-f097', 1000, 78), { _conflicts: ['4-e9fd'] })
    return conflictDb(
      [
        winner,
        // The response the server is serving: B's revision, modified at 2000.
        { _id: RESPONSE_ID, collection: 'TangyFormResponse', _rev: '6-7cfa', tangerineModifiedOn: 2000, classId: 'class-1' }
      ],
      { [`${LOG_ID}@4-e9fd`]: logRow('4-e9fd', 2000, 56) }
    )
  }

  it('REGRESSION: the row is promoted to the revision that matches the served response', async () => {
    const db = makeDb()
    const result = await resolveEvalLogConflicts(db, { write: true })
    expect(result).toMatchObject({ conflicted: 1, resolved: 1 })
    const row = db.read(LOG_ID)
    const score = row.items[0].inputs.find(i => i.name === 'score').value
    expect(score).toBe(56)
    // Written under the LIVE `_rev`, not the conflicting one — a put against a conflict branch cannot
    // promote it, and doing the delete first would leave the row with no winner in between.
    expect(db.puts[0]._rev).toBe('7-f097')
    expect(db.removed).toEqual([`${LOG_ID}@4-e9fd`])
  })

  it('REGRESSION: the losing value is recorded rather than vanishing', async () => {
    // "Neither teacher is told anything" is half the finding. Nothing acts on this field yet; it is
    // the record that an arbitration happened.
    const db = makeDb()
    await resolveEvalLogConflicts(db, { write: true })
    const row = db.read(LOG_ID)
    expect(row.contestedBy.length).toBe(1)
    expect(row.contestedBy[0]).toMatchObject({ rev: '7-f097', score: 78, timestamp: 1000 })
    // AND as an input, because that is the only half anything reads: the CSV export, the reports and
    // the student log section all walk `items[0].inputs`, so a doc-level field alone records the
    // arbitration where nobody looks.
    const input = name => row.items[0].inputs.find(i => i.name === name)
    expect(input('contestedPercentage').value).toBe(78)
    expect(input('contestedScore').value).toBe(78)
    // The WINNING value is untouched. Overwriting `score` to show the dispute would make every
    // reader wrong in the other direction.
    expect(input('score').value).toBe(56)
  })

  it('a losing revision that recorded no scored value adds no contested input', async () => {
    // A revision that carries no score lost nothing measurable, and a blank "Contested" column on
    // rows like it would train readers to ignore the column on the rows that matter.
    const db = conflictDb(
      [Object.assign(logRow('4-e9fd', 2000, 56), { _conflicts: ['7-f097'] })],
      { [`${LOG_ID}@7-f097`]: { _id: LOG_ID, _rev: '7-f097', type: 'student-log',
          form: { id: 'student-log' }, timestamp: 1000, items: [{ id: 'item1', inputs: [] }] } }
    )
    await resolveEvalLogConflicts(db, { write: true })
    const row = db.read(LOG_ID)
    expect(row.items[0].inputs.find(i => i.name === 'score').value).toBe(56)
    expect(row.items[0].inputs.find(i => i.name === 'contestedPercentage')).toBeUndefined()
    expect(row.contestedBy).toBeUndefined()
  })

  // Characterisation, not a rule: a losing branch with the same score still stamps the contest.
  // When the writer compares values, this goes red; replace it with `contestedBy` undefined.
  it('FINDING 83 (current behaviour): an identical-score conflict is still stamped as contested', async () => {
    const db = conflictDb(
      [Object.assign(logRow('7-f097', 1000, 89), { _conflicts: ['4-e9fd'] })],
      { [`${LOG_ID}@4-e9fd`]: logRow('4-e9fd', 2000, 89) },
    )
    const result = await resolveEvalLogConflicts(db, { write: true })
    expect(result).toMatchObject({ conflicted: 1, resolved: 1 })
    const row = db.read(LOG_ID)
    const input = name => row.items[0].inputs.find(i => i.name === name)
    // Nothing was in dispute — both branches say 89 — and the winner still says 89.
    expect(input('score').value).toBe(89)
    // …and it is nonetheless recorded as contested, against its own value.
    expect(row.contestedBy).toBeDefined()
    expect(row.contestedBy.length).toBe(1)
    expect(row.contestedBy[0].score).toBe(89)
    expect(input('contestedPercentage').value).toBe(89)
    expect(input('contestedPercentage').value).toBe(input('percentage').value)
  })

  it('a dry run reports the same and writes NOTHING', async () => {
    const db = makeDb()
    const result = await resolveEvalLogConflicts(db, { write: false })
    expect(result).toMatchObject({ conflicted: 1, resolved: 1, contested: 1 })
    expect(db.puts).toEqual([])
    expect(db.removed).toEqual([])
    expect(db.read(LOG_ID)._rev).toBe('7-f097')
  })

  it('ADMIT CASE: an unconflicted row is left completely alone', async () => {
    // A pass that rewrote every row would satisfy every assertion above and put the whole group
    // through a write on every sync.
    const db = conflictDb([logRow('3-ok', 1000, 78)])
    const result = await resolveEvalLogConflicts(db, { write: true })
    expect(result).toMatchObject({ conflicted: 0, resolved: 0 })
    expect(db.puts).toEqual([])
    expect(db.removed).toEqual([])
  })

  it('a conflicted RESPONSE is not touched — its merge keeps work only a loser holds', async () => {
    // Deliberate, and the reason this file is about the derived row alone: picking a winner and
    // deleting the rest would destroy inputs one teacher recorded and the other did not.
    const db = conflictDb([{
      _id: RESPONSE_ID, _rev: '6-7cfa', collection: 'TangyFormResponse',
      form: { id: 'form-silabi' }, tangerineModifiedOn: 2000, _conflicts: ['6-2959']
    }])
    const result = await resolveEvalLogConflicts(db, { write: true })
    expect(result).toMatchObject({ conflicted: 0, resolved: 0 })
    expect(db.removed).toEqual([])
  })

  it('a row whose source response is gone still resolves, by newest-wins', async () => {
    const db = conflictDb(
      [Object.assign(logRow('7-f097', 1000, 78), { _conflicts: ['4-e9fd'] })],
      { [`${LOG_ID}@4-e9fd`]: logRow('4-e9fd', 2000, 56) }
    )
    await resolveEvalLogConflicts(db, { write: true })
    expect(db.read(LOG_ID).items[0].inputs.find(i => i.name === 'score').value).toBe(56)
  })

  it('is idempotent: a second pass over the resolved row does nothing', async () => {
    const db = makeDb()
    await resolveEvalLogConflicts(db, { write: true })
    const putsAfterFirst = db.puts.length
    const second = await resolveEvalLogConflicts(db, { write: true })
    expect(second).toMatchObject({ conflicted: 0, resolved: 0 })
    expect(db.puts.length).toBe(putsAfterFirst)
  })
})
