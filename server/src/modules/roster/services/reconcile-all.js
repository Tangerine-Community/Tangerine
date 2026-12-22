/**
 * Run every server-authoritative reconcile for one group, in the same order as `routes.js` after an import:
 * projectGroup, recomputes, then revokeDeactivatedAccess (the only subtraction), then resolveEvalLogConflicts.
 * Each step is isolated (own try/catch and summary line) and idempotent.
 */

const DB = require('../../../db.js')
const { readList } = require('./location-store')
const { loadCaseDefinitions } = require('./case-definitions')
const { reconcileGroup, reconcileClassAccess } = require('../../../access-user-ids/reconcile')
const { readUserTrustSets } = require('../../../routes/device-credential-issue')
const { reconcileResponseAccess, reconcileStudentLogAccess, reconcilePlacementLogAccess } = require('../../../access-user-ids/reconcile-responses')
const { revokeDeactivatedAccess } = require('../../../access-user-ids/revoke-deactivated')
const { resolveEvalLogConflicts } = require('./eval-log-conflicts')
const { projectGroup } = require('./placement')
const { isRosterActive } = require('./roster-active-marker')

// CORE convention, same constant as routes.js — the client reads exactly this file name.
const CURRICULUM_LIST_NAME = 'class-curriculum-list'

/**
 * @param {string} groupId
 * @param {object} [options]
 * @param {boolean} [options.write=true] - pass false for a dry drift report across all four
 * @returns {Promise<object>} a per-step summary (counts, or `{failed:message}` for a step that threw)
 */
async function reconcileAll (groupId, { write = true } = {}) {
  const db = new DB(groupId)

  // Gate: a group with no `rosterClass` documents earns nothing here; an O(1) marker check spares it a full scan.
  if (!(await isRosterActive(db))) {
    return { skipped: 'no-roster-data' }
  }

  const summary = {}

  // Read trust once and hand it to every step, so steps cannot disagree mid-pass.
  // Fail-closed: if `readUserTrustSets` throws, trust steps are skipped as `{skipped: 'trust-unreadable'}`, never guessed.
  let userTrust = null
  try {
    userTrust = await readUserTrustSets(groupId)
    summary.trust = { trustedUsers: userTrust.trusted.size, blockedUsers: userTrust.blocked.size }
  } catch (error) {
    summary.trust = { failed: error.message }
  }
  const TRUST_UNREADABLE = { skipped: 'trust-unreadable' }

  // 1. Placement -> classId. Cheap when there is nothing to fold (projectGroup returns before scanning).
  try {
    const curriculumList = await readList(groupId, CURRICULUM_LIST_NAME)
    const projection = await projectGroup(db, { write, curriculumList })
    summary.projection = { checked: projection.checked, written: projection.written }
  } catch (error) {
    summary.projection = { failed: error.message }
  }

  // 2. Student cores.
  if (!userTrust) summary.cores = TRUST_UNREADABLE
  else try {
    const cores = await reconcileGroup(db, { loadDefinitions: () => loadCaseDefinitions(groupId), write, userTrust })
    summary.cores = { checked: cores.checked, written: cores.written }
  } catch (error) {
    summary.cores = { failed: error.message }
  }

  // 3. Assessments + registers.
  if (!userTrust) summary.responses = TRUST_UNREADABLE
  else try {
    const responses = await reconcileResponseAccess(db, { write, userTrust })
    summary.responses = { stampable: responses.stampable, written: responses.written, teacherless: responses.teacherless }
  } catch (error) {
    summary.responses = { failed: error.message }
  }

  // 4. Eval log.
  if (!userTrust) summary.evalLog = TRUST_UNREADABLE
  else try {
    const evalLog = await reconcileStudentLogAccess(db, { write, userTrust })
    summary.evalLog = { stampable: evalLog.stampable, written: evalLog.written, teacherless: evalLog.teacherless }
  } catch (error) {
    summary.evalLog = { failed: error.message }
  }

  // 5. Placement log. It copies the cores' lists, so it needs no `userTrust` of its own -- step 2 is
  //    what makes those correct, and this inherits it.
  try {
    const placements = await reconcilePlacementLogAccess(db, { write })
    summary.placementLog = {
      stampable: placements.stampable,
      written: placements.written,
      unknownStudent: placements.unknownStudent,
      // A row another device pushed mid-pass. Reported rather than fatal — the next sync stamps it.
      conflicts: placements.conflicts
    }
  } catch (error) {
    summary.placementLog = { failed: error.message }
  }

  // 6. The class documents' own `accessUserIds`. Order is free: nothing above writes classes or teacher profiles.
  if (!userTrust) summary.classAccess = TRUST_UNREADABLE
  else try {
    const classAccess = await reconcileClassAccess(db, { write, userTrust })
    summary.classAccess = {
      checked: classAccess.checked,
      written: classAccess.written,
      deactivatedTeachers: classAccess.deactivatedTeachers
    }
  } catch (error) {
    summary.classAccess = { failed: error.message }
  }

  // 7. Last: a subtraction, not a recompute. Removes only the revocable (archived or blocked), never the merely
  // unconfirmed (see `deactivatedTeacherIds`), from lists the eval log, placement log and usage-log cannot shed.
  if (!userTrust) summary.revoked = TRUST_UNREADABLE
  else try {
    const revoked = await revokeDeactivatedAccess(db, { write, userTrust })
    summary.revoked = {
      deactivatedTeachers: revoked.deactivatedTeachers,
      scanned: revoked.scanned,
      written: revoked.written,
      // A document whose only named teacher was deactivated. Undeliverable, correctly — reported
      // rather than left with her name on it so that it has "someone".
      emptied: revoked.emptied,
      conflicts: revoked.conflicts
    }
  } catch (error) {
    summary.revoked = { failed: error.message }
  }

  // 8. The eval log against its source assessment. Resolves the derived row only; a conflicted
  // response is left to the device merge, which keeps inputs that exist on a losing revision alone.
  try {
    const evalLogConflicts = await resolveEvalLogConflicts(db, { write })
    summary.evalLogConflicts = {
      conflicted: evalLogConflicts.conflicted,
      resolved: evalLogConflicts.resolved,
      contested: evalLogConflicts.contested,
      // Non-null means the pass stopped early and rows beyond it are NOT resolved. Reported rather
      // than swallowed: a silent cap reads as "everything agrees".
      cappedAt: evalLogConflicts.cappedAt
    }
  } catch (error) {
    summary.evalLogConflicts = { failed: error.message }
  }

  return summary
}

module.exports = { reconcileAll, CURRICULUM_LIST_NAME }
