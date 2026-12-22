/**
 * The placement projection: folds the placement log onto each student core's `classId` (contract in docs/roster/08-PLACEMENT-LOG.md).
 * One writer per field: devices write rows, this writes `classId`, the importer writes row #0. The log is the source of truth.
 * Recomputed in full on every pass; report-only by default, and one traversal serves both check and apply.
 */

// `db.find` is a plugin that only express-app.js registers; register it here so scripts and tests work (`plugin()` is idempotent).
require('pouchdb').plugin(require('pouchdb-find'))

const { readGroups, exclusiveSetIndex } = require('./curriculum-groups')
// The fold is shared verbatim with the tablet; this module only reads documents and hands it plain lookups.
const { foldEnrolments } = require('../../../../../shared/roster/placement-fold')
/**
 * Every `classId` a core holds, always as an array (re-exported from core so placement and access never disagree).
 * `declaredEnrolmentsOf` in classes.js is a different reader (null when no `classId` input); deliberately not merged.
 */
const { enrolmentsOf } = require('../../../access-user-ids/reconcile')

// The reads live in `roster-repository.js`, re-exported below under their existing names.
const {
  PLACEMENT_FORM_ID, readPlacementRows, readStudentCores, readClassGroupNodeIds: readClassGroups
} = require('./roster-repository')


/**
 * The winning row per `studentId::groupNodeId`, ordered by the explicit `at` (not `startUnixtime`, which is creation time).
 * Ties break on `_id`, not server receipt order, so the tablet folds the same log offline to the same answer.
 */
function winnersByStudentGroup (rows) {
  const winners = new Map()
  for (const row of rows) {
    if (!row.studentId || !row.groupNodeId) continue
    const key = `${row.studentId}::${row.groupNodeId}`
    const held = winners.get(key)
    const at = Number(row.at) || 0
    if (!held) { winners.set(key, row); continue }
    const heldAt = Number(held.at) || 0
    if (at > heldAt || (at === heldAt && String(row._id) > String(held._id))) winners.set(key, row)
  }
  return winners
}

/**
 * The enrolment list a core should hold, given the log.
 * The rule lives in `shared/roster/placement-fold.js` (shared with the tablet): never reimplement it here.
 * `exclusiveSets` defaults to an empty map, so omitting the curriculum list keeps the pre-set behaviour.
 */
function projectEnrolments (core, winners, groupByClassId, exclusiveSets = new Map()) {
  const moved = []
  for (const [key, row] of winners) {
    if (key.indexOf(`${core._id}::`) === 0) moved.push(row)
  }
  return foldEnrolments({
    base: enrolmentsOf(core),
    moved,
    groupOf: classId => groupByClassId.get(classId) || '',
    setOf: groupNodeId => exclusiveSets.get(groupNodeId) || null
  })
}

/** Write the enrolment list back onto the core's `classId` input, touching nothing else. */
function withEnrolments (core, enrolments) {
  const next = JSON.parse(JSON.stringify(core))
  for (const item of (next.items || [])) {
    for (const input of (item.inputs || [])) {
      if (input.name !== 'classId') continue
      // Kept scalar when there is exactly one, so a single-subject deployment's documents look
      // exactly as they did before any of this existed.
      input.value = enrolments.length === 1 ? enrolments[0] : enrolments
      return next
    }
  }
  return next
}

function sameEnrolments (a, b) {
  if (a.length !== b.length) return false
  const left = a.slice().sort()
  const right = b.slice().sort()
  return left.every((value, i) => value === right[i])
}

/**
 * Project the placement log onto every student core in one group.
 *
 * @param {object} db - a group database
 * @param {object} [options]
 * @param {boolean} [options.write=false] - false reports drift and writes nothing
 * @param {object} [options.curriculumList] `class-curriculum-list.json`, for the exclusive-set rule.
 *   OMITTING IT IS NOT NEUTRAL where a deployment declares sets: without the list every group is
 *   independent again and a child moved twice from one origin projects into both destinations. Pass it.
 * @returns {Promise<{checked:number, rows:number, drifted:Array, written:number, unknownStudents:string[]}>}
 */
async function projectGroup (db, { write = false, curriculumList = null } = {}) {
  const rows = await readPlacementRows(db)
  // No rows means every core keeps its stored `classId` (zero drift), so return before reading the cores.
  if (!rows.length) {
    return { checked: 0, rows: 0, drifted: [], written: 0, unknownStudents: [] }
  }
  const cores = await readStudentCores(db)
  const groupByClassId = await readClassGroups(db)
  const winners = winnersByStudentGroup(rows)
  const exclusiveSets = curriculumList
    ? exclusiveSetIndex(readGroups(curriculumList)) : new Map()

  const drifted = []
  let written = 0

  for (const core of cores) {
    const stored = enrolmentsOf(core)
    const computed = projectEnrolments(core, winners, groupByClassId, exclusiveSets)
    if (sameEnrolments(stored, computed)) continue

    drifted.push({ _id: core._id, sisId: core.sisId, stored, computed })
    if (write) {
      await db.put(withEnrolments(core, computed))
      written++
    }
  }

  // Rows naming a student who does not exist here. Not fatal -- every real child is still projected
  // correctly -- but a row pointing at nothing is reported rather than swallowed.
  const coreIds = new Set(cores.map(core => core._id))
  const unknownStudents = [...new Set(rows.map(row => row.studentId))]
    .filter(id => id && !coreIds.has(id)).sort()

  return { checked: cores.length, rows: rows.length, drifted, written, unknownStudents }
}

/**
 * `PLACEMENT_DRIFT` in the shape the checks registry consumes.
 *
 * Blocking: a drifted core means the projection has not run, so the server and every report built on
 * `classId` disagree with where the teachers have actually placed the children.
 */
async function placementDriftCheck (db, { curriculumList = null } = {}) {
  const result = await projectGroup(db, { write: false, curriculumList })
  return {
    id: 'PLACEMENT_DRIFT',
    blocking: true,
    ok: result.drifted.length === 0,
    checked: result.checked,
    rows: result.rows,
    drifted: result.drifted,
    unknownStudents: result.unknownStudents
  }
}

/**
 * Row #0 for every enrolment that predates the log, so the log is a complete history.
 * Authored by the import service account. Idempotent: a group already
 * holding a row for a (student, group) pair is left alone, so re-running adds nothing.
 */
async function seedInitialRows (db, { serviceAccountId, at = 0, write = false } = {}) {
  if (!serviceAccountId) throw new Error('seedInitialRows: serviceAccountId is required')
  const rows = await readPlacementRows(db)
  const cores = await readStudentCores(db)
  const groupByClassId = await readClassGroups(db)

  const seen = new Set(rows.map(row => `${row.studentId}::${row.groupNodeId}`))
  const planned = []

  for (const core of cores) {
    for (const classId of enrolmentsOf(core)) {
      const groupNodeId = groupByClassId.get(classId) || ''
      // A class with no group cannot be expressed as a row -- a row names the group it replaces --
      // and the read rule already falls back to `classId` for it. Reported, not invented.
      if (!groupNodeId) { planned.push({ _id: null, studentId: core._id, classId, skipped: 'NO_GROUP_NODE' }); continue }
      const key = `${core._id}::${groupNodeId}`
      if (seen.has(key)) continue
      seen.add(key)
      // The row inherits the core's delivery list, so the history reaches exactly the teachers who
      // can already see the child. A row nobody can pull is a history that exists only on the server.
      planned.push({
        studentId: core._id,
        groupNodeId,
        toClassId: classId,
        accessUserIds: Array.isArray(core.accessUserIds) ? core.accessUserIds.slice() : [],
        // The row inherits the child's location: rows written here never pass the device stamper, so they would be unrouted.
        location: core.location && typeof core.location === 'object' ? Object.assign({}, core.location) : null
      })
    }
  }

  const toWrite = planned.filter(p => !p.skipped)
  let written = 0
  if (write) {
    let seq = 0
    for (const p of toWrite) {
      // `at` defaults to 0 so row #0 sorts before every real move even when a device clock is behind.
      const stamp = at || 0
      const doc = {
        _id: `placement-log_${p.studentId}_${stamp}_seed${++seq}`,
        collection: 'TangyFormResponse',
        type: PLACEMENT_FORM_ID,
        form: { id: PLACEMENT_FORM_ID, title: 'Placement Log' },
        studentId: p.studentId,
        groupNodeId: p.groupNodeId,
        fromClassId: '',
        toClassId: p.toClassId,
        at: stamp,
        timestamp: stamp,
        complete: true,
        createdBy: serviceAccountId,
        accessUserIds: p.accessUserIds || [],
        rosterSeeded: true,
        // Omitted rather than written empty when the core has none: an empty map is a claim about
        // where the child is, and `{}` matches no location clause anyway.
        ...(p.location && Object.keys(p.location).length ? { location: p.location } : {}),
        items: [{
          id: 'item1',
          title: 'Placement Log',
          inputs: [
            { name: 'studentId', label: 'Student Id', value: p.studentId },
            { name: 'groupNodeId', label: 'Group Node Id', value: p.groupNodeId },
            { name: 'fromClassId', label: 'From Class Id', value: '' },
            { name: 'toClassId', label: 'To Class Id', value: p.toClassId },
            { name: 'reason', label: 'Reason', value: 'Initial enrolment (roster import)' },
            { name: 'at', label: 'Moved At', value: new Date(stamp).toISOString() },
            { name: 'by', label: 'Moved By (User Id)', value: serviceAccountId }
          ]
        }]
      }
      await db.put(doc)
      written++
    }
  }

  return { cores: cores.length, planned: toWrite.length, skipped: planned.filter(p => p.skipped), written }
}

module.exports = {
  PLACEMENT_FORM_ID,
  seedInitialRows,
  readPlacementRows,
  enrolmentsOf,
  winnersByStudentGroup,
  projectEnrolments,
  withEnrolments,
  projectGroup,
  placementDriftCheck
}
