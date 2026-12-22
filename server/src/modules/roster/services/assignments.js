/**
 * `GET /roster/assignments` review tree, read-only: built from `rosterClass` docs joined to schools
 * and children; its value is the holes (no teacher, no children, child in no class, school with none).
 */

const { flatten } = require('./loc-tree')
const { eachInput, curriculumFormIds } = require('./student-core')
const { declaredEnrolmentsOf } = require('./classes')
const { statusOf, ACTIVE } = require('./record-status')
const { readStudentCores, readRosterClasses, readTeacherProfiles } = require('./roster-repository')

function normalise (value) {
  return String(value === undefined || value === null ? '' : value).trim()
}

function inputValue (doc, name) {
  const entry = eachInput(doc).find(({ input }) => input.name === name)
  return entry ? entry.input.value : undefined
}

/** A teacher's display name from her profile, or undefined -- names are for the screen, ids are the join. */
function profileName (profile) {
  if (!profile) return undefined
  const byName = new Map(eachInput(profile).map(({ input }) => [input.name, input.value]))
  return normalise(byName.get('name')) ||
    [byName.get('first_name'), byName.get('last_name')].map(normalise).filter(Boolean).join(' ') ||
    normalise(profile.name) || undefined
}

function classCurriculum (klass) {
  return curriculumFormIds(klass)
}

/**
 * Every school-level node beneath `rootId`, plus a lookup by id and each node's ancestor labels.
 *
 * When `rootId` is itself a school, it is the only school in scope. When it is absent, every school in the
 * list is in scope.
 */
function scopeSchools (flat, rootId) {
  const levels = flat.locationsLevels || []
  const schoolLevel = levels[levels.length - 1]
  const byId = new Map(flat.locations.map(node => [node.id, node]))
  const childrenByParent = new Map()
  for (const node of flat.locations) {
    if (!childrenByParent.has(node.parent)) childrenByParent.set(node.parent, [])
    childrenByParent.get(node.parent).push(node)
  }

  const pathOf = node => {
    const labels = []
    let cursor = node
    while (cursor && cursor.parent && cursor.parent !== 'root') {
      cursor = byId.get(cursor.parent)
      if (cursor) labels.unshift(cursor.label)
    }
    return labels
  }

  let schools
  if (rootId) {
    const root = byId.get(rootId)
    if (!root) return { unknownScope: true }
    if (root.level === schoolLevel) {
      schools = [root]
    } else {
      // BFS down to the school level.
      schools = []
      const queue = [root]
      while (queue.length) {
        const node = queue.shift()
        for (const child of (childrenByParent.get(node.id) || [])) {
          if (child.level === schoolLevel) schools.push(child)
          else queue.push(child)
        }
      }
    }
  } else {
    schools = flat.locations.filter(node => node.level === schoolLevel)
  }

  return { schools, pathOf, schoolLevel }
}

/**
 * Build the assignment tree.
 *
 * @param {object}   db
 * @param {object}   opts
 * @param {object}   opts.locationList  the group's geographic list
 * @param {string}  [opts.level]        the geo level of the scope root (informational; `id` is the key)
 * @param {string}  [opts.id]           the scope root node id; absent = the whole group
 * @param {boolean} [opts.students]     also list each class's enrolled children ({id, sisId, name}); off by default
 * @param {boolean} [opts.includeArchived] include inactive records (via `statusOf`); off by default, since archived rows would invent holes.
 */
async function buildAssignments (db, { locationList, level, id, students: includeStudents, includeArchived } = {}) {
  const flat = flatten(locationList || { locations: {}, locationsLevels: [] })
  const scope = scopeSchools(flat, id)
  if (scope.unknownScope) {
    const error = new Error(`No node "${id}" in the location list, so there is no scope to report.`)
    error.badRequest = true
    error.code = 'SCOPE_NOT_FOUND'
    throw error
  }

  // Filtered in code, not in the selector: `archive` is absent on almost every document, and Mango cannot
  // ask for "field missing" without a full scan -- so the cheap query stays and the predicate does the work.
  const live = docs => includeArchived ? docs : docs.filter(doc => statusOf(doc) === ACTIVE)
  const classes = live(await readRosterClasses(db))
  const cores = live(await readStudentCores(db))
  const profiles = live(await readTeacherProfiles(db))
  const nameByProfileId = new Map(profiles.map(profile => [profile._id, profileName(profile)]))

  // How many children are enrolled in each class, and every child who is enrolled in nothing.
  const childCount = new Map()
  const childList = new Map()   // classId -> [{id, sisId, name}]; only filled when includeStudents
  const childrenInNoClass = []
  const studentName = core => {
    const byName = new Map(eachInput(core).map(({ input }) => [input.name, input.value]))
    return normalise(byName.get('student_name')) || normalise(byName.get('name')) ||
      [byName.get('first_name'), byName.get('last_name')].map(normalise).filter(Boolean).join(' ') || undefined
  }
  for (const core of cores) {
    const enrolments = declaredEnrolmentsOf(core)
    if (enrolments === null) continue          // the form does not express enrolment; not a hole
    if (enrolments.length === 0) {
      childrenInNoClass.push({ _id: core._id, sisId: core.sisId, school: (core.location || {}).School })
      continue
    }
    for (const classId of enrolments) {
      childCount.set(classId, (childCount.get(classId) || 0) + 1)
      if (includeStudents) {
        if (!childList.has(classId)) childList.set(classId, [])
        childList.get(classId).push({
          id: core._id, sisId: core.sisId, name: studentName(core), status: statusOf(core)
        })
      }
    }
  }

  const schoolIdsInScope = new Set(scope.schools.map(node => node.id))
  const classesBySchool = new Map()
  for (const klass of classes) {
    const schoolId = (klass.location || {}).School || klass.schoolCode
    if (!schoolIdsInScope.has(schoolId)) continue
    if (!classesBySchool.has(schoolId)) classesBySchool.set(schoolId, [])
    classesBySchool.get(schoolId).push(klass)
  }

  const holes = []
  const schools = scope.schools.map(node => {
    const schoolClasses = (classesBySchool.get(node.id) || []).map(klass => {
      const teacherIds = Array.isArray(klass.teacherProfileIds) ? klass.teacherProfileIds : []
      const children = childCount.get(klass._id) || 0
      const entry = {
        classId: klass._id,
        classKey: klass.rosterClassKey,
        className: normalise(inputValue(klass, 'class_name')) || undefined,
        grade: klass.gradeNodeId,
        stream: klass.stream || undefined,
        group: klass.groupNodeId,
        year: klass.schoolYear,
        // Carried so a reader can tell a live class from an archived one when `includeArchived` is on.
        // Always present, so a caller never has to know which mode produced the tree.
        status: statusOf(klass),
        curriculum: classCurriculum(klass),
        teachers: teacherIds.map(profileId => ({ profileId, name: nameByProfileId.get(profileId) })),
        children,
        // The holes, per class, named where they are.
        noTeacher: teacherIds.length === 0,
        noChildren: children === 0,
        noCurriculum: classCurriculum(klass).length === 0
      }
      if (includeStudents) entry.students = childList.get(klass._id) || []
      if (entry.noTeacher) holes.push({ code: 'CLASS_HAS_NO_TEACHER', school: node.id, classId: klass._id, className: entry.className })
      if (entry.noChildren) holes.push({ code: 'CLASS_HAS_NO_CHILDREN', school: node.id, classId: klass._id, className: entry.className })
      if (entry.noCurriculum) holes.push({ code: 'CLASS_NO_CURRICULUM', school: node.id, classId: klass._id, className: entry.className })
      return entry
    })

    if (schoolClasses.length === 0) {
      holes.push({ code: 'SCHOOL_HAS_NO_CLASSES', school: node.id, schoolLabel: node.label })
    }

    return {
      id: node.id,
      label: node.label,
      path: scope.pathOf(node),
      classes: schoolClasses,
      classCount: schoolClasses.length,
      childCount: schoolClasses.reduce((total, entry) => total + entry.children, 0)
    }
  })

  // A child in no class, within scope. Reported once at the top rather than per school, because a child
  // enrolled in nothing has no school to file her under.
  const inScopeNoClass = childrenInNoClass.filter(child => !child.school || schoolIdsInScope.has(child.school))
  for (const child of inScopeNoClass) {
    holes.push({ code: 'STUDENT_IN_NO_CLASS', student: child._id, sisId: child.sisId, school: child.school })
  }

  return {
    scope: { level: level || undefined, id: id || undefined },
    schools,
    counts: {
      schools: schools.length,
      classes: schools.reduce((total, school) => total + school.classCount, 0),
      children: schools.reduce((total, school) => total + school.childCount, 0),
      holes: holes.length
    },
    holes
  }
}

module.exports = { buildAssignments, scopeSchools, profileName }
