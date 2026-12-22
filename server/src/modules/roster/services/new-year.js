/**
 * New Year: what a year-rollover Classes import (`placedPolicy: 'newyear'`) does to last term's classes and teachers.
 * The operator chooses `archive: 'none' | 'schools' | 'all'` and `lockTeachers`; "old" means a different period (`schoolYear-term`), not "absent from this file".
 * Archiving writes both flags (`applyStatus`); nothing is deleted.
 */

const { periodKeyOf, UNIDENTIFIED } = require('./periods')
const { statusOf, applyStatus, INACTIVE } = require('./record-status')
const { lockEach } = require('./period-close')

const NEW_YEAR_ARCHIVE = ['none', 'schools', 'all']

function periodOf (klass) {
  const key = periodKeyOf(klass)
  return key === null ? UNIDENTIFIED : key
}

function schoolOf (klass) {
  return klass.schoolCode || (klass.location && klass.location.School) || ''
}

function teachersOf (classes) {
  return [...new Set(classes.flatMap(klass => Array.isArray(klass.teacherProfileIds) ? klass.teacherProfileIds : []))]
    .filter(Boolean).sort()
}

/**
 * What a New Year import would archive and lock. Pure.
 *
 * @param {object[]} classes - every roster class in the group, as stored
 * @param {object[]} sets - `importClasses` result sets (classId, school, teacherProfileIds)
 * @param {string} period - the file's period key, e.g. `2026-2`
 */
function planNewYear ({ classes = [], sets = [], period, archive = 'none', lockTeachers = false }) {
  if (!NEW_YEAR_ARCHIVE.includes(archive)) {
    const error = new Error(`newYear.archive must be one of ${NEW_YEAR_ARCHIVE.join(', ')}.`)
    error.badRequest = true
    error.code = 'NEW_YEAR_ARCHIVE_UNKNOWN'
    throw error
  }
  const fileClassIds = new Set(sets.map(set => set.classId))
  const fileSchools = new Set(sets.map(set => set.school))
  const active = classes.filter(klass => statusOf(klass) !== INACTIVE)

  const teachersThisYear = new Set([
    ...sets.flatMap(set => set.teacherProfileIds || []),
    ...teachersOf(active.filter(klass => periodOf(klass) === period))
  ])

  const old = active.filter(klass => periodOf(klass) !== period && !fileClassIds.has(klass._id))
  const atFileSchools = old.filter(klass => fileSchools.has(schoolOf(klass)))
  const summarise = scoped => {
    const teachers = teachersOf(scoped)
    return { classes: scoped.length, teachers: teachers.length, teachersNotThisYear: teachers.filter(id => !teachersThisYear.has(id)).length }
  }
  const byPeriod = new Map()
  for (const klass of old) byPeriod.set(periodOf(klass), (byPeriod.get(periodOf(klass)) || 0) + 1)

  const scope = archive === 'all' ? old : atFileSchools
  const ids = scoped => scoped.map(klass => klass._id).sort()
  return {
    period,
    archive,
    lockTeachers: lockTeachers === true,
    previous: { schools: summarise(atFileSchools), all: summarise(old) },
    byPeriod: [...byPeriod.entries()].map(([key, count]) => ({ period: key, classes: count }))
      .sort((a, b) => a.period.localeCompare(b.period)),
    teachersThisYear: teachersThisYear.size,
    toArchive: archive === 'none' ? [] : ids(scope),
    toLock: lockTeachers === true ? teachersOf(scope).filter(id => !teachersThisYear.has(id)) : []
  }
}

/** Archive the planned classes (both flags), then lock the planned teachers. Best-effort per item. */
async function applyNewYear (db, plan, { lockUser, actor, now = Date.now() } = {}) {
  const archived = []
  const errors = []
  for (const classId of plan.toArchive || []) {
    try {
      const doc = await db.get(classId)
      if (applyStatus(doc, INACTIVE)) {
        doc.archivedAt = now
        doc.archivedBy = actor && actor.username
        doc.archivedReason = 'new-year'
        await db.put(doc)
      }
      archived.push(classId)
    } catch (error) {
      errors.push({ classId, message: error.message })
    }
  }
  const { locked, alreadyLocked, errors: lockErrors } = await lockEach(plan.toLock || [], lockUser)
  errors.push(...lockErrors)
  return { ok: errors.length === 0, archived, locked, alreadyLocked, errors }
}

module.exports = { planNewYear, applyNewYear, NEW_YEAR_ARCHIVE }
