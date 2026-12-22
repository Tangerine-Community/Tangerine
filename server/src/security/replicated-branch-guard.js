/**
 * Audit run-3 #11: a `new_edits: false` push that does not extend a live leaf of the stored record.
 *
 * Replication writes with `new_edits: false` so the device's revisions are kept as they are. CouchDB
 * then calls `validate_doc_update` with the body of the nearest stored ancestor as `oldDoc`, and with
 * `oldDoc = null` when it has no such body: when the path shares no revision with the stored tree, or
 * when it is rooted at an interior revision whose body compaction has removed. `_design/roster-guard`
 * then sees a brand-new document, so neither the roster rule nor the createdBy rule fires, and a deeper
 * branch becomes the winner every reader gets. Both measured on the rig on 2026-11-12.
 *
 * The validator cannot see the tree, so the check runs here, before the push reaches CouchDB. Every
 * pushed document whose id is stored is run through the
 * SAME validator (`validateDocUpdateSource`) with the stored winner as `oldDoc`. A refused document is
 * dropped from the push and reported in CouchDB's own `_bulk_docs` error shape, so the replicator counts
 * it as a write failure.
 *
 * ponytail: a deleted record (tombstone winner) is not judged here. Add it if roster records are ever
 * deleted rather than closed.
 */
const { validateDocUpdateSource } = require('./validate-doc-update.js')
const { syncUserRoles } = require('./provenance.js')

const validate = validateDocUpdateSource()

/** Every revision a pushed document claims, newest first: `_revisions` if sent, else `_rev` alone. */
function revPath (doc) {
  const r = doc && doc._revisions
  if (r && Array.isArray(r.ids) && Number.isInteger(r.start)) {
    return r.ids.map((hash, i) => `${r.start - i}-${hash}`)
  }
  return doc && doc._rev ? [doc._rev] : []
}

/**
 * Split a `new_edits: false` push into the documents to forward and the refusals to report.
 * `readStored(ids)` answers keyed `_all_docs` rows with `include_docs` and `conflicts`, upstream as the
 * user.
 */
async function guardReplicatedBranches ({ docs, groupId, userProfileId, readStored }) {
  const candidates = docs.filter(d => d && typeof d._id === 'string')
  if (!candidates.length) { return { keep: docs, refused: [] } }

  const rows = (await readStored([...new Set(candidates.map(d => d._id))])).rows || []
  const stored = new Map(rows.filter(row => row.doc && !(row.value && row.value.deleted)).map(row => [row.id, row.doc]))
  const userCtx = { roles: syncUserRoles(groupId, userProfileId), db: groupId, name: null }

  const refused = []
  const dropped = new Set()
  for (const d of candidates) {
    const winner = stored.get(d._id)
    if (!winner) { continue }
    // No skip for a path that merely names a live leaf: the lower ids are the caller's claim, and a
    // forged path that contains the winner's rev still lands as a new branch (audit run-4). A true
    // extension validates against the winner exactly as CouchDB would validate it against that leaf.
    try {
      validate(d, winner, userCtx)
    } catch (e) {
      if (!e || !e.forbidden) { throw e }
      dropped.add(d)
      refused.push({ id: d._id, rev: d._rev, error: 'forbidden', reason: e.forbidden })
    }
  }
  return { keep: docs.filter(d => !dropped.has(d)), refused }
}

module.exports = { guardReplicatedBranches, revPath }
