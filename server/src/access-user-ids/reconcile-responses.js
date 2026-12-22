/**
 * The `accessUserIds` reconciler for response documents (assessments and class registers).
 * The rule is per class: a document earns exactly the teachers of the class it was taken in.
 * Missing class info is left untouched (`teacherless`); a class whose teachers all stopped delivering is written empty (`revoked`).
 */

const { normalize, compareAccessUserIds } = require('./index')
// Either flag; kept truthy here as it always was for responses (the tablet's own test is `!doc.archive`).
const archivedResponse = (doc) => !!(doc.archive || doc.archived)
const {
  readRosterClasses, readStudentCores, enrolmentsOf,
  // ONE definition of "does this class still deliver, and to whom". See its header in ./reconcile.js --
  // duplicating that rule here is how a class comes to stop delivering children while still delivering
  // their registers.
  classDeliveryIndex, readTeacherProfiles, deactivatedTeacherIds
} = require('./reconcile')
const { findAll } = require('./paged-find')
const { isConflict } = require('../util/couch-docs.js')
const { noteAccessRemoved } = require('./access-revision')

// `db.find` is a PLUGIN not registered by `server/src/db.js`; register it here so this works from a
// script or a test harness, not only inside a request. Idempotent — see reconcile.js for the full note.
require('pouchdb').plugin(require('pouchdb-find'))

/**
 * Document types this stamps. The registers carry their own `type`; a curriculum assessment is a plain
 * `response`. The derived and roster documents are delivered by other mechanisms and are excluded by
 * `isStampable` rather than by type, because their `type` is not reliably distinct.
 */
const REGISTER_TYPES = ['attendance', 'behavior', 'scores', 'form-internal-behaviour']

/** The class a response belongs to: its own `classId`, else the assessment's student-registration meta. */
function classIdOf (doc) {
  if (doc.classId) return String(doc.classId)
  const meta = doc.metadata && doc.metadata.studentRegistrationDoc
  if (meta && meta.classId) return String(meta.classId)
  return ''
}

/**
 * Whether a document is a class-scoped record whose delivery this owns. Excludes the roster documents
 * (student/class registration — the core reconciler and import own those), our own derived logs
 * (student-log, placement-log, usage-log), and anything not naming a class.
 */
function isStampable (doc) {
  if (!doc || doc.collection !== 'TangyFormResponse' || archivedResponse(doc)) return false
  const formId = doc.form && doc.form.id
  if (formId === 'student-registration' || formId === 'class-registration' || formId === 'student-log') return false
  if (['student-log', 'placement-log', 'usage-log'].indexOf(doc.type) !== -1) return false
  return !!classIdOf(doc)
}

/**
 * Every class-scoped response, read a page at a time and filtered per page (only matches are retained).
 * `scanned` counts the whole table, not just the matches.
 */
async function readResponses (db) {
  const rows = []
  let scanned = 0
  await findAll(db, { collection: 'TangyFormResponse' }, {
    onPage: docs => {
      scanned += docs.length
      for (const doc of docs) if (isStampable(doc)) rows.push(doc)
    }
  })
  return { rows, scanned }
}

/**
 * Recompute `accessUserIds` on every class-scoped response in one group.
 *
 * @param {object} db - a group database
 * @param {object} [options]
 * @param {boolean} [options.write=false] - false reports drift and writes nothing
 * @returns {Promise<{scanned:number, stampable:number, drifted:Array, written:number, teacherless:number}>}
 */
async function reconcileResponseAccess (db, { write = false, userTrust } = {}) {
  const classes = await readRosterClasses(db)
  const deactivated = deactivatedTeacherIds(await readTeacherProfiles(db), userTrust)
  const { teachersByClassId, declaredByClassId, deactivatedClassIds } = classDeliveryIndex(classes, deactivated)

  const { rows: responses, scanned } = await readResponses(db)
  const drifted = []
  let stampable = 0
  let written = 0
  let teacherless = 0
  let revoked = 0
  const toWrite = [] // see reconcile.js reconcileGroup: removals rebuild the teacher's tablet, bump first

  for (const doc of responses) {
    stampable++
    const classId = classIdOf(doc)
    const teachers = teachersByClassId.get(classId) || []
    if (!teachers.length) {
      const declared = declaredByClassId.get(classId)
      // Missing information (class unseen or never named a teacher): leave untouched, never write empty.
      if (!declared || !declared.length) { teacherless++; continue }
      // An answer: named teachers no longer deliver; fall through and write the empty list (revocation).
      revoked++
    }
    const computed = normalize(teachers)
    const comparison = compareAccessUserIds(doc.accessUserIds, computed)
    if (!comparison.drifted) continue

    drifted.push({
      _id: doc._id,
      type: doc.type,
      classId,
      deactivatedClass: deactivatedClassIds.has(classId) || undefined,
      stored: Array.isArray(doc.accessUserIds) ? doc.accessUserIds : [],
      computed,
      missing: comparison.missing,
      extra: comparison.extra
    })

    // Patch the one field; the response carries scores and metadata the rest of the app depends on.
    toWrite.push(Object.assign({}, doc, { accessUserIds: computed }))
  }

  if (write && toWrite.length) {
    await noteAccessRemoved(db, drifted)
    for (const doc of toWrite) { await db.put(doc); written++ }
  }

  return { scanned, stampable, drifted, written, teacherless, revoked }
}

/**
 * Eval log (`student-log`) reconciler, separate from `isStampable`: a row goes to the teachers of both the
 * source and the destination class, and it is additive only (never removes a teacher from history).
 * The destination is resolved from `destinationCurriculumId` against the child's own enrolments, no fold math.
 */

/** Read one input value by name from a flat response row (`items[0].inputs`), or undefined. */
function inputValue (doc, name) {
  for (const item of (doc.items || [])) {
    for (const input of (item.inputs || [])) {
      if (input && input.name === name) return input.value
    }
  }
  return undefined
}

/**
 * The curriculum form ids a class is bound to (checked `curriculum` options plus a top-level array).
 * A destination may be stored as a group-node id or a curriculum form id, so classes are indexed by both.
 */
function curriculumFormsOf (classDoc) {
  const out = []
  for (const item of (classDoc.items || [])) {
    for (const input of (item.inputs || [])) {
      if (input && input.name === 'curriculum' && Array.isArray(input.value)) {
        for (const opt of input.value) { if (opt && opt.name) out.push(String(opt.name)) }
      }
    }
  }
  if (Array.isArray(classDoc.curriculum)) {
    for (const opt of classDoc.curriculum) { if (opt && opt.name) out.push(String(opt.name)) }
  }
  return out
}

/** Whether a document is an eval-log row. */
function isStudentLog (doc) {
  if (!doc || doc.collection !== 'TangyFormResponse' || archivedResponse(doc)) return false
  return (doc.form && doc.form.id === 'student-log') || doc.type === 'student-log'
}

/**
 * Read every eval-log row in a group, filtered per page so only matches are held.
 */
async function readStudentLogs (db) {
  const rows = []
  await findAll(db, { collection: 'TangyFormResponse' }, {
    onPage: docs => { for (const doc of docs) if (isStudentLog(doc)) rows.push(doc) }
  })
  return rows
}

/**
 * Recompute `accessUserIds` on every eval-log row in one group, additively (see the header above).
 *
 * @param {object} db - a group database
 * @param {object} [options]
 * @param {boolean} [options.write=false] - false reports drift and writes nothing
 * @returns {Promise<{scanned:number, stampable:number, drifted:Array, written:number, teacherless:number}>}
 */
async function reconcileStudentLogAccess (db, { write = false, userTrust } = {}) {
  const classes = await readRosterClasses(db)
  const cores = await readStudentCores(db)
  const deactivated = deactivatedTeacherIds(await readTeacherProfiles(db), userTrust)

  // Additive only: a deactivated class or teacher is not newly granted access; stamped history is never withdrawn.
  const { teachersByClassId } = classDeliveryIndex(classes, deactivated)
  // Classes each student is enrolled in, so the destination resolves to a class she actually holds.
  const enrolmentByStudent = new Map()
  for (const core of cores) enrolmentByStudent.set(core._id, enrolmentsOf(core))
  // Group node -> classes bound to it.
  const classIdsByGroupNode = new Map()
  // Curriculum form id -> classes; a destination may be recorded as either a form id or a group-node id.
  const classIdsByCurriculumForm = new Map()
  for (const classDoc of classes) {
    const nodes = []
    if (classDoc.groupNodeId) nodes.push(String(classDoc.groupNodeId))
    for (const g of (classDoc.groupNodeIds || [])) nodes.push(String(g))
    for (const node of nodes) {
      if (!classIdsByGroupNode.has(node)) classIdsByGroupNode.set(node, [])
      classIdsByGroupNode.get(node).push(classDoc._id)
    }
    for (const form of curriculumFormsOf(classDoc)) {
      if (!classIdsByCurriculumForm.has(form)) classIdsByCurriculumForm.set(form, [])
      classIdsByCurriculumForm.get(form).push(classDoc._id)
    }
  }

  const logs = await readStudentLogs(db)
  const drifted = []
  let stampable = 0
  let written = 0
  let teacherless = 0

  for (const doc of logs) {
    const sourceClassId = doc.classId ? String(doc.classId) : ''
    if (!sourceClassId) continue
    stampable++

    // Source teachers, always. Destination teachers when the row named a group the child is enrolled in.
    const teachers = [...(teachersByClassId.get(sourceClassId) || [])]
    const destGroup = inputValue(doc, 'destinationCurriculumId')
    if (destGroup) {
      const enrol = enrolmentByStudent.get(doc.studentId) || []
      // The destination may be a group-node id OR a curriculum form id — try both indexes.
      const candidates = [
        ...(classIdsByGroupNode.get(String(destGroup)) || []),
        ...(classIdsByCurriculumForm.get(String(destGroup)) || [])
      ]
      const destClassId = candidates.find(id => enrol.includes(id))
      if (destClassId) {
        for (const t of (teachersByClassId.get(destClassId) || [])) if (!teachers.includes(t)) teachers.push(t)
      }
    }
    if (!teachers.length) { teacherless++; continue } // never write empty over a stamped row

    // Additive: the union of what is stored and what we resolved. Nothing is ever removed.
    const stored = Array.isArray(doc.accessUserIds) ? doc.accessUserIds : []
    const computed = normalize([...stored, ...teachers])
    const comparison = compareAccessUserIds(stored, computed)
    if (!comparison.drifted) continue // computed always ⊇ stored, so this fires only when there is an add

    drifted.push({
      _id: doc._id,
      classId: sourceClassId,
      stored,
      computed,
      added: comparison.missing
    })

    if (write) {
      await db.put(Object.assign({}, doc, { accessUserIds: computed }))
      written++
    }
  }

  return { scanned: logs.length, stampable, drifted, written, teacherless }
}

/** A placement row: an append-only record that a child was placed into a group. */
function isPlacementLog (doc) {
  return doc.type === 'placement-log' || String(doc._id || '').startsWith('placement-log_')
}

/** How many rows one page of the prefix scan carries. Same 200 the import chunks its writes at. */
const PLACEMENT_PAGE_SIZE = 200

/**
 * Every placement row, read through the `placement-log_` id range in pages (the primary source).
 * Do not shard by location: import-seeded rows carry no `location` and would vanish from the sweep.
 */
async function readPlacementLogsByPrefix (db) {
  const out = []
  let startkey = 'placement-log_'
  const endkey = 'placement-log_￰'
  for (;;) {
    const page = await db.allDocs({ include_docs: true, startkey, endkey, limit: PLACEMENT_PAGE_SIZE })
    const rows = page.rows || []
    for (const row of rows) { if (row.doc) out.push(row.doc) }
    if (rows.length < PLACEMENT_PAGE_SIZE) break
    // The lowest code point sorts after the id itself and before any longer id, so the next page resumes without
    // re-reading the last row and without skipping one.
    startkey = String(rows[rows.length - 1].id || (rows[rows.length - 1].doc || {})._id) + ' '
  }
  return out
}

async function readPlacementLogs (db) {
  const byId = new Map()
  for (const doc of await readPlacementLogsByPrefix(db)) { byId.set(doc._id, doc) }

  // Secondary source: rows typed 'placement-log' whose id lacks the prefix (a paged whole-group scan).
  // Not caught: a failed scan read as "no such rows" would report the step done with rows unstamped.
  const responses = []
  await findAll(db, { collection: 'TangyFormResponse' }, {
    onPage: docs => { for (const doc of docs) if (isPlacementLog(doc)) responses.push(doc) }
  })
  for (const doc of responses) { if (!byId.has(doc._id)) { byId.set(doc._id, doc) } }

  return Array.from(byId.values())
}

/**
 * Recompute `accessUserIds` on every placement row: the union of what is stored and the child's core list
 * (never re-derived from classes, never a subtraction). An unknown core leaves the row untouched and counted.
 */
async function reconcilePlacementLogAccess (db, { write = false } = {}) {
  const cores = await readStudentCores(db)
  const accessByStudent = new Map()
  for (const core of cores) {
    accessByStudent.set(core._id, Array.isArray(core.accessUserIds) ? core.accessUserIds : [])
  }

  const rows = await readPlacementLogs(db)
  const drifted = []
  let stampable = 0
  let written = 0
  let unknownStudent = 0
  let conflicts = 0
  let failed = 0
  let firstFailure = null

  for (const doc of rows) {
    const studentId = doc.studentId ? String(doc.studentId) : String(inputValue(doc, 'studentId') || '')
    if (!studentId) { unknownStudent++; continue }
    const fromCore = accessByStudent.get(studentId)
    if (!fromCore || !fromCore.length) { unknownStudent++; continue }
    stampable++

    const stored = Array.isArray(doc.accessUserIds) ? doc.accessUserIds : []
    const computed = normalize([...stored, ...fromCore])
    const comparison = compareAccessUserIds(stored, computed)
    if (!comparison.drifted) continue

    drifted.push({ _id: doc._id, studentId, stored, computed, added: comparison.missing })
    if (write) {
      try {
        await db.put(Object.assign({}, doc, { accessUserIds: computed }))
        written++
      } catch (error) {
        // One row's 409 must not cost the rows after it: count it and carry on (next sync stamps it).
        // Any other failure is counted failed and thrown after the pass.
        if (isConflict(error)) { conflicts++ } else { failed++; firstFailure = firstFailure || error }
      }
    }
  }

  const summary = { scanned: rows.length, stampable, drifted, written, unknownStudent, conflicts, failed }
  if (failed) {
    throw Object.assign(new Error(`placement-log access: ${failed} of ${drifted.length} write(s) failed: ${firstFailure.message || firstFailure}`), { summary })
  }
  return summary
}

module.exports = {
  reconcileResponseAccess,
  reconcileStudentLogAccess,
  reconcilePlacementLogAccess,
  readResponses,
  readStudentLogs,
  isStampable,
  isStudentLog,
  inputValue,
  classIdOf,
  REGISTER_TYPES
}
