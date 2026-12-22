/**
 * `GET /roster/periods` (read-only): school years and terms with class, child and teacher counts.
 * A period groups class docs by `schoolYear` and `term`; `endDate` is data, never a clock trigger.
 */

const { declaredEnrolmentsOf } = require('./classes')
const { readStudentCores, readRosterClasses } = require('./roster-repository')

/** The bucket for classes that name neither a year nor a term. Surfaced, never silently dropped. */
const UNIDENTIFIED = 'unidentified'

function normalise (value) {
  return String(value === undefined || value === null ? '' : value).trim()
}

/**
 * The period a class belongs to, as `<year>-<term>`; `null` when it names neither. Such a class
 * is collected under an unidentified period, never dropped.
 */
function periodKeyOf (klass) {
  const year = normalise(klass && klass.schoolYear)
  const term = normalise(klass && klass.term)
  if (year === '' && term === '') return null
  return `${year}-${term}`
}

/**
 * Every period the group holds classes for, with counts of distinct children and teachers.
 *
 * @param {object} db  a group database handle (`find`)
 * @returns {Promise<{periods: object[], counts: object}>}
 */
async function buildPeriods (db) {
  const classes = await readRosterClasses(db)
  const cores = await readStudentCores(db)

  // Which period each class sits in, so a child's enrolment can be attributed without re-scanning.
  const periodByClassId = new Map()
  const buckets = new Map()

  const bucketFor = key => {
    if (!buckets.has(key)) {
      buckets.set(key, {
        classIds: new Set(),
        closedClassIds: new Set(),
        teacherProfileIds: new Set(),
        schools: new Set(),
        studentIds: new Set()
      })
    }
    return buckets.get(key)
  }

  for (const klass of classes) {
    const key = periodKeyOf(klass)
    const bucket = bucketFor(key === null ? UNIDENTIFIED : key)
    bucket.classIds.add(klass._id)
    // A closed class is still a class of this period -- it is counted, not hidden. The screen needs to show
    // that a period has been closed (and how completely), because a period that vanished on close would
    // leave an admin with no way to see what they did or to reopen it.
    if (klass.closed === true) bucket.closedClassIds.add(klass._id)
    periodByClassId.set(klass._id, key === null ? UNIDENTIFIED : key)
    for (const profileId of (Array.isArray(klass.teacherProfileIds) ? klass.teacherProfileIds : [])) {
      if (normalise(profileId) !== '') bucket.teacherProfileIds.add(profileId)
    }
    const schoolId = (klass.location || {}).School || klass.schoolCode
    if (normalise(schoolId) !== '') bucket.schools.add(schoolId)
  }

  // A child counts towards every period she is enrolled in, and towards none if she is enrolled in nothing.
  // `declaredEnrolmentsOf` returns null when the student form does not express enrolment at all -- that is not an
  // empty enrolment, so it must not be read as one.
  let childrenInNoClass = 0
  let orphanEnrolments = 0
  for (const core of cores) {
    const enrolments = declaredEnrolmentsOf(core)
    if (enrolments === null) continue
    if (enrolments.length === 0) {
      childrenInNoClass++
      continue
    }
    for (const classId of enrolments) {
      const key = periodByClassId.get(classId)
      if (key === undefined) {
        // Enrolment naming a class that no longer exists. Counted, never attributed to a period: guessing
        // which period a missing class belonged to would put a child in a bucket she may not be in.
        orphanEnrolments++
        continue
      }
      bucketFor(key).studentIds.add(core._id)
    }
  }

  const periods = [...buckets.entries()]
    .map(([key, bucket]) => {
      const [year, term] = key === UNIDENTIFIED ? [undefined, undefined] : splitKey(key)
      return {
        period: key,
        year,
        term,
        unidentified: key === UNIDENTIFIED || undefined,
        classes: bucket.classIds.size,
        closedClasses: bucket.closedClassIds.size,
        // `closed` only when EVERY class in the period is closed. A partly-closed period is the state a
        // failed or interrupted close leaves behind, and it must not read as done.
        closed: bucket.closedClassIds.size > 0 && bucket.closedClassIds.size === bucket.classIds.size,
        students: bucket.studentIds.size,
        teachers: bucket.teacherProfileIds.size,
        schools: bucket.schools.size
      }
    })
    .sort(comparePeriods)

  return {
    periods,
    counts: {
      periods: periods.length,
      classes: classes.length,
      // Distinct across the group: a child in two periods is one child here, so this is NOT the sum of the
      // per-period figures and is not expected to be.
      students: new Set(
        [...buckets.values()].flatMap(bucket => [...bucket.studentIds])
      ).size,
      teachers: new Set(
        [...buckets.values()].flatMap(bucket => [...bucket.teacherProfileIds])
      ).size,
      childrenInNoClass,
      orphanEnrolments
    }
  }
}

function splitKey (key) {
  const index = key.indexOf('-')
  if (index === -1) return [key, '']
  return [key.slice(0, index), key.slice(index + 1)]
}

/**
 * Newest period first, with the unidentified bucket pinned last.
 *
 * Year and term are compared NUMERICALLY when both sides are numeric, so `2026-10` sorts after `2026-9`
 * rather than before it as a string compare would have them.
 */
function comparePeriods (a, b) {
  if (a.period === UNIDENTIFIED) return 1
  if (b.period === UNIDENTIFIED) return -1
  const byYear = compareComponent(a.year, b.year)
  if (byYear !== 0) return byYear
  return compareComponent(a.term, b.term)
}

function compareComponent (a, b) {
  const left = normalise(a)
  const right = normalise(b)
  const leftNumber = Number(left)
  const rightNumber = Number(right)
  if (left !== '' && right !== '' && Number.isFinite(leftNumber) && Number.isFinite(rightNumber)) {
    return rightNumber - leftNumber
  }
  return right.localeCompare(left)
}

module.exports = { buildPeriods, periodKeyOf, UNIDENTIFIED }
