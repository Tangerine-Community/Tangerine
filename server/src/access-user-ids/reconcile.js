/**
 * The `accessUserIds` reconciler: server-authoritative recompute plus the drift check. Core server.
 * Reads every case in one pass (a partial input looks authoritative but strands colleagues).
 * Report-only by default; the same traversal serves the drift check and the apply.
 */

const { accessUserIdsByStudent, compareAccessUserIds, normalize, isArchived } = require('./index')

// ONE paged read for every roster-shaped query; it also registers the `pouchdb-find` plugin, which
// `server/src/db.js` does not -- see the header there for why that difference bites only off-request.
const { findAll } = require('./paged-find')
const { noteAccessRemoved } = require('./access-revision')

/** Read every case in a group. */
async function readCases (db) {
  return findAll(db, { type: 'case' })
}

/**
 * Read every student core, keyed on `rosterStudentCore: true`, not a form id (form ids vary per deployment).
 */
async function readStudentCores (db) {
  return findAll(db, { rosterStudentCore: true })
}

/**
 * Read every roster class, keyed on `rosterClass`, not a form id.
 * Second source of the union besides cases; reading only cases left class-based deployments with empty lists.
 */
async function readRosterClasses (db) {
  return findAll(db, { rosterClass: true })
}

/** Every `classId` a core holds, always as an array. A student's enrolment may be one class or many. */
function enrolmentsOf (core) {
  for (const item of (core.items || [])) {
    for (const input of (item.inputs || [])) {
      if (input.name !== 'classId') continue
      const value = input.value
      if (Array.isArray(value)) return value.filter(id => id)
      return value ? [String(value)] : []
    }
  }
  return []
}

/**
 * Read every roster teacher profile.
 * Needed because a deactivated teacher is invisible from the class alone (`teacherProfileIds`).
 */
async function readTeacherProfiles (db) {
  return findAll(db, { rosterTeacher: true })
}

/**
 * Who is NOT listed in `accessUserIds`: an allowlist, a profile is listed only when trusted and not archived.
 * Trust comes only from the server-only `user-trust:<id>` doc (via `userTrust`, required).
 * `has(id)` = left off (recomputes); `revocable` = archived or blocked, stripped by the subtraction pass.
 *
 * @param {object[]} profiles - the group's roster teacher profiles
 * @param {{trusted:Set<string>, blocked:Set<string>, stated:Set<string>}} userTrust - from `readUserTrustSets`
 * @returns {{has:(id:string)=>boolean, revocable:Set<string>, size:number}} `size` = profiles left off
 */
function deactivatedTeacherIds (profiles, userTrust) {
  const isSetLike = (value) => !!value && typeof value.has === 'function'
  if (!userTrust || !isSetLike(userTrust.trusted) || !isSetLike(userTrust.stated) || !(userTrust.blocked instanceof Set)) {
    throw new TypeError('deactivatedTeacherIds: userTrust ({trusted, blocked, stated} from readUserTrustSets) is required -- ' +
      'without it nobody can be listed, and guessing either way is wrong')
  }
  const archived = new Set()
  for (const doc of profiles) {
    if (doc && isArchived(doc)) archived.add(doc._id)
  }
  const revocable = new Set([...archived, ...userTrust.blocked])
  const has = (id) => revocable.has(id) || !userTrust.trusted.has(id)
  return { has, revocable, size: profiles.filter(doc => doc && has(doc._id)).length }
}

/**
 * Which classes still deliver, and to whom: the one definition of class liveness, shared by every reconciler.
 * A `closed` or archived class stops contributing teachers; deactivated teachers are filtered, never removed from the class doc.
 * `declaredByClassId` keeps the pre-filter list to tell unknown, empty, and all-deactivated classes apart.
 */
function classDeliveryIndex (classes, deactivatedTeachers) {
  const teachersByClassId = new Map()
  const declaredByClassId = new Map()
  const deactivatedClassIds = new Set()
  for (const classDoc of classes) {
    const declared = Array.isArray(classDoc.teacherProfileIds) ? classDoc.teacherProfileIds : []
    declaredByClassId.set(classDoc._id, declared)
    if (classDoc.closed === true || isArchived(classDoc)) {
      deactivatedClassIds.add(classDoc._id)
      continue
    }
    teachersByClassId.set(classDoc._id, declared.filter(id => !deactivatedTeachers.has(id)))
  }
  return { teachersByClassId, declaredByClassId, deactivatedClassIds }
}

/**
 * The union each student earns through her classes (joined student to class: a child names her classes).
 * A child in two subjects collects the teachers of both.
 */
function accessUserIdsByStudentFromClasses (classes, cores, deactivatedTeachers) {
  const { teachersByClassId } = classDeliveryIndex(classes, deactivatedTeachers)

  const collected = new Map()
  for (const core of cores) {
    // Every core gets an entry, even an unenrolled one, so that a child who has LEFT every class is
    // recomputed to an empty union rather than skipped and left holding her old teachers.
    const ids = []
    // An archived child is never recomputed: `reconcileGroup` skips her and she keeps the list she had
    // (owner, 2026-11-13). This entry is only the class half of her union, so it stays empty.
    if (isArchived(core)) { collected.set(core._id, ids); continue }
    for (const classId of enrolmentsOf(core)) {
      for (const teacherId of (teachersByClassId.get(classId) || [])) {
        if (!ids.includes(teacherId)) ids.push(teacherId)
      }
    }
    collected.set(core._id, ids)
  }
  return collected
}

/**
 * Case definitions for a group, keyed by id (group content, so the caller supplies the loader).
 *
 * @param {() => Promise<object[]>} loadDefinitions
 */
async function definitionsById (loadDefinitions) {
  const definitions = (await loadDefinitions()) || []
  return new Map(definitions.filter(d => d && d.id).map(d => [d.id, d]))
}

/**
 * Recompute every student core's `accessUserIds` for one group.
 *
 * @param {object} db - a group database
 * @param {object} options
 * @param {() => Promise<object[]>} options.loadDefinitions - returns the group's case definitions
 * @param {boolean} [options.write=false] - false reports drift and writes nothing (`ACCESS_IDS_DRIFT`)
 * @param {object} options.userTrust - the trust sets from `readUserTrustSets`; see `deactivatedTeacherIds`
 * @returns {Promise<{checked: number, drifted: Array, written: number, unknownStudents: string[]}>}
 */
async function reconcileGroup (db, { loadDefinitions, write = false, userTrust } = {}) {
  // First, before any read: a pass that cannot know who is trusted writes nothing.
  const deactivatedTeachers = deactivatedTeacherIds(await readTeacherProfiles(db), userTrust)
  const definitions = await definitionsById(loadDefinitions)
  const cases = await readCases(db)
  const cores = await readStudentCores(db)
  const classes = await readRosterClasses(db)

  // Cases and roster classes are merged, not chosen between. The union is rebuilt in full each pass,
  // never subtracted from, which is what makes re-running safe.
  const fromCases = accessUserIdsByStudent(cases, definitions)
  const fromClasses = accessUserIdsByStudentFromClasses(classes, cores, deactivatedTeachers)
  const unionByStudent = new Map()
  for (const key of new Set([...fromCases.keys(), ...fromClasses.keys()])) {
    // The trust rule is about the PERSON, whichever source named her: a case participant who is not
    // trusted is left off exactly as a class teacher is.
    const union = [...(fromCases.get(key) || []), ...(fromClasses.get(key) || [])]
    unionByStudent.set(key, normalize(union.filter(id => !deactivatedTeachers.has(id))))
  }

  const drifted = []
  let written = 0
  const toWrite = []

  for (const core of cores) {
    // An archived child keeps her list frozen (no recompute) so the archived revision reaches the tablets holding her.
    // Un-archiving clears the flag and the next pass recomputes her.
    if (isArchived(core)) continue
    // A core enrolled in nothing gets an empty union, NOT a pass. Skipping it would preserve whatever it
    // last held, which is how a transferred student keeps arriving on her old teacher's tablet.
    const computed = unionByStudent.get(core._id) || []
    const comparison = compareAccessUserIds(core.accessUserIds, computed)
    if (!comparison.drifted) continue

    drifted.push({
      _id: core._id,
      sisId: core.sisId,
      stored: Array.isArray(core.accessUserIds) ? core.accessUserIds : [],
      computed,
      missing: comparison.missing,
      extra: comparison.extra
    })

    toWrite.push(Object.assign({}, core, { accessUserIds: computed }))
  }

  if (write && toWrite.length) {
  // Bump first: a failed bump throws before any list is written, so the next pass retries both.
    await noteAccessRemoved(db, drifted)
    // Patch the one field. Replacing the document would discard whatever else it carries, and a core is
    // written by the import while its annex and its records point at this `_rev` lineage.
    for (const doc of toWrite) { await db.put(doc); written++ }
  }

  // Enrolments naming a core that does not exist. Not fatal -- the union for the students who DO exist is
  // still correct -- but it means a case points at nothing, so it is reported rather than swallowed.
  const coreIds = new Set(cores.map(core => core._id))
  const unknownStudents = [...unionByStudent.keys()].filter(id => !coreIds.has(id)).sort()

  // `classes` and `deactivatedTeachers` are reported so an empty or narrowed union has a visible reason.
  return { checked: cores.length, cases: cases.length, classes: classes.length, deactivatedTeachers: deactivatedTeachers.size, drifted, written, unknownStudents }
}

/**
 * Recompute every roster class's own `accessUserIds` for one group, using `classDeliveryIndex`.
 * A `closed` class computes to an empty list; an archived class is skipped and keeps its list frozen.
 * `teacherProfileIds` is never touched; a full recompute heals the additive drift the class import leaves.
 *
 * @param {object} db - a group database
 * @param {object} [options]
 * @param {boolean} [options.write=false] - false reports drift and writes nothing
 * @param {object} options.userTrust - the trust sets from `readUserTrustSets`; see `deactivatedTeacherIds`
 */
async function reconcileClassAccess (db, { write = false, userTrust } = {}) {
  const deactivatedTeachers = deactivatedTeacherIds(await readTeacherProfiles(db), userTrust)
  const classes = await readRosterClasses(db)
  const { teachersByClassId } = classDeliveryIndex(classes, deactivatedTeachers)

  const drifted = []
  let written = 0
  const toWrite = [] // see reconcileGroup

  for (const classDoc of classes) {
    // An archived class keeps its list, frozen -- see the header. Un-archiving recomputes it.
    if (isArchived(classDoc)) continue
    // Absent from the index now means closed, which is an EMPTY list rather than a skip -- the same reason
    // a core enrolled in nothing is recomputed to empty instead of being passed over.
    const computed = normalize(teachersByClassId.get(classDoc._id) || [])
    const comparison = compareAccessUserIds(classDoc.accessUserIds, computed)
    if (!comparison.drifted) continue

    drifted.push({
      _id: classDoc._id,
      stored: Array.isArray(classDoc.accessUserIds) ? classDoc.accessUserIds : [],
      computed,
      missing: comparison.missing,
      extra: comparison.extra
    })

    // Patch the one field, for the same reason the cores are patched: the class carries the roster's
    // own fields and its `_rev` lineage is what the enrolments point at.
    toWrite.push(Object.assign({}, classDoc, { accessUserIds: computed }))
  }

  if (write && toWrite.length) {
    await noteAccessRemoved(db, drifted) // bump first -- see reconcileGroup
    for (const doc of toWrite) { await db.put(doc); written++ }
  }

  return { checked: classes.length, deactivatedTeachers: deactivatedTeachers.size, drifted, written }
}

/**
 * `ACCESS_IDS_DRIFT` in the shape the checks registry consumes.
 *
 * Blocking: a drifted array means the reconciler has not run, or ran against a partial view of the cases.
 * Either way the delivery guarantee is void and no further import should be trusted on top of it.
 */
async function accessIdsDriftCheck (db, { loadDefinitions, userTrust } = {}) {
  // The SAME inputs the apply gets, the trust sets included. A check computed from a different view than
  // the fix is a check that reports drift the fix then "introduces".
  const result = await reconcileGroup(db, { loadDefinitions, write: false, userTrust })
  return {
    code: 'ACCESS_IDS_DRIFT',
    severity: 'blocking',
    ok: result.drifted.length === 0,
    checked: result.checked,
    cases: result.cases,
    count: result.drifted.length,
    findings: result.drifted,
    unknownStudents: result.unknownStudents
  }
}

module.exports = {
  reconcileGroup,
  reconcileClassAccess,
  classDeliveryIndex,
  readTeacherProfiles,
  deactivatedTeacherIds,
  accessIdsDriftCheck,
  readCases,
  readStudentCores,
  readRosterClasses,
  accessUserIdsByStudentFromClasses,
  enrolmentsOf,
  definitionsById
}
