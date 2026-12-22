/**
 * Post-import orchestration, out of the HTTP layer. Order must not move: `projectGroup` before the
 * reconcile, and the reconcile before the departure act. Nothing here throws into a response
 * (the import has already written), so failures are reported, never raised.
 */

const DB = require('../../../db.js')
const log = require('tangy-log').log

const { reconcileGroup } = require('../../../access-user-ids/reconcile')
const { reconcileAll } = require('./reconcile-all')
const { projectGroup } = require('./placement')
const { markRosterActive } = require('./roster-active-marker')
const { loadCaseDefinitions } = require('./case-definitions')
const { setTeacherBlocked } = require('../../../user-block')
const { readUserTrustSets } = require('../../../routes/device-credential-issue')

/**
 * Recompute delivery after an import changed a record's active/archived status (archiving revokes by
 * recompute only). Uses `reconcileAll`, not `reconcileGroup`, so class-scoped records follow the children.
 * Returns `undefined` when nothing changed status.
 */
function wideReconcileReason (result) {
  const statusChanged = (result.statusChanges && result.statusChanges.total) || 0
  if (statusChanged) return { key: 'becauseStatusChanged', count: statusChanged, what: `${statusChanged} status(es)` }
  // A status change is not the only thing needing the wide pass: adding a teacher to an existing class
  // needs steps 3-4 to restamp registers and eval-log rows, and step 6 to subtract a departed teacher.
  const teacherSetChanged = (result.teacherChanges && result.teacherChanges.total) || 0
  if (teacherSetChanged) return { key: 'becauseTeachersChanged', count: teacherSetChanged, what: `the teachers of ${teacherSetChanged} class(es)` }
  // #67: a "replace" (or newyear) run that took a child OUT of a class. Her records carry their own
  // accessUserIds, so the cores-only pass would leave them flowing to the teacher she left.
  const unenrolled = result.unenrolled || 0
  if (unenrolled) return { key: 'becauseUnenrolled', count: unenrolled, what: `${unenrolled} child(ren) leaving a class` }
  // A New Year run that archived last term's classes is a status change on documents this run did not name.
  const newYearArchived = (result.newYear && result.newYear.result && result.newYear.result.archived.length) || 0
  if (newYearArchived) return { key: 'becauseNewYearArchived', count: newYearArchived, what: `${newYearArchived} archived class(es)` }
  return null
}

async function reconcileAfterStatusChange (groupId, result, label) {
  const reason = wideReconcileReason(result)
  if (!reason) return undefined
  try {
    return Object.assign({ [reason.key]: reason.count }, await reconcileAll(groupId, { write: true }))
  } catch (error) {
    log.error(`roster: ${label} changed ${reason.what} but could not reconcile access for ${groupId}: ${error.message}`)
    return { failed: true, [reason.key]: reason.count, message: error.message }
  }
}

/** After `POST /students`: a status change is the only thing an identity import can alter about delivery. */
async function afterStudentImport (groupId, result) {
  if (!result.applied) return {}
  return { accessReconcile: await reconcileAfterStatusChange(groupId, result, 'POST /students') }
}

/**
 * After `POST /teachers`: recompute delivery, then close the credential doors of anyone who departed.
 * Every door runs on the import's own authority, so no capabilities are passed (see `user-block.js`).
 */
async function afterTeacherImport (groupId, result) {
  const accessReconcile = result.applied
    ? await reconcileAfterStatusChange(groupId, result, 'POST /teachers')
    : undefined

  // AFTER the reconcile, and it is not interchangeable -- see the header. On a dry run this reports
  // which doors WOULD close and writes nothing.
  let departure
  const departing = result.deactivatedProfileIds || []
  if (departing.length) {
    try {
      departure = await setTeacherBlocked(groupId, departing, true, { dryRun: !result.applied })
    } catch (error) {
      log.error(`roster: POST /teachers archived ${departing.length} teacher(s) but the departure act failed for ${groupId}: ${error.message}`)
      departure = { failed: true, message: error.message }
    }
  }

  // No "restore" pass, deliberately: re-activation happens in the apply loop (`ensureTrust` lifts the block,
  // `ensureAccount` re-enables the login) and the reconcile above restores her lists by full recompute.
  return { accessReconcile, departure }
}

/**
 * After `POST /classes`: mark the group roster-active, re-fold the placement log, then recompute access.
 *
 * @param {object} options
 * @param {object} options.curriculumList  the group's `class-curriculum-list`, needed by the projection
 * @param {boolean} options.dryRun
 */
async function afterClassImport (groupId, result, { curriculumList, dryRun } = {}) {
  if (dryRun || !result.applied) return {}

  // Mark the group a roster consumer the moment a real apply lands, so the on-sync reconcile runs for it
  // (and skips groups that never import) with an O(1) check instead of a scan. Best-effort: a marker that
  // failed to write self-heals on the next reconcile's probe.
  try { await markRosterActive(new DB(groupId)) } catch (error) {
    log.error(`roster: POST /classes applied but could not mark ${groupId} roster-active: ${error.message}`)
  }

  // Projection runs between apply and reconcile and is not optional: a re-import resets `classId` to the
  // assignment, and `projectGroup` re-folds the placement log onto it. The union derives from `classId`.
  let projection
  try {
    projection = await projectGroup(new DB(groupId), { write: true, curriculumList })
  } catch (error) {
    log.error(`roster: POST /classes applied but could not project placements for ${groupId}: ${error.message}`)
    projection = { failed: true, message: error.message }
  }

  // Recompute the union here, reported separately so a failed reconcile is not mistaken for one that found nothing.
  // Not gated on `enrolled` alone: adding a teacher to an existing class enrols nobody, and `projection` can move a class too.
  // A status change runs the full four-step pass, since registers and assessments carry their own `accessUserIds`.
  let accessReconcile
  if (wideReconcileReason(result)) {
    accessReconcile = await reconcileAfterStatusChange(groupId, result, 'POST /classes')
  } else if (result.enrolled || result.written || (projection && projection.written)) {
    try {
      accessReconcile = await reconcileGroup(new DB(groupId), {
        loadDefinitions: () => loadCaseDefinitions(groupId),
        write: true,
        // Only a trusted teacher is listed. Read inside the try: an unreadable trust store is reported as
        // a failed reconcile, never guessed.
        userTrust: await readUserTrustSets(groupId)
      })
    } catch (error) {
      log.error(`roster: POST /classes enrolled but could not reconcile access for ${groupId}: ${error.message}`)
      accessReconcile = { failed: true, message: error.message }
    }
  }

  return { projection, accessReconcile }
}

module.exports = {
  wideReconcileReason, reconcileAfterStatusChange, afterStudentImport, afterTeacherImport, afterClassImport
}
