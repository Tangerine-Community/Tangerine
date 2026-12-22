/**
 * OneRoster export: `buildOneRosterRows` (the single source of row objects per entity) and
 * `buildOneRosterFiles` (those rows as the CSV bulk file set plus a manifest); the REST binding reuses the same rows.
 * Scores come from the flat `student-log` eval log and are read, never recomputed.
 */

const { flatten } = require('./loc-tree')
const { scopeSchools } = require('./assignments')
const { eachInput, curriculumFormIds } = require('./student-core')
const { declaredEnrolmentsOf } = require('./classes')
const { statusOf, INACTIVE } = require('./record-status')
const { readStudentCores, readRosterClasses, readTeacherProfiles, readStudentLogRows } = require('./roster-repository')
const { csvSafe } = require('../../../util/csv-safe')

const ONEROSTER_VERSION = '1.1'

function normalise (value) {
  return String(value === undefined || value === null ? '' : value).trim()
}

function inputValue (doc, name) {
  const entry = eachInput(doc).find(({ input }) => input.name === name)
  return entry ? entry.input.value : undefined
}

/**
 * OneRoster CSV escaping: quote a field iff it holds a comma, quote or newline; double embedded quotes.
 * Device users write teacher profiles and log rows, so a formula-looking value is written as text (csvSafe).
 */
function cell (value) {
  const text = value === undefined || value === null ? '' : String(csvSafe(String(value)))
  return /[",\n\r]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text
}

function csv (header, rows) {
  return [header.join(','), ...rows.map(row => header.map(key => cell(row[key])).join(','))].join('\n') + '\n'
}

/**
 * The document's last-modified time. Roster docs carry no `tangerineModifiedOn`; the response's own
 * `startUnixtime`/`startDatetime` (stamped when the record was created) is the best available fallback.
 */
function lastModified (doc) {
  if (doc.tangerineModifiedOn) return doc.tangerineModifiedOn
  if (doc.uploadDatetime) return doc.uploadDatetime
  if (doc.startUnixtime) return new Date(doc.startUnixtime).toISOString()
  return doc.startDatetime || ''
}

const curriculumOf = curriculumFormIds

/**
 * The status of a row that depends on several documents: `tobedeleted` when either end is inactive.
 * Derived from `statusOf` (`record-status.js`), never stored.
 */
const combinedStatus = (...docs) =>
  docs.some(doc => doc && statusOf(doc) === INACTIVE) ? INACTIVE : 'active'

/**
 * OneRoster `sex` is male|female. Cores store either a `sex` string (F/M) or, on the stock SEF
 * identity form, a `gender` option array. Emit a plain string when we have one; map the SEF gender
 * option deliberately. Blank when nothing is set rather than guessing.
 */
function sexOf (core) {
  const sex = normalise(inputValue(core, 'sex'))
  if (sex) {
    const u = sex.toUpperCase()
    return u.startsWith('F') ? 'female' : u.startsWith('M') ? 'male' : sex
  }
  const gender = inputValue(core, 'gender')
  const chosen = Array.isArray(gender)
    ? ((gender.find(o => o && (o.value === 'on' || o.value === true)) || {}).name)
    : gender
  // ponytail: SEF option map (1=Mwanamke=female, 0=Mwaname=male); the only deployment using a gender
  // radio. A deployment with different option ids gets the raw id, not a wrong guess.
  if (chosen === '1') return 'female'
  if (chosen === '0') return 'male'
  return normalise(chosen)
}

/** A person's name split into given/family. Students store a single `student_name`; teachers first/last. */
function nameParts (doc) {
  const by = new Map(eachInput(doc).map(({ input }) => [input.name, input.value]))
  const first = normalise(by.get('first_name'))
  const last = normalise(by.get('last_name'))
  if (first || last) return { given: first, family: last }
  const whole = normalise(by.get('student_name')) || normalise(by.get('name')) || normalise(doc.name)
  const bits = whole.split(/\s+/).filter(Boolean)
  if (bits.length <= 1) return { given: whole, family: '' }
  return { given: bits.slice(0, -1).join(' '), family: bits[bits.length - 1] }
}

/** A school node's ministry code, matching `GET /schools` so an export round-trips through the importer. */
function codeOf (node) {
  if (!node) return undefined
  return (node.metadata && node.metadata.sisId) || node.sisId || node.id
}

/**
 * The fields of each entity, in OneRoster's own column order (CSV header row and JSON field names).
 * Keep in sync with the row objects: a field missing here vanishes from the export.
 */
const ENTITY_COLUMNS = {
  academicSessions: ['sourcedId', 'status', 'dateLastModified', 'title', 'type', 'startDate', 'endDate', 'parentSourcedId', 'schoolYear'],
  orgs: ['sourcedId', 'status', 'dateLastModified', 'name', 'type', 'identifier', 'parentSourcedId'],
  courses: ['sourcedId', 'status', 'dateLastModified', 'schoolYearSourcedId', 'title', 'courseCode', 'grades', 'orgSourcedId', 'subjects'],
  classes: ['sourcedId', 'status', 'dateLastModified', 'title', 'grades', 'courseSourcedId', 'classCode', 'classType', 'location', 'schoolSourcedId', 'termSourcedIds', 'subjects', 'periods'],
  users: ['sourcedId', 'status', 'dateLastModified', 'enabledUser', 'orgSourcedIds', 'role', 'username', 'givenName', 'familyName', 'identifier', 'email', 'phone', 'grades'],
  enrollments: ['sourcedId', 'status', 'dateLastModified', 'classSourcedId', 'schoolSourcedId', 'userSourcedId', 'role', 'primary', 'beginDate', 'endDate'],
  demographics: ['sourcedId', 'status', 'dateLastModified', 'birthDate', 'sex'],
  lineItems: ['sourcedId', 'status', 'dateLastModified', 'title', 'description', 'assignDate', 'dueDate', 'classSourcedId', 'categorySourcedId', 'gradingPeriodSourcedId', 'resultValueMin', 'resultValueMax'],
  results: ['sourcedId', 'status', 'dateLastModified', 'lineItemSourcedId', 'studentSourcedId', 'scoreStatus', 'score', 'scoreDate', 'comment']
}

/**
 * The roster of one scope, as OneRoster row objects.
 *
 * @param {object} db
 * @param {object} opts
 * @param {object}  opts.locationList  the geographic list (for orgs + scope)
 * @param {string} [opts.level]        geo level of the scope root (informational)
 * @param {string} [opts.id]           scope root node id; absent = whole group
 * @param {object} [opts.filters]      {year, grade, subject, section} -- any subset, each a single value
 * @param {Map}    [opts.formTitles]   form-id -> title, so a course carries "4 Kusimbua" not its form-id
 * @returns {Promise<object>} one array per key of `ENTITY_COLUMNS`
 */
async function buildOneRosterRows (db, { locationList, level, id, filters = {}, formTitles = new Map() } = {}) {
  const flat = flatten(locationList || { locations: {}, locationsLevels: [] })
  const scope = scopeSchools(flat, id)
  if (scope.unknownScope) {
    const error = new Error(`No node "${id}" in the location list, so there is no scope to export.`)
    error.badRequest = true
    error.code = 'SCOPE_NOT_FOUND'
    throw error
  }
  const byId = new Map(flat.locations.map(node => [node.id, node]))
  const schoolIdsInScope = new Set(scope.schools.map(node => node.id))

  const allClasses = await readRosterClasses(db)
  const cores = await readStudentCores(db)
  const profiles = await readTeacherProfiles(db)
  const profileById = new Map(profiles.map(p => [p._id, p]))
  const coreById = new Map(cores.map(c => [c._id, c]))

  const wantYear = normalise(filters.year)
  const wantGrade = normalise(filters.grade)
  const wantSubject = normalise(filters.subject)
  const wantSection = normalise(filters.section)

  // Classes in geographic scope AND matching every dimension filter that was supplied.
  const classes = allClasses.filter(klass => {
    const schoolId = (klass.location || {}).School || klass.schoolCode
    if (!schoolIdsInScope.has(schoolId)) return false
    if (wantYear && normalise(klass.schoolYear) !== wantYear) return false
    if (wantGrade && normalise(klass.gradeNodeId) !== wantGrade) return false
    if (wantSection && normalise(klass.stream) !== wantSection) return false
    if (wantSubject && !curriculumOf(klass).includes(wantSubject)) return false
    return true
  })

  // --- enrollments + the users they touch ------------------------------------------------------------
  const enrollmentRows = []
  const studentIds = new Set()
  const teacherIds = new Set()
  const classSourcedId = klass => normalise(klass.rosterClassKey) || klass._id
  // A OneRoster Class is one instance of one Course: a multi-curriculum roster class is emitted as one
  // section row per subject. A single-curriculum class keeps its plain sourcedId (round-trips unchanged).
  const sectionsOf = klass => {
    const forms = curriculumOf(klass)
    if (forms.length <= 1) return [{ klass, subject: forms[0] || '', sourcedId: classSourcedId(klass) }]
    return forms.map(subject => ({ klass, subject, sourcedId: `${classSourcedId(klass)}::${subject}` }))
  }
  const sectionsByClassId = new Map(classes.map(k => [k._id, sectionsOf(k)]))

  for (const core of cores) {
    const enrolments = declaredEnrolmentsOf(core)
    if (!enrolments) continue
    const studentSid = normalise(core.sisId) || core._id
    const schoolSid = codeOf(byId.get((core.location || {}).School))
    for (const classId of enrolments) {
      const sections = sectionsByClassId.get(classId)
      if (!sections) continue      // class not in scope
      studentIds.add(core._id)
      for (const section of sections) {
        enrollmentRows.push({
          sourcedId: `${section.sourcedId}::${studentSid}`,
          status: combinedStatus(core, section.klass),
          dateLastModified: lastModified(core),
          classSourcedId: section.sourcedId,
          schoolSourcedId: schoolSid,
          userSourcedId: studentSid,
          role: 'student',
          primary: '',
          beginDate: '',
          endDate: ''
        })
      }
    }
  }

  for (const klass of classes) {
    const schoolSid = codeOf(byId.get((klass.location || {}).School))
    const ids = Array.isArray(klass.teacherProfileIds) ? klass.teacherProfileIds : []
    const sections = sectionsByClassId.get(klass._id)
    for (const profileId of ids) {
      teacherIds.add(profileId)
      const profile = profileById.get(profileId)
      const teacherSid = (profile && normalise(profile.sisId)) || profileId
      for (const section of sections) {
        enrollmentRows.push({
          sourcedId: `${section.sourcedId}::${teacherSid}`,
          status: combinedStatus(profile, section.klass),
          dateLastModified: lastModified(klass),
          classSourcedId: section.sourcedId,
          schoolSourcedId: schoolSid,
          userSourcedId: teacherSid,
          role: 'teacher',
          primary: 'true',
          beginDate: '',
          endDate: ''
        })
      }
    }
  }

  // --- users (teachers + enrolled students) ----------------------------------------------------------
  const userRows = []
  for (const profileId of teacherIds) {
    const profile = profileById.get(profileId)
    if (!profile) continue
    const { given, family } = nameParts(profile)
    const schoolSid = codeOf(byId.get((profile.location || {}).School))
    userRows.push({
      sourcedId: normalise(profile.sisId) || profileId,
      status: statusOf(profile),
      dateLastModified: lastModified(profile),
      enabledUser: 'true',
      orgSourcedIds: schoolSid || '',
      role: 'teacher',
      username: normalise(profile.username) || normalise(inputValue(profile, 'username')) ||
        normalise(inputValue(profile, 'teacher_no')) || '',
      givenName: given,
      familyName: family,
      identifier: normalise(inputValue(profile, 'teacher_no')) || normalise(profile.sisId) || '',
      email: normalise(inputValue(profile, 'email')) || '',
      phone: normalise(inputValue(profile, 'phone')) || '',
      grades: ''
    })
  }
  for (const core of cores) {
    if (!studentIds.has(core._id)) continue
    const { given, family } = nameParts(core)
    const schoolSid = codeOf(byId.get((core.location || {}).School))
    userRows.push({
      sourcedId: normalise(core.sisId) || core._id,
      status: statusOf(core),
      dateLastModified: lastModified(core),
      enabledUser: 'true',
      orgSourcedIds: schoolSid || '',
      role: 'student',
      username: normalise(inputValue(core, 'student_num')) || '',
      givenName: given,
      familyName: family,
      identifier: normalise(core.sisId) || '',
      email: '',
      phone: '',
      grades: normalise(inputValue(core, 'grade')) || ''
    })
  }

  // --- demographics (enrolled students) --------------------------------------------------------------
  const demographicRows = []
  for (const core of cores) {
    if (!studentIds.has(core._id)) continue
    demographicRows.push({
      sourcedId: normalise(core.sisId) || core._id,
      status: statusOf(core),
      dateLastModified: lastModified(core),
      birthDate: normalise(inputValue(core, 'birthDate')),
      sex: sexOf(core)
    })
  }

  // Gradebook: scores live in the flat `student-log` docs (one upserted row per student/subject/subtask),
  // not on roster docs; each row is a result. A lineItem id carries the section: `<section>::<itemId>`.
  const logRows = await readStudentLogRows(db)
  const lineItemRows = new Map()   // lineItemSourcedId -> row (deduped across students)
  // One result per student per lineItem. A re-sat subtask has a line per sitting (`..._r2`, `_r3`...),
  // and a OneRoster sourcedId must be unique, so the LATEST sitting is the result -- the same one row
  // per subtask this always exported.
  const resultBySid = new Map()
  const timeOfLog = (v) => (typeof v === 'number' ? v : (Date.parse(v) || 0))
  for (const log of logRows) {
    if (!studentIds.has(log.studentId)) continue          // student not enrolled in this scope
    const sections = sectionsByClassId.get(log.classId)
    if (!sections) continue                                // assessed class not in scope
    const section = sections.find(s => s.subject === log.curriculumId) || sections[0]
    const itemId = normalise(log.itemId)
    if (!itemId) continue
    const lineItemSid = `${section.sourcedId}::${itemId}`
    const when = lastModified(log)
    if (!lineItemRows.has(lineItemSid)) {
      lineItemRows.set(lineItemSid, {
        sourcedId: lineItemSid,
        // The assessable item belongs to the CLASS, not to any one child -- an archived pupil does not
        // retire the subtask her classmates still sit.
        status: combinedStatus(section.klass),
        dateLastModified: when,
        title: normalise(inputValue(log, 'itemTitle')) || itemId,
        description: normalise(inputValue(log, 'curriculumLabel')),
        assignDate: '',
        dueDate: '',
        classSourcedId: section.sourcedId,
        // A category groups lineItems (homework/exam); the roster has no such grouping, so leave blank.
        categorySourcedId: '',
        gradingPeriodSourcedId: '',
        resultValueMin: '0',
        resultValueMax: '100'
      })
    }
    const core = coreById.get(log.studentId)
    const studentSid = (core && (normalise(core.sisId) || core._id)) || log.studentId
    const percent = inputValue(log, 'percentage')
    const resultSid = `${lineItemSid}::${studentSid}`
    const held = resultBySid.get(resultSid)
    if (held && timeOfLog(held.dateLastModified) > timeOfLog(when)) continue
    resultBySid.set(resultSid, {
      sourcedId: resultSid,
      status: combinedStatus(core, section.klass),
      dateLastModified: when,
      lineItemSourcedId: lineItemSid,
      studentSourcedId: studentSid,
      // `fully graded` is OneRoster's terminal scoreStatus; a blank percentage is still a graded row
      // with no numeric value, which is honester than dropping it.
      scoreStatus: 'fully graded',
      score: percent === undefined || percent === null || percent === '' ? '' : String(percent),
      scoreDate: when,
      comment: ''
    })
  }

  // --- courses (subjects) + academicSessions (years) -------------------------------------------------
  const years = new Set()
  const subjectRows = new Map()
  const subjectYears = new Map()   // subject -> Set(years), to derive schoolYearSourcedId
  for (const klass of classes) {
    const year = normalise(klass.schoolYear)
    if (year) years.add(year)
    for (const subject of curriculumOf(klass)) {
      if (year) {
        if (!subjectYears.has(subject)) subjectYears.set(subject, new Set())
        subjectYears.get(subject).add(year)
      }
      if (!subjectRows.has(subject)) {
        const title = formTitles.get(subject) || subject
        subjectRows.set(subject, {
          sourcedId: subject,
          status: 'active',
          dateLastModified: '',
          schoolYearSourcedId: '',
          title,
          courseCode: subject,      // the form-id is the stable code; the title is the human name
          grades: normalise(klass.gradeNodeId) || '',
          orgSourcedId: '',
          subjects: title           // OneRoster `subjects` is the human subject name, not the code
        })
      }
    }
  }
  // Derive the course's school year from the classes that teach it: one year -> that session; a
  // subject taught across several years has no single session ref, so leave it blank.
  for (const [subject, yrs] of subjectYears) {
    if (yrs.size === 1) subjectRows.get(subject).schoolYearSourcedId = `year-${[...yrs][0]}`
  }
  const sessionRows = [...years].map(year => ({
    sourcedId: `year-${year}`,
    status: 'active',
    dateLastModified: '',
    title: year,
    type: 'schoolYear',
    startDate: '',
    endDate: '',
    parentSourcedId: '',
    schoolYear: year
  }))

  // --- classes (one row per section: (class x curriculum-form)) --------------------------------------
  const classRows = []
  for (const klass of classes) {
    const sections = sectionsByClassId.get(klass._id)
    const multi = sections.length > 1
    const baseTitle = normalise(inputValue(klass, 'class_name')) || classSourcedId(klass)
    for (const section of sections) {
      const subjectName = section.subject ? (formTitles.get(section.subject) || section.subject) : ''
      classRows.push({
        sourcedId: section.sourcedId,
        status: statusOf(klass),
        dateLastModified: lastModified(klass),
        // On a multi-subject class each section carries the subject in its title so the rows are distinct.
        title: multi && subjectName ? `${baseTitle} — ${subjectName}` : baseTitle,
        grades: normalise(klass.gradeNodeId) || '',
        courseSourcedId: section.subject || '',
        classCode: normalise(klass.rosterClassKey) || '',
        classType: 'scheduled',
        location: normalise(klass.stream) || '',
        schoolSourcedId: codeOf(byId.get((klass.location || {}).School)) || '',
        termSourcedIds: normalise(klass.schoolYear) ? `year-${normalise(klass.schoolYear)}` : '',
        subjects: section.subject || '',
        // OneRoster `periods` = class meeting periods, which the roster does not model. The school term
        // lives in academicSessions/termSourcedIds, not here.
        periods: ''
      })
    }
  }

  // --- orgs (schools in scope + their ancestors) -----------------------------------------------------
  const orgIds = new Set()
  for (const node of scope.schools) {
    let cursor = node
    while (cursor && cursor.id !== 'root') {
      orgIds.add(cursor.id)
      cursor = byId.get(cursor.parent)
    }
  }
  const orgRows = [...orgIds].map(nodeId => byId.get(nodeId)).filter(Boolean).map(node => ({
    sourcedId: codeOf(node),
    status: node.inactive === true ? 'tobedeleted' : 'active',
    dateLastModified: '',
    name: node.label,
    type: node.level,
    identifier: (node.metadata && node.metadata.identifier) || node.identifier || '',
    parentSourcedId: node.parent && node.parent !== 'root' ? codeOf(byId.get(node.parent)) : ''
  }))

  return {
    orgs: orgRows,
    academicSessions: sessionRows,
    courses: [...subjectRows.values()],
    classes: classRows,
    users: userRows,
    enrollments: enrollmentRows,
    demographics: demographicRows,
    lineItems: [...lineItemRows.values()],
    results: [...resultBySid.values()]
  }
}

/** The gradebook half. Declared `absent` when empty; the rostering files are always declared. */
const GRADEBOOK_ENTITIES = ['lineItems', 'results']

/**
 * The CSV bulk binding: the same rows, rendered as the OneRoster file set.
 * `lineItems`/`results` are declared `absent` (not emitted empty) when the group logs no scores.
 * Same arguments as `buildOneRosterRows`.
 */
async function buildOneRosterFiles (db, options = {}) {
  const rows = await buildOneRosterRows(db, options)

  const files = {}
  const counts = {}
  for (const [entity, columns] of Object.entries(ENTITY_COLUMNS)) {
    files[entity + '.csv'] = csv(columns, rows[entity])
    counts[entity] = rows[entity].length
  }

  // manifest.csv names the version and which files are present -- the OneRoster reader keys off it.
  const manifestRows = [
    { propertyName: 'manifest.version', value: '1.0' },
    { propertyName: 'oneroster.version', value: ONEROSTER_VERSION },
    ...Object.keys(ENTITY_COLUMNS).map(entity => ({
      propertyName: `file.${entity}`,
      value: GRADEBOOK_ENTITIES.includes(entity) && !counts[entity] ? 'absent' : 'bulk'
    }))
  ]
  files['manifest.csv'] = csv(['propertyName', 'value'], manifestRows)

  return { files, counts }
}

module.exports = { buildOneRosterFiles, buildOneRosterRows, ENTITY_COLUMNS, ONEROSTER_VERSION }
