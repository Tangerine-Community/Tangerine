const { planArchivedCopies, copyGroup, summarise } = require('./copy-archive-to-archived.js')

describe('copy-archive-to-archived -- the tablet flag copied onto the platform flag', () => {
  it('adds archived to every record the tablet hides, and keeps everything else on it', () => {
    const planned = planArchivedCopies([
      { _id: 'kid-1', _rev: '3-a', archive: true, items: [{ inputs: [] }] },
      { _id: 'class-1', _rev: '1-b', archive: true }
    ])
    expect(planned.map(doc => doc._id)).toEqual(['kid-1', 'class-1'])
    expect(planned[0]).toEqual({ _id: 'kid-1', _rev: '3-a', archive: true, archived: true, items: [{ inputs: [] }] })
  })

  it('leaves alone what needs nothing: active records, ones already carrying both, design docs', () => {
    const planned = planArchivedCopies([
      { _id: 'active' },
      { _id: 'false-flag', archive: false },
      { _id: 'done', archive: true, archived: true },
      { _id: 'editor-only', archived: true },
      { _id: '_design/x', archive: true }
    ])
    expect(planned).toEqual([])
  })

  it('never touches a deleted record', () => {
    expect(planArchivedCopies([{ _id: 'gone', _deleted: true, archive: true }])).toEqual([])
  })

  it('reaches every record across page boundaries, and writes only on --write', async () => {
    const ids = Array.from({ length: 1203 }, (_, i) => `doc-${String(i).padStart(5, '0')}`)
    const store = new Map(ids.map((id, i) => [id, { _id: id, archive: i % 2 === 0 }]))
    const db = {
      async allDocs ({ startkey, limit }) {
        const sorted = [...store.keys()].sort().filter(id => startkey === undefined || id >= startkey)
        return { rows: sorted.slice(0, limit).map(id => ({ id, doc: store.get(id) })) }
      },
      async bulkDocs (docs) {
        for (const doc of docs) store.set(doc._id, doc)
        return docs.map(doc => ({ ok: true, id: doc._id }))
      }
    }
    expect(await copyGroup(db, false)).toEqual({ planned: 602, written: 0, failed: 0 })
    expect([...store.values()].some(doc => doc.archived)).toBe(false)
    expect(await copyGroup(db, true)).toEqual({ planned: 602, written: 602, failed: 0 })
    expect([...store.values()].filter(doc => doc.archived)).toHaveLength(602)
    // Idempotent.
    expect(await copyGroup(db, true)).toEqual({ planned: 0, written: 0, failed: 0 })
  })

  it('counts a record the database refused (a tablet synced it mid-sweep) as failed, not written', async () => {
    const db = {
      async allDocs () { return { rows: [{ id: 'a', doc: { _id: 'a', archive: true } }, { id: 'b', doc: { _id: 'b', archive: true } }] } },
      async bulkDocs (docs) { return docs.map(doc => doc._id === 'b' ? { id: 'b', error: 'conflict' } : { ok: true, id: doc._id }) }
    }
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    try {
      expect(await copyGroup(db, true)).toEqual({ planned: 2, written: 1, failed: 1 })
    } finally { log.mockRestore() }
  })

  describe('the closing line and exit code (review 2026-11-06: it said Done and exited 0 whatever failed)', () => {
    it('fails the run and says what to do when a record or a group failed', () => {
      const records = summarise({ write: true, total: 4, failedRecords: 1, failedGroups: 0 })
      expect(records.exitCode).toBe(1)
      expect(records.text).toMatch(/1 record\(s\) failed/)
      expect(records.text).toMatch(/re-run/i)
      expect(summarise({ write: true, total: 4, failedRecords: 0, failedGroups: 2 }).exitCode).toBe(1)
      expect(summarise({ write: false, total: 4, failedRecords: 0, failedGroups: 1 }).exitCode).toBe(1)
    })

    it('succeeds when nothing failed', () => {
      expect(summarise({ write: true, total: 4, failedRecords: 0, failedGroups: 0 }).exitCode).toBe(0)
      expect(summarise({ write: false, total: 4, failedRecords: 0, failedGroups: 0 }).exitCode).toBe(0)
    })
  })
})
