/**
 * Each removal of a teacher from a record's list moves her per-teacher `accessRevision` counter on
 * `user-trust:<id>` in `{group}-devices`; the tablet rebuilds when it moves. Archive is not a removal.
 * Reconcilers bump before writing the lists, and a failed bump throws 503 `access_revision_failed`.
 */
const { mutateDoc, isNotFound, unavailable } = require('../util/couch-docs')

/** Every teacher a pass took off a list. `extra` = stored but no longer computed. */
function removedTeachers (drifted) {
  const ids = new Set()
  for (const entry of (drifted || [])) {
    for (const id of (entry && entry.extra) || []) ids.add(id)
  }
  return [...ids]
}

async function bumpAccessRevision (groupId, teacherIds) {
  if (!groupId || !teacherIds || !teacherIds.length) return
  // Required here, not at the top: device-credential-issue pulls in the reconcile trigger.
  const { devicesDb, trustDocId } = require('../routes/device-credential-issue')
  const db = devicesDb(groupId)
  for (const id of teacherIds) {
    try {
      // No seed: a teacher with no trust document has never synced, so she has no tablet to rebuild.
      await mutateDoc(db, trustDocId(id), doc => {
        doc.accessRevision = (Number(doc.accessRevision) || 0) + 1
        doc.accessRevisionAt = Date.now()
      })
    } catch (e) {
      if (!isNotFound(e)) throw unavailable('access_revision_failed', `${id} (${groupId}): ${e.message || e}`)
    }
  }
}

/** The reconcilers' one call: `db` is the group database, `drifted` the entries this call WROTE. */
async function noteAccessRemoved (db, drifted) {
  await bumpAccessRevision(db && db.name, removedTeachers(drifted))
}

module.exports = { removedTeachers, bumpAccessRevision, noteAccessRemoved }
