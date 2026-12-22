/**
 * Reading `class-curriculum-list.json` (`Grade -> Group -> Subject`): a child is assigned to a group, never placed by inference.
 * Never depend on `order` / `intake` here; they are reported as content problems only, never inputs to an import.
 * Group lookup is always scoped to one grade: labels, formIds and subject ids repeat across grades.
 */

const { flatten } = require('./loc-tree')

/**
 * Read the list into `{ grades: [...], problems: [...] }`.
 * Problems are returned, not thrown, so a list with a broken node can still be described to an operator.
 */
function readGroups (curriculumList) {
  const flat = flatten(curriculumList || { locations: {}, locationsLevels: [] })
  const nodes = flat.locations || []
  const problems = []

  const gradeNodes = nodes.filter(node => node.level === 'Grade')
  const groupNodes = nodes.filter(node => node.level === 'Group')
  const subjectNodes = nodes.filter(node => node.level === 'Subject')

  // A two-level list is the pre-group shape. Say so plainly: every lookup below would return nothing,
  // and "no groups" reads like an empty deployment rather than an unmigrated file.
  const levels = (curriculumList && curriculumList.locationsLevels) || []
  const gradeSubject = levels.length === 2 && levels[1] === 'Subject'
  if (levels.length && levels[1] !== 'Group' && !gradeSubject) {
    problems.push({
      code: 'LIST_NOT_GROUPED',
      message: `This list has levels ${JSON.stringify(levels)}. Groups need Grade -> Group -> Subject.`
    })
  }

  const subjectsByGroup = new Map()
  for (const subject of subjectNodes) {
    if (!subjectsByGroup.has(subject.parent)) subjectsByGroup.set(subject.parent, [])
    subjectsByGroup.get(subject.parent).push(subject)
  }

  const grades = gradeNodes.map(gradeNode => {
    if (gradeSubject) {
      const subjects = subjectsByGroup.get(gradeNode.id) || []
      return {
        id: gradeNode.id,
        label: gradeNode.label,
        groups: [{
          id: gradeNode.id,
          label: '',
          gradeId: gradeNode.id,
          gradeLabel: gradeNode.label,
          intake: false,
          ungrouped: true,
          subjects: subjects.map(subject => ({ id: subject.id, label: subject.label, formId: subject.formId })),
          formIds: subjects.map(subject => subject.formId).filter(Boolean)
        }]
      }
    }
    const groups = groupNodes
      .filter(group => group.parent === gradeNode.id)
      .map(group => {
        const subjects = subjectsByGroup.get(group.id) || []
        return {
          id: group.id,
          label: group.label,
          gradeId: gradeNode.id,
          gradeLabel: gradeNode.label,
          markerColor: group.markerColor,
          // Carried for the reconciliation view and content logic; not consulted by any import.
          order: group.order,
          intake: group.intake === true,
          // Groups sharing an `exclusiveSet` in one grade are alternatives; absent means independent.
          // Reported only; the placement projection is the sole consumer.
          exclusiveSet: typeof group.exclusiveSet === 'string' && group.exclusiveSet
            ? group.exclusiveSet : undefined,
          subjects: subjects.map(subject => ({ id: subject.id, label: subject.label, formId: subject.formId })),
          formIds: subjects.map(subject => subject.formId).filter(Boolean)
        }
      })
      // Presentation order only: by `order` where declared, then label, so a screen lists a grade's
      // groups the same way twice. `children` is an object collection and the location-list editor
      // reorders it on save, so key order is not stable enough even to display.
      .sort((a, b) => (orderOf(a) - orderOf(b)) || String(a.label).localeCompare(String(b.label)))

    return { id: gradeNode.id, label: gradeNode.label, groups }
  })

  for (const grade of grades) {
    const where = `${grade.label} (${grade.id})`

    if (!grade.groups.length) {
      problems.push({ code: 'GRADE_HAS_NO_GROUPS', gradeId: grade.id, message: `${where} has no groups.` })
      continue
    }

    // Two groups under one grade sharing a label makes every by-label assignment in a file ambiguous.
    // The importer refuses such a row rather than picking one, so this is the check that explains why.
    const byLabel = new Map()
    for (const group of grade.groups) {
      const key = normalise(group.label)
      if (byLabel.has(key)) {
        problems.push({
          code: 'DUPLICATE_GROUP_LABEL',
          gradeId: grade.id,
          groupId: group.id,
          message: `${where}: "${group.label}" is used by both ${byLabel.get(key)} and ${group.id}. ` +
            'A file naming that group by label cannot be resolved.'
        })
      } else {
        byLabel.set(key, group.id)
      }

      if (!group.subjects.length) {
        problems.push({
          code: 'GROUP_HAS_NO_SUBJECT',
          gradeId: grade.id,
          groupId: group.id,
          message: `${where}: "${group.label}" binds no curriculum, so a class there has nothing to assess.`
        })
      }
      for (const subject of group.subjects) {
        if (!subject.formId) {
          problems.push({
            code: 'SUBJECT_HAS_NO_FORM',
            gradeId: grade.id,
            groupId: group.id,
            subjectId: subject.id,
            message: `${where}: "${subject.label}" under "${group.label}" has no formId.`
          })
        }
      }
    }
  }

  return { grades, problems }
}

function orderOf (group) {
  return Number.isFinite(group.order) ? group.order : Number.MAX_SAFE_INTEGER
}

function normalise (value) {
  return String(value === undefined || value === null ? '' : value).trim().toLowerCase()
}

/** The grade a file's value names, by node id or by label. Case- and space-insensitive on the label. */
function findGrade (groups, gradeValue) {
  const wanted = normalise(gradeValue)
  if (!wanted) return null
  return groups.grades.find(grade => grade.id === gradeValue || normalise(grade.label) === wanted) || null
}

/** True for a grade read from a Grade -> Subject list: its only group is the grade itself. */
function isUngroupedGrade (grade) {
  return !!(grade && grade.groups.length === 1 && grade.groups[0].ungrouped)
}

/** Every group of a grade, in presentation order. */
function groupsForGrade (groups, gradeValue) {
  const grade = findGrade(groups, gradeValue)
  return grade ? grade.groups : []
}

/**
 * Resolve a file's group value within one grade.
 *
 * Returns `{ group }` or `{ error }`. Never guesses and has no default-group fallback: unknown or
 * ambiguous values are refused. Accepts a node id or a label; the id wins.
 */
function resolveGroup (groups, gradeValue, groupValue) {
  const grade = findGrade(groups, gradeValue)
  if (!grade) {
    return { error: { code: 'GRADE_NOT_FOUND', message: `No grade in the curriculum list matches "${gradeValue}".` } }
  }

  const wanted = normalise(groupValue)
  const only = isUngroupedGrade(grade) ? grade.groups[0] : null
  if (only) {
    if (!wanted || wanted === '*') return { group: only }
    return {
      error: {
        code: 'GROUP_NOT_FOUND',
        message: `The curriculum list has no groups (Grade -> Subject), so leave the group empty. "${groupValue}" is not used.`
      }
    }
  }
  if (!wanted) {
    return {
      error: {
        code: 'GROUP_REQUIRED',
        message: `A group is required. ${grade.label} has: ${grade.groups.map(group => group.label).join(', ')}.`
      }
    }
  }

  const byId = grade.groups.find(group => group.id === groupValue)
  if (byId) return { group: byId }

  const byLabel = grade.groups.filter(group => normalise(group.label) === wanted)
  if (byLabel.length === 1) return { group: byLabel[0] }
  if (byLabel.length > 1) {
    return {
      error: {
        code: 'GROUP_AMBIGUOUS',
        message: `"${groupValue}" matches ${byLabel.length} groups in ${grade.label} ` +
          `(${byLabel.map(group => group.id).join(', ')}). Name it by id.`
      }
    }
  }

  return {
    error: {
      code: 'GROUP_NOT_FOUND',
      message: `"${groupValue}" is not a group of ${grade.label}. It has: ` +
        `${grade.groups.map(group => group.label).join(', ')}.`
    }
  }
}

/** The curriculum formIds a class in this group assesses -- what its `curriculum` checkboxes carry. */
function formIdsForGroup (groups, groupId) {
  for (const grade of groups.grades) {
    const group = grade.groups.find(candidate => candidate.id === groupId)
    if (group) return group.formIds
  }
  return []
}

/**
 * `groupNodeId -> { setKey, order }` for every group that declares an `exclusiveSet`.
 *
 * The set key is scoped to the grade (a set name alone would let a Grade 3 move vacate a Grade 2 enrolment).
 * Groups declaring nothing are absent from the map.
 */
function exclusiveSetIndex (groups) {
  const index = new Map()
  for (const grade of ((groups && groups.grades) || [])) {
    for (const group of (grade.groups || [])) {
      if (!group.exclusiveSet) continue
      index.set(group.id, {
        setKey: `${grade.id}::${group.exclusiveSet}`,
        order: Number.isFinite(group.order) ? group.order : null
      })
    }
  }
  return index
}

/**
 * Every declared group id, across every grade, for validating the student import's `startingGroup`.
 * Ids only, never labels (labels are ambiguous and grade-scoped); grade and school fit belong to the class import.
 */
function groupIdSet (groups) {
  const ids = new Set()
  for (const grade of ((groups && groups.grades) || [])) {
    for (const group of (grade.groups || [])) {
      if (group && group.id) ids.add(group.id)
    }
  }
  return ids
}

module.exports = {
  readGroups,
  groupIdSet,
  exclusiveSetIndex,
  findGrade,
  isUngroupedGrade,
  groupsForGrade,
  resolveGroup,
  formIdsForGroup
}
