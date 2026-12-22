/**
 * `accessUserIds`: pure functions (no I/O) computing who is assigned to a document; core server, not roster.
 * Union rule: a student's array is the union over ALL active enrollments, always recomputed in full, never
 * incrementally; callers that see only some of a student's cases must not call it. Not an enforcement mechanism.
 */

/** Access tiers that put a participant's profile into `accessUserIds`. Anything else grants nothing. */
const GRANTING_ACCESS = ['edit', 'read']

/**
 * Participant `data.status` values that close an enrolment; an absent status counts as active.
 */
const CLOSED_STATUSES = ['completed', 'transferred', 'withdrawn']

/**
 * Role ids that grant access, from a case definition; a definition without `access` grants nothing.
 *
 * @param {{caseRoles?: Array<{id: string, access?: string}>}} caseDefinition
 * @returns {Set<string>}
 */
function accessGrantingRoleIds (caseDefinition) {
  const roles = (caseDefinition && caseDefinition.caseRoles) || []
  return new Set(
    roles
      .filter(role => role && GRANTING_ACCESS.includes(role.access))
      .map(role => role.id)
  )
}

/** Is this participant row currently in force? */
function isActiveParticipant (participant) {
  if (!participant || participant.inactive === true) return false
  const status = participant.data && participant.data.status
  return !CLOSED_STATUSES.includes(status)
}

/**
 * The profile id (`data.userId`) a participant grants access to; no `userId` contributes nothing.
 */
function grantedProfileId (participant) {
  const userId = participant && participant.data && participant.data.userId
  return typeof userId === 'string' && userId !== '' ? userId : null
}

/**
 * Sorted, de-duplicated. Order is not cosmetic: `ACCESS_IDS_DRIFT` compares a stored array against a
 * fresh recompute, and without a canonical order every reconcile would report drift and rewrite every
 * core forever.
 */
function normalize (ids) {
  return Array.from(new Set(ids.filter(Boolean))).sort()
}

/**
 * A case's own `accessUserIds` — the active participants whose role grants access.
 *
 * @param {object} caseDoc
 * @param {object} caseDefinition - the definition named by `caseDoc.caseDefinitionId`
 * @returns {string[]}
 */
function accessUserIdsForCase (caseDoc, caseDefinition) {
  const granting = accessGrantingRoleIds(caseDefinition)
  const participants = (caseDoc && caseDoc.participants) || []
  return normalize(
    participants
      .filter(p => granting.has(p && p.caseRoleId))
      .filter(isActiveParticipant)
      .map(grantedProfileId)
  )
}

/**
 * Is this student actively enrolled in this case (a participant row with `data.studentId` in force)?
 */
function studentEnrolment (caseDoc, studentId) {
  const participants = (caseDoc && caseDoc.participants) || []
  return participants.find(p => p && p.data && p.data.studentId === studentId && isActiveParticipant(p)) || null
}

/**
 * The union for one student across every case she is actively enrolled in.
 *
 * `cases` MUST be all of them (a partial input looks authoritative and strands a colleague).
 * No `parentCaseId` traversal or inheritance: the pull selector has no join.
 *
 * @param {string} studentId - the student core's `_id`
 * @param {object[]} cases - every case in the group (or every case the student could appear in)
 * @param {Map<string, object>|object} definitionsById - case definitions, keyed by `caseDefinitionId`
 * @returns {string[]}
 */
function accessUserIdsForStudent (studentId, cases = [], definitionsById = new Map()) {
  const lookup = definitionsById instanceof Map
    ? id => definitionsById.get(id)
    : id => definitionsById[id]

  const ids = []
  for (const caseDoc of cases) {
    if (!studentEnrolment(caseDoc, studentId)) continue
    ids.push(...accessUserIdsForCase(caseDoc, lookup(caseDoc.caseDefinitionId)))
  }
  return normalize(ids)
}

/**
 * Every student's union in one pass over the cases (same result as the per-student call, without re-scanning).
 *
 * @returns {Map<string, string[]>} student core `_id` -> union
 */
function accessUserIdsByStudent (cases = [], definitionsById = new Map()) {
  const lookup = definitionsById instanceof Map
    ? id => definitionsById.get(id)
    : id => definitionsById[id]

  const collected = new Map()
  for (const caseDoc of cases) {
    const granted = accessUserIdsForCase(caseDoc, lookup(caseDoc.caseDefinitionId))
    // Computed once per case even when it has no access-granting participants: a student enrolled ONLY
    // in teacherless cases must still appear in the map, with an empty union. Leaving her out would let
    // a reconcile skip her and keep a stale array alive.
    for (const participant of (caseDoc.participants || [])) {
      const studentId = participant && participant.data && participant.data.studentId
      if (!studentId || !isActiveParticipant(participant)) continue
      const existing = collected.get(studentId) || []
      collected.set(studentId, existing.concat(granted))
    }
  }

  const result = new Map()
  for (const [studentId, ids] of collected) result.set(studentId, normalize(ids))
  return result
}

/**
 * Compare a stored array against a fresh recompute (`ACCESS_IDS_DRIFT`); `missing` and `extra` are separate failures.
 *
 * @returns {{drifted: boolean, missing: string[], extra: string[]}}
 */
function compareAccessUserIds (stored, computed) {
  const storedSet = new Set(Array.isArray(stored) ? stored : [])
  const computedSet = new Set(Array.isArray(computed) ? computed : [])
  const missing = [...computedSet].filter(id => !storedSet.has(id)).sort()
  const extra = [...storedSet].filter(id => !computedSet.has(id)).sort()
  return { drifted: missing.length > 0 || extra.length > 0, missing, extra }
}

/**
 * Whether a record is archived: either `archive` or `archived` set to a literal `true`; every reader goes through this.
 */
function isArchived (doc) {
  return !!doc && (doc.archive === true || doc.archived === true)
}

module.exports = {
  isArchived,
  GRANTING_ACCESS,
  CLOSED_STATUSES,
  accessGrantingRoleIds,
  isActiveParticipant,
  grantedProfileId,
  accessUserIdsForCase,
  studentEnrolment,
  accessUserIdsForStudent,
  accessUserIdsByStudent,
  compareAccessUserIds,
  normalize
}
