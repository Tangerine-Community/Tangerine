/**
 * `GET /roster/catalog`: the distinct Years, Grades, Subjects and Sections the group holds classes for, with counts.
 * Derived from the class documents; a read only, never writes.
 */

const { curriculumFormIds } = require('./student-core')
const { readRosterClasses } = require('./roster-repository')

function normalise (value) {
  return String(value === undefined || value === null ? '' : value).trim()
}

/** Bump the count for `value` in `map`, ignoring blanks. */
function tally (map, value) {
  const key = normalise(value)
  if (key === '') return
  map.set(key, (map.get(key) || 0) + 1)
}

/** A count map -> `[{value, count}]`, most-populated first then alphabetical. */
function toList (map) {
  return [...map.entries()]
    .map(([value, count]) => ({ value, count }))
    .sort((a, b) => b.count - a.count || a.value.localeCompare(b.value))
}

async function buildCatalog (db, { formTitles = new Map() } = {}) {
  const classes = await readRosterClasses(db)

  const years = new Map()
  const grades = new Map()
  const sections = new Map()
  const subjects = new Map()

  for (const klass of classes) {
    tally(years, klass.schoolYear)
    tally(grades, klass.gradeNodeId)
    tally(sections, klass.stream)
    for (const subject of curriculumFormIds(klass)) tally(subjects, subject)
  }

  // Subjects are `form-<uuid>` ids; label each from forms.json so the picker shows "4 Kusimbua", not the id.
  const subjectList = toList(subjects).map(entry => ({
    ...entry,
    label: formTitles.get(entry.value) || entry.value
  }))

  return {
    years: toList(years),
    grades: toList(grades),
    subjects: subjectList,
    sections: toList(sections),
    classCount: classes.length
  }
}

module.exports = { buildCatalog }
