/**
 * Tests for `shared/roster/conflict-sweep.js` (here because jest's `rootDir` is `server/src`).
 * Pins the two silent failures: skipping a conflicted document, and never terminating.
 */

const { planConflictPage } = require('../../../../../shared/roster/conflict-sweep')

const row = (id, conflicts) => ({
  id,
  key: id,
  doc: conflicts === undefined ? { _id: id } : { _id: id, _conflicts: conflicts }
})

describe('planConflictPage', () => {
  it('selects only documents that actually carry conflicting revisions', () => {
    const rows = [
      row('a', ['2-x']),
      row('b'),                 // read without conflicts, or simply not conflicted
      row('c', []),             // conflicts already resolved
      row('d', ['2-y', '2-z'])
    ]
    const plan = planConflictPage(rows, 10)
    expect(plan.merge.map(d => d._id)).toEqual(['a', 'd'])
  })

  it('treats an absent doc as nothing to merge rather than throwing', () => {
    const plan = planConflictPage([{ id: 'a', key: 'a' }, { id: 'b', key: 'b', doc: null }], 10)
    expect(plan.merge).toEqual([])
    expect(plan.lastPage).toBe(true)
  })

  it('is the last page when fewer rows came back than were asked for', () => {
    const plan = planConflictPage([row('a', ['2-x'])], 10)
    expect(plan.lastPage).toBe(true)
    expect(plan.nextStartkey).toBeNull()
  })

  it('is the last page when EXACTLY pageSize rows came back', () => {
    // The caller asks for pageSize + 1, so pageSize rows means the database is exhausted. Getting
    // this wrong asks for one more page forever against a database whose size is a multiple of the
    // page size.
    const plan = planConflictPage([row('a', ['2-x']), row('b', ['2-y'])], 2)
    expect(plan.lastPage).toBe(true)
    expect(plan.nextStartkey).toBeNull()
  })

  it('does not return the extra row as data — it is only the cursor', () => {
    const rows = [row('a', ['2-x']), row('b', ['2-y']), row('c', ['2-z'])]
    const plan = planConflictPage(rows, 2)
    expect(plan.merge.map(d => d._id)).toEqual(['a', 'b'])
    expect(plan.lastPage).toBe(false)
  })

  it('continues from the EXTRA row, so an inclusive startkey cannot loop', () => {
    // CouchDB's `startkey` is inclusive. Continuing from the last row of the page would re-read it
    // on every page and the sweep would never end.
    const rows = [row('a', ['2-x']), row('b', ['2-y']), row('c', ['2-z'])]
    expect(planConflictPage(rows, 2).nextStartkey).toBe('c')
  })

  it('makes forward progress even when a whole page is unconflicted', () => {
    // The common case on a healthy device: nothing to merge, but the cursor must still advance or
    // the sweep re-reads page one until it hits the cap.
    const rows = [row('a'), row('b'), row('c')]
    const plan = planConflictPage(rows, 2)
    expect(plan.merge).toEqual([])
    expect(plan.nextStartkey).toBe('c')
    expect(plan.lastPage).toBe(false)
  })

  it('falls back to `id` when a row carries no `key`', () => {
    const rows = [{ id: 'a', doc: { _id: 'a' } }, { id: 'b', doc: { _id: 'b' } }]
    expect(planConflictPage(rows, 1).nextStartkey).toBe('b')
  })

  it('terminates on no rows at all', () => {
    const plan = planConflictPage([], 200)
    expect(plan).toEqual({ merge: [], nextStartkey: null, lastPage: true })
  })

  it('survives a non-array, so a failed read cannot crash the sweep', () => {
    expect(planConflictPage(undefined, 200).lastPage).toBe(true)
    expect(planConflictPage(null, 200).merge).toEqual([])
  })

  it('walks a whole database in pages, visiting every conflicted document exactly once', () => {
    // The property that matters end to end: full coverage, no repeats, and it stops.
    const db = []
    for (let i = 0; i < 25; i++) {
      db.push(row('doc' + String(i).padStart(2, '0'), i % 4 === 0 ? ['2-x'] : undefined))
    }
    const PAGE = 4
    const seen = []
    let startkey = null
    let guard = 0
    for (;;) {
      if (++guard > 100) throw new Error('sweep did not terminate')
      const from = startkey === null ? 0 : db.findIndex(r => r.key === startkey)
      const plan = planConflictPage(db.slice(from, from + PAGE + 1), PAGE)
      plan.merge.forEach(d => seen.push(d._id))
      if (plan.lastPage) break
      startkey = plan.nextStartkey
    }
    const expected = db.filter(r => r.doc._conflicts).map(r => r.doc._id)
    expect(seen).toEqual(expected)
    expect(new Set(seen).size).toBe(seen.length)      // nothing visited twice
    expect(seen.length).toBe(7)                       // 0,4,8,12,16,20,24
  })
})
