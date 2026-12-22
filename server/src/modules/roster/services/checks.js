/**
 * The roster checks registry behind `GET /roster/checks` (docs/roster/06-CHECKS.md): delivery, coverage,
 * duplicates and integrity groups. Each check is a pure function over docs loaded once; read-only, never writes.
 * Delivery checks reuse the reconcilers' own drift checks so they cannot agree with a broken reconciler.
 */

const { eachInput } = require('./student-core')
const { declaredEnrolmentsOf } = require('./classes')
const { accessIdsDriftCheck } = require('../../../access-user-ids/reconcile')
const { placementDriftCheck } = require('./placement')
const { reconcilePlacementLogAccess } = require('../../../access-user-ids/reconcile-responses')
const { readStudentCores, readRosterClasses, readTeacherProfiles } = require('./roster-repository')

/** How many offending items travel in a check's `findings`. The `count` is always exact. */
const MAX_FINDINGS = 100

function normalise (value) {
  return String(value === undefined || value === null ? '' : value).trim()
}

/** A finished check, in the one shape the registry and the add-on both read. */
function finding (code, group, severity, items, extra = {}) {
  return Object.assign({
    code,
    group,
    severity,
    ok: items.length === 0,
    count: items.length,
    findings: items.slice(0, MAX_FINDINGS)
  }, extra)
}

/** The curricula a class binds, read from the form's own `curriculum` checkbox input. */
function classCurriculum (klass) {
  const entry = eachInput(klass).find(({ input }) => input.name === 'curriculum')
  const value = entry && entry.input.value
  if (Array.isArray(value)) return value.filter(id => normalise(id) !== '')
  return normalise(value) === '' ? [] : [String(value)]
}

function displayName (core) {
  const byName = new Map(eachInput(core).map(({ input }) => [input.name, input.value]))
  return normalise(byName.get('student_name')) ||
    [byName.get('first_name'), byName.get('last_name')].map(normalise).filter(Boolean).join(' ') ||
    undefined
}

// --- coverage -------------------------------------------------------------------------------------------

/** A class nobody is enrolled in -- a register a teacher opens to an empty screen (standing SET_HAS_NO_CHILDREN). */
function classHasNoChildren (classes, enrolledClassIds) {
  const items = classes
    .filter(klass => !enrolledClassIds.has(klass._id))
    .map(klass => ({ _id: klass._id, classKey: klass.rosterClassKey, schoolCode: klass.schoolCode, year: klass.schoolYear }))
  return finding('CLASS_HAS_NO_CHILDREN', 'coverage', 'warning', items)
}

/** A class with nobody assigned to teach it -- it reaches no device, so its children reach nobody. */
function classHasNoTeacher (classes) {
  const items = classes
    .filter(klass => !(Array.isArray(klass.teacherProfileIds) && klass.teacherProfileIds.length))
    .map(klass => ({ _id: klass._id, classKey: klass.rosterClassKey, schoolCode: klass.schoolCode }))
  return finding('CLASS_HAS_NO_TEACHER', 'coverage', 'warning', items)
}

/**
 * A child enrolled in nothing. Cores whose form has no `classId` input at all are excluded: they express
 * enrolment some other way, and reporting them would be one finding per child on every such deployment.
 */
function studentInNoClass (cores) {
  const items = cores
    .filter(core => {
      const enrolments = declaredEnrolmentsOf(core)
      return enrolments !== null && enrolments.length === 0
    })
    .map(core => ({ _id: core._id, sisId: core.sisId, name: displayName(core) }))
  return finding('STUDENT_IN_NO_CLASS', 'coverage', 'warning', items)
}

// --- duplicates -----------------------------------------------------------------------------------------

/** Two identity cores sharing one sisId -- the unfixable case, because merging means re-attributing records. */
function duplicateSisId (cores) {
  const byId = new Map()
  for (const core of cores) {
    const sisId = normalise(core.sisId)
    if (!sisId) continue
    if (!byId.has(sisId)) byId.set(sisId, [])
    byId.get(sisId).push(core._id)
  }
  const items = [...byId.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([sisId, ids]) => ({ sisId, ids }))
  return finding('DUPLICATE_SISID', 'duplicates', 'blocking', items)
}

/** Two class documents sharing one class key -- one register that two half-synced imports each created. */
function duplicateClassKey (classes) {
  const byKey = new Map()
  for (const klass of classes) {
    const key = normalise(klass.rosterClassKey)
    if (!key) continue
    if (!byKey.has(key)) byKey.set(key, [])
    byKey.get(key).push(klass._id)
  }
  const items = [...byKey.entries()]
    .filter(([, ids]) => ids.length > 1)
    .map(([classKey, ids]) => ({ classKey, ids }))
  return finding('DUPLICATE_CLASS_KEY', 'duplicates', 'blocking', items)
}

// --- integrity ------------------------------------------------------------------------------------------

/** A child enrolled in a classId that no class document holds -- her class was deleted out from under her. */
function orphanEnrolment (cores, classIds) {
  const items = []
  for (const core of cores) {
    const enrolments = declaredEnrolmentsOf(core)
    if (!enrolments) continue
    const missing = enrolments.filter(id => !classIds.has(id))
    if (missing.length) items.push({ _id: core._id, sisId: core.sisId, missing })
  }
  return finding('ORPHAN_ENROLMENT', 'integrity', 'blocking', items)
}

/** A class binding no curriculum -- it assesses nothing, and no report built on it can say what it covers. */
function classNoCurriculum (classes) {
  const items = classes
    .filter(klass => classCurriculum(klass).length === 0)
    .map(klass => ({ _id: klass._id, classKey: klass.rosterClassKey, schoolCode: klass.schoolCode }))
  return finding('CLASS_NO_CURRICULUM', 'integrity', 'warning', items)
}

// --- delivery (reuse the drift checks, normalised into the registry shape) -------------------------------

function normaliseAccess (raw) {
  return {
    code: 'ACCESS_IDS_DRIFT',
    group: 'delivery',
    severity: 'blocking',
    ok: raw.ok,
    count: raw.count,
    findings: (raw.findings || []).slice(0, MAX_FINDINGS),
    unknownStudents: raw.unknownStudents
  }
}

function normalisePlacement (raw) {
  return {
    code: 'PLACEMENT_DRIFT',
    group: 'delivery',
    severity: 'blocking',
    ok: raw.ok,
    count: (raw.drifted || []).length,
    findings: (raw.drifted || []).slice(0, MAX_FINDINGS),
    unknownStudents: raw.unknownStudents
  }
}

/**
 * A placement row that does not reach everyone who can see the child it moves (a delivery check,
 * distinct from PLACEMENT_DRIFT, which compares the folded group against the stored `classId`).
 */
async function placementAccessDrift (db) {
  const raw = await reconcilePlacementLogAccess(db, { write: false })
  return {
    code: 'PLACEMENT_ACCESS_DRIFT',
    group: 'delivery',
    severity: 'blocking',
    ok: raw.drifted.length === 0,
    count: raw.drifted.length,
    findings: raw.drifted.slice(0, MAX_FINDINGS),
    unknownStudents: raw.unknownStudent
  }
}

/**
 * Run the whole registry, loading cores and classes once. Without `loadDefinitions` and `curriculumList`
 * the delivery checks are reported `skipped: true`; the other checks always run.
 */
async function runChecks (db, { loadDefinitions, curriculumList, userTrust } = {}) {
  const cores = await readStudentCores(db)
  const classes = await readRosterClasses(db)

  const classIds = new Set(classes.map(klass => klass._id))
  const enrolledClassIds = new Set()
  for (const core of cores) {
    for (const id of (declaredEnrolmentsOf(core) || [])) enrolledClassIds.add(id)
  }

  const checks = [
    classHasNoChildren(classes, enrolledClassIds),
    classHasNoTeacher(classes),
    studentInNoClass(cores),
    duplicateSisId(cores),
    duplicateClassKey(classes),
    orphanEnrolment(cores, classIds),
    classNoCurriculum(classes)
  ]

  // Delivery of the placement ROWS themselves. Needs neither the definitions nor the curriculum list,
  // so unlike the two below it always runs.
  try {
    checks.push(await placementAccessDrift(db))
  } catch (error) {
    checks.push({ code: 'PLACEMENT_ACCESS_DRIFT', group: 'delivery', severity: 'blocking', skipped: true, message: error.message })
  }

  // Delivery checks recompute the union / placement from the same code that fixes them. They are optional
  // inputs, so a missing one is reported as skipped rather than failing the monitor.
  if (loadDefinitions) {
    try {
      checks.unshift(normaliseAccess(await accessIdsDriftCheck(db, { loadDefinitions, userTrust })))
    } catch (error) {
      checks.unshift({ code: 'ACCESS_IDS_DRIFT', group: 'delivery', severity: 'blocking', skipped: true, message: error.message })
    }
    try {
      checks.splice(1, 0, normalisePlacement(await placementDriftCheck(db, { curriculumList })))
    } catch (error) {
      checks.splice(1, 0, { code: 'PLACEMENT_DRIFT', group: 'delivery', severity: 'blocking', skipped: true, message: error.message })
    }
  }

  const active = checks.filter(check => !check.skipped)
  const groups = {}
  for (const check of checks) {
    const bucket = groups[check.group] || (groups[check.group] = { ok: true, checks: 0, findings: 0 })
    bucket.checks++
    if (check.skipped) continue
    bucket.findings += check.count || 0
    if (!check.ok) bucket.ok = false
  }

  return {
    // Sound only when nothing BLOCKING is failing. A warning-level finding (an empty class an operator is
    // filling next week) does not make the roster unsound, so it does not flip `ok` -- it is surfaced, not
    // enforced.
    ok: active.every(check => check.ok || check.severity !== 'blocking'),
    counts: { cores: cores.length, classes: classes.length },
    groups,
    checks
  }
}

module.exports = {
  runChecks,
  MAX_FINDINGS,
  // Exported for direct unit testing -- each is a pure function of already-loaded docs.
  classHasNoChildren,
  classHasNoTeacher,
  studentInNoClass,
  duplicateSisId,
  duplicateClassKey,
  orphanEnrolment,
  classNoCurriculum,
  classCurriculum
}
