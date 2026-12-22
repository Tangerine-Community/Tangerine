/**
 * Paging and selection for the boot-time conflict sweep: a pure, dependency-free function over rows.
 * The caller asks for `pageSize + 1`; the extra row is the next cursor (`startkey` is inclusive),
 * so a full last page cannot loop forever.
 */

/**
 * @param {Array<{id?: string, key?: any, doc?: object}>} rows the result of `allDocs({limit: pageSize + 1, conflicts: true})`
 * @param {number} pageSize
 * @returns {{merge: object[], nextStartkey: any, lastPage: boolean}}
 *   `merge` — documents that really do carry conflicting revisions, in row order.
 *   `nextStartkey` — where to continue, or `null` on the last page.
 *   `lastPage` — true when fewer rows came back than were asked for.
 */
function planConflictPage (rows, pageSize) {
  const all = Array.isArray(rows) ? rows : []
  const lastPage = all.length <= pageSize
  const page = lastPage ? all : all.slice(0, pageSize)

  const merge = []
  for (const row of page) {
    const doc = row && row.doc
    // `_conflicts` ABSENT AND `_conflicts` EMPTY BOTH MEAN "NOT CONFLICTED". The first is a read
    // that did not ask for conflicts, the second a document whose conflicts have already been
    // resolved. Merging either is a wasted read that reports itself as work done.
    if (!doc || !Array.isArray(doc._conflicts) || doc._conflicts.length === 0) continue
    merge.push(doc)
  }

  // The `key` of the extra row, falling back to `id` — `allDocs` rows carry both, and a caller that
  // passes only ids should still be able to page.
  let nextStartkey = null
  if (!lastPage) {
    const boundary = all[pageSize]
    const key = boundary && (boundary.key !== undefined ? boundary.key : boundary.id)
    nextStartkey = key === undefined ? null : key
  }

  return { merge, nextStartkey, lastPage }
}

module.exports = { planConflictPage }
