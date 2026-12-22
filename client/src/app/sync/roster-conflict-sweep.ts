/**
 * Leaf revisions of a roster-owned document that the server does not hold.
 * Empty unless the document is roster-owned, is in conflict, and keeps at least one leaf the server holds.
 * @param doc the winning revision, read with `conflicts: true`
 * @param missing revisions the server reported missing
 * @returns revisions to remove locally
 */
export function rosterRevsToRemove (doc: any, missing: string[]): string[] {
  if (!doc || doc.rosterOwned !== true) { return [] }
  const conflicts: string[] = doc._conflicts || []
  if (!conflicts.length) { return [] }
  const leaves = [doc._rev, ...conflicts]
  const gone = leaves.filter(rev => missing.includes(rev))
  return gone.length < leaves.length ? gone : []
}

/**
 * Removes the tablet's own leaves from roster-owned documents in conflict, one page at a time.
 * Never throws: an unreachable server or a stale revision is left for the next sync.
 * @param localDb the user's PouchDB
 * @param remoteDb the group database as the user, answering `revsDiff`
 * @param pageSize documents read per page
 * @returns number of revisions removed
 */
export async function sweepRosterConflicts (localDb: any, remoteDb: any, pageSize = 200): Promise<number> {
  let removed = 0
  let startkey: string
  try {
    while (true) {
      const page = await localDb.allDocs({
        include_docs: true, conflicts: true, limit: pageSize, ...(startkey ? { startkey, skip: 1 } : {})
      })
      const rows = page.rows || []
      const stranded = rows.map(row => row.doc)
        .filter(doc => doc && doc.rosterOwned === true && doc._conflicts && doc._conflicts.length)
      if (stranded.length) {
        const request = {}
        stranded.forEach(doc => { request[doc._id] = [doc._rev, ...doc._conflicts] })
        const diff = await remoteDb.revsDiff(request)
        for (const doc of stranded) {
          const missing = (diff && diff[doc._id] && diff[doc._id].missing) || []
          for (const rev of rosterRevsToRemove(doc, missing)) {
            try {
              await localDb.remove(doc._id, rev)
              removed++
            } catch (e) { /* a stale revision is retried next sync */ }
          }
        }
      }
      if (rows.length < pageSize) { break }
      startkey = rows[rows.length - 1].id
    }
  } catch (e) {
    console.log('sweepRosterConflicts stopped (non-fatal): ' + e)
  }
  return removed
}
