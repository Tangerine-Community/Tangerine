/**
 * Client side of the initial-sync manifest: reads the allowed doc ids from the server view, fetches them, banks a checkpoint.
 * Every exit is "complete and checkpointed" or "used: false" with nothing written; a half-applied manifest would skip docs forever.
 * Transport-free: the caller injects server access and writes.
 */

/**
 * Ceiling on the page loop, so a server-side paging bug cannot leave a device syncing forever.
 */
export const MAX_MANIFEST_PAGES = 200

/**
 * How many ids one document fetch may name. The proxy allows `_all_docs` ONLY in its keyed form and
 * caps the list, so the read is bounded by a list the caller already holds. This is well under that
 * cap and keeps a single request small enough to survive a slow link.
 */
export const MAX_IDS_PER_FETCH = 200

export interface ManifestPage {
  manifest: boolean
  reason?: string
  ids?: string[]
  updateSeq?: string
  updateSeqPrefix?: number
  cursor?: string
  complete?: boolean
}

export interface ManifestPullDeps {
  fetchManifestPage: (cursor: string) => Promise<ManifestPage>
  fetchDocs: (ids: string[]) => Promise<any[]>
  fetchConflictRevs?: (pairs: { id: string, rev: string }[]) => Promise<any[]>
  writeDocs: (docs: any[], options?: any) => Promise<any>
}

export interface ManifestPullOutcome {
  used: boolean
  reason?: string
  ids: number
  written: number
  conflictRevisions: number
  pages: number
  checkpointSeq: string
}

/**
 * A clustered `update_seq` has many spellings for one state — 19 distinct strings over 20 idle reads
 * at q=8 — so sequences are compared on their NUMERIC PREFIX, which is the sum of the per-shard
 * sequences and is therefore order-invariant. The string itself is not comparable.
 */
function seqPrefix (seq: string): number {
  // - AN ABSENT SEQUENCE IS NOT SEQUENCE ZERO. `Number('')` is 0, and 0 is finite, so a missing
  // `update_seq` would otherwise read as the lowest sequence there is and be banked as the
  // checkpoint — rewinding the changes feed to the start of time, or banking `undefined` outright.
  if (seq === undefined || seq === null || String(seq).trim() === '') { return null }
  const n = Number(String(seq).split('-')[0])
  return Number.isFinite(n) ? n : null
}

/**
 * Only `not_found` is an ordinary short answer; any other error row or malformed body throws so the
 * manifest falls back (dropping it would bank the checkpoint past documents never received).
 */
export function docsFromAllDocsBody (body: any, ids: string[]): any[] {
  const rows = body && Array.isArray(body.rows) ? body.rows : null
  if (!rows || rows.length !== ids.length) { throw new Error('manifest doc fetch: incomplete answer') }
  return rows.reduce((docs, row) => {
    if (row && row.doc && row.doc._id) { return docs.concat([row.doc]) }
    if (row && row.error === 'not_found') { return docs }
    throw new Error(`manifest doc fetch: unreadable row ${JSON.stringify(row)}`)
  }, [])
}

export function docsFromBulkGetBody (body: any, pairs: { id: string, rev: string }[]): any[] {
  const results = body && Array.isArray(body.results) ? body.results : null
  if (!results || results.length !== pairs.length) { throw new Error('conflict revision fetch: incomplete answer') }
  return results
    .reduce((all, result) => all.concat((result && result.docs) || []), [])
    .reduce((docs, entry) => {
      if (entry && entry.ok && entry.ok._id) { return docs.concat([entry.ok]) }
      if (entry && entry.error && entry.error.error === 'not_found') { return docs }
      throw new Error(`conflict revision fetch: unreadable entry ${JSON.stringify(entry)}`)
    }, [])
}

// `bulkDocs` RESOLVES when a single document fails, with `{error}` in that document's slot.
function assertAllWritten (result: any) {
  const failed = Array.isArray(result) ? result.filter(r => r && r.error) : []
  if (failed.length) { throw new Error(`${failed.length} document(s) failed to save`) }
}

function fail (reason: string, pages: number): ManifestPullOutcome {
  return { used: false, reason, ids: 0, written: 0, conflictRevisions: 0, pages, checkpointSeq: null }
}

export async function pullInitialViaManifest (deps: ManifestPullDeps): Promise<ManifestPullOutcome> {
  const ids: string[] = []
  let cursor: string = null
  let pages = 0
  let lowest: string = null

  try {
    while (pages < MAX_MANIFEST_PAGES) {
      const page = await deps.fetchManifestPage(cursor)
      pages++

      // The server declines to serve a manifest for this scope, or could not read its index. Either
      // way the changes feed is the answer, and it is not an error.
      if (!page || page.manifest !== true) {
        return fail((page && page.reason) || 'no-manifest', pages)
      }

      // Checkpoint at the lowest sequence any page reported, not the last: a lagging replica serves an older
      // state, and anything a page missed is newer than that, so the changes feed picks it up.
      const prefix = seqPrefix(page.updateSeq)
      if (prefix === null) {
        // No usable sequence means no defensible checkpoint, and a manifest without a checkpoint is
        // just a download that the changes feed will have to repeat anyway.
        return fail('no-sequence', pages)
      }
      if (lowest === null || prefix < seqPrefix(lowest)) { lowest = page.updateSeq }

      for (const id of (page.ids || [])) { ids.push(id) }

      if (page.complete || !page.cursor) { break }
      if (page.cursor === cursor) { return fail('cursor-not-advancing', pages) }
      cursor = page.cursor
    }

    if (pages >= MAX_MANIFEST_PAGES) { return fail('too-many-pages', pages) }

    let written = 0
    let conflictRevisions = 0
    for (let i = 0; i < ids.length; i += MAX_IDS_PER_FETCH) {
      const batch = ids.slice(i, i + MAX_IDS_PER_FETCH)
      const docs = await deps.fetchDocs(batch)
      if (!docs || !docs.length) { continue }
      // `new_edits: false` keeps the server revision; new edits would mint local revisions and push conflicting branches.
      assertAllWritten(await deps.writeDocs(docs, { new_edits: false }))
      written += docs.length

      // The view only sees winners, but the device merges only revisions it holds: fetch and store the
      // losing leaves (their rev ids arrive via `conflicts: true`) as siblings.
      const pairs = []
      for (const doc of docs) {
        for (const rev of ((doc && doc._conflicts) || [])) { pairs.push({ id: doc._id, rev }) }
      }
      if (!pairs.length) { continue }

      // - THE ORPHANING RULE. The changes feed does not re-report a conflict that predates the
      // banked sequence, so banking a checkpoint without these revisions strands them permanently.
      // A caller wired without the transport must take the slow path, which brings every leaf.
      if (!deps.fetchConflictRevs) { return fail('no-conflict-fetcher', pages) }

      for (let j = 0; j < pairs.length; j += MAX_IDS_PER_FETCH) {
        const losing = await deps.fetchConflictRevs(pairs.slice(j, j + MAX_IDS_PER_FETCH))
        if (!losing || !losing.length) { continue }
        // Same `new_edits: false` for the same reason, and one more: written as a new edit a losing
        // revision becomes a CHILD of the winner, destroying the fork the merge needs and offering
        // the server a revision it never had.
        assertAllWritten(await deps.writeDocs(losing, { new_edits: false }))
        conflictRevisions += losing.length
      }
    }

    return { used: true, ids: ids.length, written, conflictRevisions, pages, checkpointSeq: lowest }
  } catch (e) {
    // Offline, a refused request, a full disk. The caller falls back to the changes feed; nothing
    // has been checkpointed, so nothing can be skipped.
    return fail('error', pages)
  }
}
