/**
 * Removes a deactivated teacher from every `accessUserIds` list in every document family, as the last step
 * of `reconcileAll` (the eval log, placement log and usage-log cannot subtract her themselves).
 * A document left with no names is counted as `emptied`; only documents already naming her are read.
 */

const { findAll } = require('./paged-find')
const { readTeacherProfiles, deactivatedTeacherIds } = require('./reconcile')
const { isConflict } = require('../util/couch-docs.js')

/**
 * Remove every deactivated teacher from every `accessUserIds` list in one group.
 *
 * @param {object} db - a group database
 * @param {object} [options]
 * @param {boolean} [options.write=false] - false reports what would change and writes nothing
 * @param {object} options.userTrust - trust sets from `readUserTrustSets`; only archived or blocked ids are subtracted
 * @returns {Promise<object>} summary counts; throws after the pass, with `summary` attached, on any non-409 write failure
 */
async function revokeDeactivatedAccess (db, { write = false, userTrust } = {}) {
  // `revocable`, not `has`: only a permanent decision (archived or blocked) may strip her from history,
  // since an unconfirmed, locked or unregistered state is one she leaves.
  const deactivated = deactivatedTeacherIds(await readTeacherProfiles(db), userTrust).revocable
  const summary = {
    deactivatedTeachers: deactivated.size,
    scanned: 0,
    drifted: [],
    written: 0,
    emptied: 0,
    conflicts: 0,
    failed: 0
  }
  let firstFailure = null
  // Nobody is deactivated, so nothing can be stale. Asking anyway would scan the group to prove it.
  if (!deactivated.size) return summary

  const ids = Array.from(deactivated)
  // Collect first, then write: `findAll` pages by `skip`, so writing mid-walk shifts rows and skips one.
  const stale = await findAll(db, { accessUserIds: { $elemMatch: { $in: ids } } })
  summary.scanned = stale.length

  for (const doc of stale) {
    const stored = Array.isArray(doc.accessUserIds) ? doc.accessUserIds : []
    const computed = stored.filter(id => !deactivated.has(id))
    // The selector is the server's, not ours; a document that does not actually name one of them is
    // left alone rather than rewritten with an identical list.
    if (computed.length === stored.length) continue

    summary.drifted.push({
      _id: doc._id,
      stored,
      computed,
      removed: stored.filter(id => deactivated.has(id))
    })
    if (!computed.length) summary.emptied++

    if (write) {
      try {
        await db.put(Object.assign({}, doc, { accessUserIds: computed }))
        summary.written++
      } catch (error) {
        // A 409 is an expected conflict (counted, retried next sync); any other error is a failure
        // thrown after the pass. Neither may cost the rows after it.
        if (isConflict(error)) { summary.conflicts++ } else { summary.failed++; firstFailure = firstFailure || error }
      }
    }
  }

  if (summary.failed) {
    throw Object.assign(new Error(`revoke-deactivated: ${summary.failed} of ${summary.drifted.length} write(s) failed: ${firstFailure.message || firstFailure}`), { summary })
  }
  return summary
}

module.exports = { revokeDeactivatedAccess }
