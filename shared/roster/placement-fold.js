/**
 * The placement fold, one implementation imported by tablet and server: synchronous and dependency-free (no database, `Date.now()`); lookups are passed in as functions.
 * Rules: (1) per group, never overwrite the list; (2) a row only adds, `fromClassId` names the origin; (3) origin matched by group, not class id; (4) exclusive sets: highest `order` wins, date breaks ties, a downward move is silently discarded;
 * (5) other groups of a placed set are vacated; (6) a class with unknown group is never superseded; (7) no rows means the stored `classId` byte for byte.
 */

/**
 * Milliseconds from an `at`, which exists as a number (document) and an ISO string (form input); tolerates both.
 */
function atMs (value) {
  if (typeof value === 'number') return value
  const parsed = Number(value)
  if (Number.isFinite(parsed) && parsed !== 0) return parsed
  const date = Number(new Date(value))
  return Number.isFinite(date) ? date : 0
}

/**
 * Does `row` beat `heldRow` within an exclusive set? Order desc, then `at` desc, then `_id` desc.
 *
 * An undeclared order never beats a declared one. The `_id` tie-break is local; the server reconciler is authoritative.
 *
 * @param {{order: number|null}} declared
 * @param {{order: number|null}} heldDeclared
 */
function beatsInSet (row, declared, heldRow, heldDeclared) {
  const order = declared && declared.order !== null && declared.order !== undefined
    ? declared.order : -Infinity
  const heldOrder = heldDeclared && heldDeclared.order !== null && heldDeclared.order !== undefined
    ? heldDeclared.order : -Infinity
  if (order !== heldOrder) return order > heldOrder
  const at = atMs(row.at)
  const heldAt = atMs(heldRow.at)
  if (at !== heldAt) return at > heldAt
  return String(row._id) > String(heldRow._id)
}

/**
 * Collapse one child's rows so that each exclusive set contributes at most one.
 *
 * Rows whose group declares no set pass through untouched, which is what keeps parallel subjects
 * working: a child really is in Maths and in Science.
 *
 * @param {object[]} moved one child's winning row per group
 * @param {(groupNodeId: string) => ({setKey: string, order: number|null}|null)} setOf
 * @returns {{moved: object[], placedSetKeys: Set<string>}}
 */
function collapseExclusiveSets (moved, setOf) {
  const placedSetKeys = new Set()
  if (!setOf) return { moved, placedSetKeys }

  const bestBySet = new Map()
  const free = []
  for (const row of moved) {
    const declared = row.groupNodeId ? setOf(row.groupNodeId) : null
    if (!declared) { free.push(row); continue }
    placedSetKeys.add(declared.setKey)
    const held = bestBySet.get(declared.setKey)
    if (!held || beatsInSet(row, declared, held.row, held.declared)) {
      bestBySet.set(declared.setKey, { row, declared })
    }
  }
  // Nothing declared a set: hand back the original array, so a list with no sets is not merely
  // equivalent to the old answer but identical to it.
  if (!placedSetKeys.size) return { moved, placedSetKeys }
  return {
    moved: free.concat([...bestBySet.values()].map(entry => entry.row)),
    placedSetKeys
  }
}

/**
 * Where one child is now, as class ids.
 *
 * @param {object} args
 * @param {string[]} args.base her stored `classId`, always as an array
 * @param {object[]} args.moved her winning row per group (the placement index, filtered to her)
 * @param {(classId: string) => string} args.groupOf group node id for a class, `''` when unknown
 * @param {(groupNodeId: string) => ({setKey: string, order: number|null}|null)} args.setOf
 * @returns {string[]}
 */
function foldEnrolments ({ base, moved, groupOf, setOf }) {
  const stored = (base || []).filter(id => id)
  if (!moved || !moved.length) return stored          // rule 7
  const group = groupOf || (() => '')

  const collapsed = collapseExclusiveSets(moved, setOf)
  const rows = collapsed.moved

  const supersededGroups = new Set(rows.map(row => row.groupNodeId).filter(id => id))
  const vacated = new Set(rows.map(row => row.fromClassId).filter(id => id))
  const vacatedGroups = new Set([...vacated].map(id => group(id) || '').filter(id => id))

  const next = []
  for (const classId of stored) {
    if (vacated.has(classId)) continue                                        // rule 2
    const groupNodeId = group(classId) || ''
    if (groupNodeId && vacatedGroups.has(groupNodeId)) continue               // rule 3
    if (groupNodeId && supersededGroups.has(groupNodeId)) continue            // rule 1
    const declared = groupNodeId && setOf ? setOf(groupNodeId) : null
    if (declared && collapsed.placedSetKeys.has(declared.setKey)) continue    // rule 5
    next.push(classId)                                                       // rule 6
  }

  for (const row of rows) {
    // A row with no destination is a child LEAVING the group and joining no other. That is how
    // subtraction reaches the roster at all, so it must not be turned back into an enrolment.
    if (!row.toClassId || next.indexOf(row.toClassId) !== -1) continue
    // A group's winning row can still be stale ACROSS groups: move her up, then back, and the old
    // group's row is the later one. A later row LEAVING this destination is that proof.
    const supersededByLaterMove = rows.some(other => other !== row
      && other.fromClassId === row.toClassId
      && (atMs(other.at) > atMs(row.at)
        || (atMs(other.at) === atMs(row.at) && String(other._id) > String(row._id))))
    if (supersededByLaterMove) continue
    next.push(row.toClassId)
  }
  return next
}

/**
 * Within one exclusive set, the winning row per child: every row in the same set decides,
 * whether or not it names this class (a class roster would otherwise miss a move made by another teacher).
 *
 * @param {object[]} rows every row in the index (not filtered to one child)
 * @param {(groupNodeId: string) => ({setKey: string, order: number|null}|null)} setOf
 * @param {string} setKey the set this class belongs to
 * @returns {Map<string, object>} studentId -> winning row
 */
function winnersInSetByStudent (rows, setOf, setKey) {
  const best = new Map()
  if (!setKey || !setOf) return best
  for (const row of rows) {
    const declared = row.groupNodeId ? setOf(row.groupNodeId) : null
    if (!declared || declared.setKey !== setKey) continue
    const held = best.get(row.studentId)
    if (!held || beatsInSet(row, declared, held.row, held.declared)) {
      best.set(row.studentId, { row, declared })
    }
  }
  const out = new Map()
  best.forEach((entry, studentId) => out.set(studentId, entry.row))
  return out
}

/**
 * Which class an assessment taken in `assessedGroup` sent the child to: the class she holds now within the same exclusive set.
 * `current` must be the folded holding (`foldEnrolments`), not the stored `classId`.
 * Returns `''` when nothing in the set is held (the caller stamps the assessed class, meaning "moved nobody").
 *
 * @param {object} args
 * @param {string} args.assessedGroup group node id of the class the assessment was taken in
 * @param {string[]} args.current her folded class ids
 * @param {(classId: string) => string} args.groupOf
 * @param {(groupNodeId: string) => ({setKey: string, order: number|null}|null)} args.setOf
 * @returns {string} a class id from `current`, or `''`
 */
function destinationInSet ({ assessedGroup, current, groupOf, setOf }) {
  if (!assessedGroup || !current || !current.length) return ''
  const group = groupOf || (() => '')
  const declared = setOf ? setOf(assessedGroup) : null

  // Still in the group she was assessed in beats everything else she holds: whatever the set says,
  // this result did not move her out of it.
  for (const classId of current) {
    if (group(classId) === assessedGroup) return classId
  }
  if (!declared) return ''
  for (const classId of current) {
    const groupNodeId = group(classId)
    if (!groupNodeId || groupNodeId === assessedGroup) continue
    const other = setOf(groupNodeId)
    if (other && other.setKey === declared.setKey) return classId
  }
  return ''
}

module.exports = {
  atMs,
  beatsInSet,
  collapseExclusiveSets,
  destinationInSet,
  foldEnrolments,
  winnersInSetByStudent
}
