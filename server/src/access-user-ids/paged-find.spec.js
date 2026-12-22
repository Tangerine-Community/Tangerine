/**
 * The paged read. Pins the silent short-answer failures: a boundary dropping a document, an ignored
 * bookmark, and a table over the ceiling (reconcilers would write a short answer back as truth).
 */

const { findAll } = require('./paged-find')

/**
 * A fake `db.find` that honours `limit`, `skip` and `bookmark` the way CouchDB does, and records every
 * query it was asked. `bookmarks: false` makes it behave like the local/memory adapter, which returns
 * none -- the case the skip fallback exists for.
 */
const fakeDb = (docs, { bookmarks = true } = {}) => {
  const queries = []
  const cursors = new Map()
  return {
    queries,
    find: async query => {
      queries.push(query)
      const start = query.bookmark ? cursors.get(query.bookmark) : (query.skip || 0)
      const page = docs.slice(start, start + query.limit)
      const result = { docs: page }
      if (bookmarks) {
        const next = `bm-${start + page.length}`
        cursors.set(next, start + page.length)
        result.bookmark = next
      }
      return result
    }
  }
}

const many = n => Array.from({ length: n }, (unused, i) => ({ _id: `doc-${i}` }))

describe('findAll', () => {
  it('returns every document across page boundaries, in order, with no gap and no repeat', async () => {
    const docs = many(25)
    const db = fakeDb(docs)
    const got = await findAll(db, { rosterClass: true }, { pageSize: 10 })
    expect(got.map(d => d._id)).toEqual(docs.map(d => d._id))
  })

  it('stops on a short page rather than asking for one more', async () => {
    // The extra request is not merely wasteful: on a table that is an exact multiple of the page size the
    // loop MUST make it, so the condition has to be "short page", never "empty page".
    const db = fakeDb(many(25))
    await findAll(db, { rosterClass: true }, { pageSize: 10 })
    expect(db.queries.length).toBe(3)
  })

  it('asks one more time when the table is an exact multiple of the page size', async () => {
    const db = fakeDb(many(20))
    const got = await findAll(db, { rosterClass: true }, { pageSize: 10 })
    expect(got.length).toBe(20)
    expect(db.queries.length).toBe(3)   // 10, 10, then the empty page that proves the end
  })

  it('pages by BOOKMARK when the adapter offers one -- the production path', async () => {
    const db = fakeDb(many(25))
    await findAll(db, { rosterClass: true }, { pageSize: 10 })
    expect(db.queries[0].bookmark).toBeUndefined()
    expect(db.queries[1].bookmark).toBe('bm-10')
    expect(db.queries[2].bookmark).toBe('bm-20')
    expect(db.queries.some(q => 'skip' in q)).toBe(false)
  })

  it('falls back to SKIP on an adapter that returns no bookmark -- local and memory', async () => {
    const db = fakeDb(many(25), { bookmarks: false })
    const got = await findAll(db, { rosterClass: true }, { pageSize: 10 })
    expect(got.length).toBe(25)
    expect(db.queries.map(q => q.skip || 0)).toEqual([0, 10, 20])
  })

  it('REFUSES when the adapter echoes a bookmark that never advances', async () => {
    // The dangerous shape: an adapter that reports a bookmark but ignores it. Stopping would hand back
    // page one as if it were the table, and switching to `skip` mid-walk would re-read it. Both produce a
    // wrong answer quietly, so this is the one case worth failing on.
    const db = {
      find: async query => ({ docs: many(25).slice(0, query.limit), bookmark: 'always-the-same' })
    }
    await expect(findAll(db, { rosterClass: true }, { pageSize: 10 }))
      .rejects.toThrow(/no advancing bookmark/)
  })

  it('THROWS past maxDocs rather than returning a truncated table', async () => {
    // A short answer here is written back in full by the reconcilers, so it would revoke access for every
    // teacher past the cut-off. Refusing is the only safe failure.
    const db = fakeDb(many(50))
    await expect(findAll(db, { rosterClass: true }, { pageSize: 10, maxDocs: 25 }))
      .rejects.toThrow(/read past 25 documents/)
  })

  it('hands each page to onPage and accumulates nothing', async () => {
    const db = fakeDb(many(25))
    const seen = []
    const got = await findAll(db, { rosterClass: true }, { pageSize: 10, onPage: docs => seen.push(docs.length) })
    expect(seen).toEqual([10, 10, 5])
    expect(got).toEqual([])
  })

  it('passes the selector through untouched and projects fields when asked', async () => {
    const db = fakeDb(many(3))
    await findAll(db, { rosterStudentCore: true }, { pageSize: 10, fields: ['_id'] })
    expect(db.queries[0]).toMatchObject({ selector: { rosterStudentCore: true }, fields: ['_id'] })
  })

  it('tolerates a result with no docs array at all', async () => {
    const db = { find: async () => ({}) }
    await expect(findAll(db, { rosterClass: true })).resolves.toEqual([])
  })
})
