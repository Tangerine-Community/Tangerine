// Client side of the manifest first pull: fetch the listed doc ids, bank a checkpoint, hand the rest to the changes feed.
// Every refusal, error or unsupported shape must fall back to the changes feed with nothing written
// and no checkpoint banked (a half-banked cursor would skip documents permanently).
import {
  pullInitialViaManifest,
  MAX_MANIFEST_PAGES,
  MAX_IDS_PER_FETCH,
  docsFromAllDocsBody,
  docsFromBulkGetBody
} from './manifest-initial-pull'

function page (overrides: any = {}) {
  return { manifest: true, ids: [], updateSeq: '100-a', cursor: null, complete: true, ...overrides }
}

function deps (pages: any[], overrides: any = {}) {
  const fetched: string[][] = []
  const written: any[][] = []
  let call = 0
  return {
    fetched,
    written,
    calls: () => call,
    deps: {
      fetchManifestPage: (cursor) => {
        const next = pages[Math.min(call, pages.length - 1)]
        call++
        if (next instanceof Error) { return Promise.reject(next) }
        return Promise.resolve(next)
      },
      fetchDocs: (ids) => {
        fetched.push(ids)
        return Promise.resolve(ids.map(id => ({ _id: id, _rev: '1-abc' })))
      },
      writeDocs: (docs) => {
        written.push(docs)
        return Promise.resolve(docs.map(d => ({ ok: true, id: d._id })))
      },
      ...overrides
    }
  }
}

describe('pullInitialViaManifest — the admit case', () => {
  it('pages the manifest, fetches every id, writes them, and banks a checkpoint', async () => {
    const h = deps([
      page({ ids: ['a', 'b'], cursor: 'CUR1', complete: false, updateSeq: '200-x' }),
      page({ ids: ['c'], cursor: null, complete: true, updateSeq: '200-y' })
    ])
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(true)
    expect(out.ids).toBe(3)
    expect(out.written).toBe(3)
    expect(out.pages).toBe(2)
    expect(h.fetched.reduce((all, batch) => all.concat(batch), [])).toEqual(['a', 'b', 'c'])
    expect(out.checkpointSeq).toBe('200-x')
  })

  it('passes the cursor from one page to the next', async () => {
    const seen = []
    const h = deps([], {
      fetchManifestPage: function (cursor) {
        seen.push(cursor)
        const p = seen.length === 1
          ? page({ ids: ['a'], cursor: 'CUR1', complete: false })
          : page({ ids: ['b'], cursor: null, complete: true })
        return Promise.resolve(p)
      }
    })
    await pullInitialViaManifest(h.deps)
    expect(seen).toEqual([null, 'CUR1'])
  })

  it('writes documents with new_edits false, so the server revisions are preserved', async () => {
    // Without this the device would re-generate a revision for every document it just pulled, and
    // the very next push would offer the server a conflicting branch of a document it already has.
    let options = null
    const h = deps([page({ ids: ['a'] })], {
      writeDocs: (docs, opts) => { options = opts; return Promise.resolve([]) }
    })
    await pullInitialViaManifest(h.deps)
    expect(options).toEqual({ new_edits: false })
  })
})

describe('the checkpoint is the LOWEST sequence any page reported', () => {
  // A lagging replica serves an OLDER state with a correspondingly LOWER sequence, so anything any
  // page could have missed is newer than the oldest state any page was served from. Checkpointing
  // there hands the remainder to the changes feed and closes the n>1 residual by construction.
  it('takes the lowest even when a later page reports a higher one', async () => {
    const h = deps([
      page({ ids: ['a'], cursor: 'C', complete: false, updateSeq: '500-high' }),
      page({ ids: ['b'], cursor: null, complete: true, updateSeq: '300-low' })
    ])
    const out = await pullInitialViaManifest(h.deps)
    expect(out.checkpointSeq).toBe('300-low')
  })

  it('compares the NUMERIC PREFIX, not the string — a clustered seq has many spellings', async () => {
    // 19 distinct strings over 20 idle reads at q=8. The prefix is the SUM of the per-shard
    // sequences and is therefore order-invariant; the string is not.
    const h = deps([
      page({ ids: ['a'], cursor: 'C', complete: false, updateSeq: '90-zzzz' }),
      page({ ids: ['b'], cursor: null, complete: true, updateSeq: '100-aaaa' })
    ])
    const out = await pullInitialViaManifest(h.deps)
    expect(out.checkpointSeq).toBe('90-zzzz')
  })
})

describe('the fallback — nothing written, no checkpoint banked', () => {
  it('falls back when the server says the scope is not supported', async () => {
    const h = deps([{ manifest: false, reason: 'scope-not-supported' }])
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(false)
    expect(out.reason).toBe('scope-not-supported')
    expect(out.checkpointSeq).toBeNull()
    expect(h.written.length).toBe(0)
  })

  it('falls back when the manifest request throws, and does not rethrow', async () => {
    const h = deps([new Error('offline')])
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(false)
    expect(out.checkpointSeq).toBeNull()
    expect(h.written.length).toBe(0)
  })

  it('falls back when a document write fails partway, rather than banking a partial checkpoint', async () => {
    // - A checkpoint banked over an incomplete write skips those documents PERMANENTLY: the changes
    // feed resumes after them and nothing ever asks for them again.
    const h = deps([page({ ids: ['a', 'b'] })], {
      writeDocs: () => Promise.reject(new Error('quota exceeded'))
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(false)
    expect(out.checkpointSeq).toBeNull()
  })

  it('falls back when a page reports no sequence at all', async () => {
    const h = deps([page({ ids: ['a'], updateSeq: undefined })])
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(false)
    expect(out.checkpointSeq).toBeNull()
  })

  it('stops and falls back rather than looping when the cursor does not advance', async () => {
    // - THIS IS THE 5000-PAGE RUNAWAY. When the server could not page, every request returned the
    // same rows and the same cursor; the probe ran 5000 pages for 5 ids and then took a 502. A
    // client loop with no ceiling turns a server bug into a device that never finishes syncing.
    const h = deps([page({ ids: ['a'], cursor: 'SAME', complete: false })])
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(false)
    expect(out.reason).toBe('cursor-not-advancing')
    expect(h.calls()).toBeLessThan(MAX_MANIFEST_PAGES)
  })

  it('stops at the page ceiling even when the cursor keeps changing', async () => {
    let n = 0
    const h = deps([], {
      fetchManifestPage: () => Promise.resolve(page({ ids: [`d${n}`], cursor: `C${n++}`, complete: false }))
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(false)
    expect(out.reason).toBe('too-many-pages')
    expect(n).toBe(MAX_MANIFEST_PAGES)
  })
})

describe('bounded reads', () => {
  it('fetches documents in batches, never one unbounded request', async () => {
    const ids = []
    for (let i = 0; i < MAX_IDS_PER_FETCH + 5; i++) { ids.push(`doc-${i}`) }
    const h = deps([page({ ids })])
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(true)
    expect(h.fetched.length).toBe(2)
    expect(h.fetched[0].length).toBe(MAX_IDS_PER_FETCH)
    expect(h.fetched[1].length).toBe(5)
  })

  it('reports an empty manifest as used, with a checkpoint and nothing fetched', async () => {
    // A user with no records is not a failure, and must not be pushed onto the slow path.
    const h = deps([page({ ids: [] })])
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(true)
    expect(out.ids).toBe(0)
    expect(out.checkpointSeq).toBe('100-a')
    expect(h.fetched.length).toBe(0)
  })
})

// Conflict revisions on the first sync: the manifest lists winners only, so the device must fetch
// losing revisions itself or it cannot merge a conflicted response.
// Axis-blind on purpose: _conflicts belongs to the document, not to why it was listed.

// A fetchDocs stub that emits _conflicts. `spec` is {rev, conflicts}; an id not in the map comes
// back as an ordinary unconflicted document.
function conflictedDocs (map: any) {
  return (ids) => Promise.resolve(ids.map(id => {
    const spec = map[id] || {}
    const doc: any = { _id: id, _rev: spec.rev || '1-abc' }
    if (spec.conflicts) { doc._conflicts = spec.conflicts }
    return doc
  }))
}

// Records every conflict fetch and answers with a body per pair.
function conflictFetcher (opts: any = {}) {
  const calls: any[][] = []
  return {
    calls,
    fetch: (pairs) => {
      calls.push(pairs)
      if (opts.reject) { return Promise.reject(new Error('refused')) }
      if (opts.short) { return Promise.resolve(pairs.slice(0, opts.short).map(p => ({ _id: p.id, _rev: p.rev }))) }
      return Promise.resolve(pairs.map(p => ({ _id: p.id, _rev: p.rev })))
    }
  }
}

describe('the first sync brings the LOSING revisions down too', () => {
  it('fetches the losing revision and writes it, so the device holds BOTH leaves', async () => {
    const cf = conflictFetcher()
    const h = deps([page({ ids: ['resp-1'] })], {
      fetchDocs: conflictedDocs({ 'resp-1': { rev: '2-aaa', conflicts: ['2-bbb'] } }),
      fetchConflictRevs: cf.fetch
    })
    const out = await pullInitialViaManifest(h.deps)

    expect(out.used).toBe(true)
    expect(out.conflictRevisions).toBe(1)
    expect(cf.calls).toEqual([[{ id: 'resp-1', rev: '2-bbb' }]])
    // Both leaves reached the database: the winner from the ordinary write, the loser from this one.
    const revs = h.written.reduce((all, batch) => all.concat(batch), []).map(d => d._rev)
    expect(revs).toContain('2-aaa')
    expect(revs).toContain('2-bbb')
  })

  it('writes the losing revisions with new_edits false', async () => {
    // - THIS IS THE WHOLE MECHANISM. Written as a NEW EDIT, a losing revision becomes a CHILD of
    // the winner -- it destroys the fork the merge needs and manufactures a push of a revision the
    // server never had. It has to land as the sibling leaf it is on the server.
    const seen: any[] = []
    const cf = conflictFetcher()
    const h = deps([page({ ids: ['resp-1'] })], {
      fetchDocs: conflictedDocs({ 'resp-1': { rev: '2-aaa', conflicts: ['2-bbb'] } }),
      fetchConflictRevs: cf.fetch,
      writeDocs: (docs, opts) => { seen.push(opts); return Promise.resolve([]) }
    })
    await pullInitialViaManifest(h.deps)
    expect(seen.length).toBe(2)
    seen.forEach(opts => expect(opts).toEqual({ new_edits: false }))
  })

  it('first wins -- the older-hashed revision is the winner and the loser still lands', async () => {
    const cf = conflictFetcher()
    const h = deps([page({ ids: ['resp-1'] })], {
      fetchDocs: conflictedDocs({ 'resp-1': { rev: '2-aaa', conflicts: ['2-bbb'] } }),
      fetchConflictRevs: cf.fetch
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.conflictRevisions).toBe(1)
    expect(cf.calls[0]).toEqual([{ id: 'resp-1', rev: '2-bbb' }])
  })

  it('second wins -- the same, with the revisions the other way round', async () => {
    // - COUCHDB PICKS THE WINNER BY REV-TREE DEPTH THEN REV HASH, NOT BY RECENCY. Both orderings
    // are ordinary, neither is a failure, and neither may lose data. A handler that only ever saw
    // one ordering in its tests would be untested against half of production.
    const cf = conflictFetcher()
    const h = deps([page({ ids: ['resp-1'] })], {
      fetchDocs: conflictedDocs({ 'resp-1': { rev: '2-bbb', conflicts: ['2-aaa'] } }),
      fetchConflictRevs: cf.fetch
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.conflictRevisions).toBe(1)
    expect(cf.calls[0]).toEqual([{ id: 'resp-1', rev: '2-aaa' }])
  })

  it('handles several losing leaves on one document, and several documents at once', async () => {
    // Three teachers on one class response is the case that produced the rig count.
    const cf = conflictFetcher()
    const h = deps([page({ ids: ['resp-1', 'resp-2', 'plain'] })], {
      fetchDocs: conflictedDocs({
        'resp-1': { rev: '3-aaa', conflicts: ['3-bbb', '2-ccc'] },
        'resp-2': { rev: '2-ddd', conflicts: ['2-eee'] }
      }),
      fetchConflictRevs: cf.fetch
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.conflictRevisions).toBe(3)
    expect(cf.calls[0]).toEqual([
      { id: 'resp-1', rev: '3-bbb' },
      { id: 'resp-1', rev: '2-ccc' },
      { id: 'resp-2', rev: '2-eee' }
    ])
  })

  it('never asks for conflicts when there are none -- most first syncs must not get slower', async () => {
    const cf = conflictFetcher()
    const h = deps([page({ ids: ['a', 'b'] })], { fetchConflictRevs: cf.fetch })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(true)
    expect(out.conflictRevisions).toBe(0)
    expect(cf.calls.length).toBe(0)
  })

  it('treats an empty _conflicts array as no conflicts', async () => {
    const cf = conflictFetcher()
    const h = deps([page({ ids: ['a'] })], {
      fetchDocs: conflictedDocs({ a: { rev: '1-abc', conflicts: [] } }),
      fetchConflictRevs: cf.fetch
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(true)
    expect(out.conflictRevisions).toBe(0)
    expect(cf.calls.length).toBe(0)
  })

  it('accepts a short answer -- the server may refuse a revision that is out of scope', async () => {
    const cf = conflictFetcher({ short: 1 })
    const h = deps([page({ ids: ['resp-1'] })], {
      fetchDocs: conflictedDocs({ 'resp-1': { rev: '3-aaa', conflicts: ['3-bbb', '2-ccc'] } }),
      fetchConflictRevs: cf.fetch
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(true)
    expect(out.conflictRevisions).toBe(1)
  })

  it('batches the conflict fetch, never one unbounded request', async () => {
    const conflicts = []
    for (let i = 0; i < MAX_IDS_PER_FETCH + 5; i++) { conflicts.push(`2-c${i}`) }
    const cf = conflictFetcher()
    const h = deps([page({ ids: ['resp-1'] })], {
      fetchDocs: conflictedDocs({ 'resp-1': { rev: '2-win', conflicts } }),
      fetchConflictRevs: cf.fetch
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(cf.calls.length).toBe(2)
    expect(cf.calls[0].length).toBe(MAX_IDS_PER_FETCH)
    expect(cf.calls[1].length).toBe(5)
    expect(out.conflictRevisions).toBe(MAX_IDS_PER_FETCH + 5)
  })
})

describe('a conflict that cannot be fetched fails the WHOLE manifest', () => {
  // The changes feed does not re-report a conflict older than the banked sequence, so a checkpoint
  // banked after a failed conflict fetch would strand those revisions. Exit is complete or used:false.
  it('falls back when the conflict fetch rejects, banking nothing', async () => {
    const cf = conflictFetcher({ reject: true })
    const h = deps([page({ ids: ['resp-1'] })], {
      fetchDocs: conflictedDocs({ 'resp-1': { rev: '2-aaa', conflicts: ['2-bbb'] } }),
      fetchConflictRevs: cf.fetch
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(false)
    expect(out.checkpointSeq).toBeNull()
  })

  it('falls back when conflicts exist and the caller supplied no fetcher at all', async () => {
    // An older caller wired without the transport must not quietly seed a device with half a
    // history. It must land on the changes feed, which brings every leaf.
    const h = deps([page({ ids: ['resp-1'] })], {
      fetchDocs: conflictedDocs({ 'resp-1': { rev: '2-aaa', conflicts: ['2-bbb'] } })
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(false)
    expect(out.reason).toBe('no-conflict-fetcher')
    expect(out.checkpointSeq).toBeNull()
  })
})

describe('a conflict created AFTER the manifest ran', () => {
  it('leaves the checkpoint at the LOWEST sequence, so the changes feed still delivers it', async () => {
    // A write landing mid-read must still arrive via the feed: the checkpoint is the lowest page
    // sequence, never the newest.
    const cf = conflictFetcher()
    const h = deps([
      page({ ids: ['resp-1'], cursor: 'C', complete: false, updateSeq: '300-early' }),
      page({ ids: ['resp-2'], cursor: null, complete: true, updateSeq: '500-late' })
    ], {
      fetchDocs: conflictedDocs({ 'resp-1': { rev: '2-aaa', conflicts: ['2-bbb'] } }),
      fetchConflictRevs: cf.fetch
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(true)
    expect(out.checkpointSeq).toBe('300-early')
    expect(out.conflictRevisions).toBe(1)
  })
})

// SILENT FAILURES (2026-11-17). `bulkDocs` does not reject when a single document fails: it RESOLVES
// with `{error}` in that document's slot. Counting `docs.length` as written and banking the checkpoint
// over such a batch skips the failed documents permanently -- the changes feed resumes after them.
describe('a per-document write failure is a failure, not a write', () => {
  it('falls back when bulkDocs resolves with an error row for one document', async () => {
    const h = deps([page({ ids: ['a', 'b'] })], {
      writeDocs: (docs) => Promise.resolve([{ ok: true, id: 'a', rev: '1-abc' }, { id: 'b', error: 'unknown_error', reason: 'QuotaExceededError' }])
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(false)
    expect(out.checkpointSeq).toBeNull()
  })

  it('falls back when a LOSING revision write resolves with an error row', async () => {
    const h = deps([page({ ids: ['a'] })], {
      fetchDocs: (ids) => Promise.resolve([{ _id: 'a', _rev: '2-aaa', _conflicts: ['2-bbb'] }]),
      fetchConflictRevs: () => Promise.resolve([{ _id: 'a', _rev: '2-bbb' }]),
      writeDocs: (docs) => Promise.resolve(docs.map(d => d._rev === '2-bbb' ? { id: d._id, error: 'unknown_error' } : { ok: true, id: d._id }))
    })
    const out = await pullInitialViaManifest(h.deps)
    expect(out.used).toBe(false)
    expect(out.checkpointSeq).toBeNull()
  })

  it('ADMIT: an all-ok bulkDocs answer (or the empty array new_edits:false may return) is a write', async () => {
    const ok = deps([page({ ids: ['a', 'b'] })])
    expect((await pullInitialViaManifest(ok.deps)).used).toBe(true)
    const empty = deps([page({ ids: ['a', 'b'] })], { writeDocs: () => Promise.resolve([]) })
    const out = await pullInitialViaManifest(empty.deps)
    expect(out.used).toBe(true)
    expect(out.written).toBe(2)
  })
})

// Only `not_found` rows are an ordinary short answer; any other error row or malformed body is a
// failed read and must throw, or the checkpoint skips documents never received.
describe('docsFromAllDocsBody', () => {
  it('ADMIT: keeps every doc and skips not_found rows', () => {
    const docs = docsFromAllDocsBody({ rows: [{ key: 'a', id: 'a', doc: { _id: 'a', _rev: '1-x' } }, { key: 'b', error: 'not_found' }] }, ['a', 'b'])
    expect(docs.map(d => d._id)).toEqual(['a'])
  })
  it('throws on an error row other than not_found', () => {
    expect(() => docsFromAllDocsBody({ rows: [{ key: 'a', error: 'internal_server_error' }] }, ['a'])).toThrow()
  })
  it('throws on a row that carries neither a doc nor an error', () => {
    expect(() => docsFromAllDocsBody({ rows: [{ key: 'a', id: 'a', value: { rev: '1-x' } }] }, ['a'])).toThrow()
  })
  it('throws when the body has no rows, or fewer rows than ids asked for', () => {
    expect(() => docsFromAllDocsBody({}, ['a'])).toThrow()
    expect(() => docsFromAllDocsBody({ rows: [] }, ['a'])).toThrow()
  })
})

describe('docsFromBulkGetBody', () => {
  const pairs = [{ id: 'a', rev: '2-b' }, { id: 'c', rev: '2-d' }]
  it('ADMIT: keeps every ok revision and skips not_found', () => {
    const docs = docsFromBulkGetBody({ results: [
      { id: 'a', docs: [{ ok: { _id: 'a', _rev: '2-b' } }] },
      { id: 'c', docs: [{ error: { id: 'c', rev: '2-d', error: 'not_found', reason: 'missing' } }] }
    ] }, pairs)
    expect(docs.map(d => d._rev)).toEqual(['2-b'])
  })
  it('throws on an error entry other than not_found', () => {
    expect(() => docsFromBulkGetBody({ results: [
      { id: 'a', docs: [{ error: { id: 'a', rev: '2-b', error: 'internal_server_error' } }] },
      { id: 'c', docs: [{ ok: { _id: 'c', _rev: '2-d' } }] }
    ] }, pairs)).toThrow()
  })
  it('throws when the body has no results, or fewer results than pairs asked for', () => {
    expect(() => docsFromBulkGetBody({}, pairs)).toThrow()
    expect(() => docsFromBulkGetBody({ results: [{ id: 'a', docs: [{ ok: { _id: 'a', _rev: '2-b' } }] }] }, pairs)).toThrow()
  })
})
