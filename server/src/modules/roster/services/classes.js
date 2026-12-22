/**
 * The class import: assignment rows in, one shared teaching set per group out (rows fold by set identity:
 * school + grade + stream + groupNodeId + year + term, never `class_name`), children of the stream enrolled in it.
 * Refusal is all-or-nothing, except a child already placed elsewhere (per-child `keep` / `move` / `check`).
 */

const crypto = require('crypto')

const { requireTemplate } = require('./template-store')
const { requireServiceAccountId } = require('./service-account')
const {
  skeletonFrom, eachInput, setInputValue, applyLocation
} = require('./student-core')
const {
  indexLocations, resolvePath, noteSchoolNameMismatch, reportSchoolNameMismatches
} = require('./students')
const { readGroups, resolveGroup, findGrade, isUngroupedGrade, groupsForGrade, exclusiveSetIndex } = require('./curriculum-groups')
const { readClassFieldPolicy, DEFAULT_CLASS_FIELD_POLICY } = require('./field-policy')
const { parseStatus, statusDiff, applyStatus, statusOf, INACTIVE } = require('./record-status')
const { readStudentCores, readRosterClasses, readTeacherProfiles } = require('./roster-repository')
// CORE. The module may require core; core never requires the module (see the header of
// `access-user-ids/reconcile.js`). Imported so the import computes delivery with the SAME rule the
// reconcilers use rather than a second answer of its own -- finding 76.
const { deactivatedTeacherIds } = require('../../../access-user-ids/reconcile')
const {
  createReport, count, addError, addWarning, addUnsafe, addDiff, finalize, OUTCOME
} = require('./report')

const CLASS_FORM_ID = 'class-registration'
const STUDENT_FORM_ID = 'student-registration'

/** What to do with a child this file would move out of a class she is already in. */
// keep (default) | move (add this class) | check (write nothing) |
// newyear (enrolment becomes exactly this file's classes) | replace (same, mid-year; removals listed in `moves`).
const PLACED_POLICIES = ['keep', 'move', 'check', 'replace', 'newyear']
/** The policies whose enrolment is exactly the file's, and which may therefore REMOVE a class. */
const EXACT_POLICIES = ['replace', 'newyear']
const DEFAULT_PLACED_POLICY = 'keep'

/**
 * The class-id list a child should hold after this run, given the policy. `newyear` returns exactly what
 * the file assigned her; every other policy is add-only (`keep` adds nothing for an already-placed child
 * because her collisions were never pushed to `add`).
 */
function resolveNextEnrolment (plan, placedPolicy, failedClassIds = new Set()) {
  if (EXACT_POLICIES.includes(placedPolicy)) {
    return [...new Set(plan.assigned.filter(classId => !failedClassIds.has(classId)))]
  }
  return plan.current.concat(plan.add.filter(classId => !failedClassIds.has(classId)))
}

/** Order-insensitive: does the resolved enrolment differ from what the core already holds? */
function enrolmentChanged (next, current) {
  if (next.length !== current.length) return true
  const held = new Set(current)
  return next.some(classId => !held.has(classId))
}

/** The classes a child would be REMOVED from, for the honest report a silent drop must never be. */
function enrolmentRemovals (next, current) {
  const kept = new Set(next)
  return current.filter(classId => !kept.has(classId))
}

/**
 * The value that means "every group of this grade" in a file's group column.
 * A per-row sentinel; an asterisk because no curriculum node id or label can be one.
 */
const ALL_GROUPS = '*'
const ALL_GROUPS_SUFFIX = 'all'

/**
 * How `class_name` is composed, as a token list stored so a re-import reproduces byte-identical names.
 */
const NAME_TOKENS = ['grade', 'stream', 'group']
const DEFAULT_NAME_PATTERN = { tokens: ['grade', 'group', 'stream'], separators: [' ', '-'] }

function normalise (value) {
  return String(value === undefined || value === null ? '' : value).trim()
}

/** A run id from its own contents, so a retry of the same batch is recognisable in the audit trail. */
function runIdFor (rows, actor, entity) {
  // No clock in the hash: an identical re-run yields the same id. `entity` keeps a students run and a
  // classes run with identical rows from colliding.
  return crypto.createHash('sha256')
    .update(JSON.stringify({ entity, rows, actor: actor && actor.username }))
    .digest('hex').slice(0, 16)
}

/**
 * The identity of a teaching set, hashed (not concatenated) because a stream name can contain any separator.
 */
function classKeyFor ({ school, gradeId, stream, groupNodeId, year, term }) {
  const parts = [school, gradeId, stream, groupNodeId, year, term].map(normalise)
  return crypto.createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 20)
}

/**
 * Check a name pattern: an unknown token is reported (blocks Apply), never dropped or defaulted.
 * An absent pattern is not an error; the default applies.
 */
function checkNamePattern (pattern) {
  if (!pattern || !Array.isArray(pattern.tokens)) return { tokens: DEFAULT_NAME_PATTERN.tokens, unknown: [] }
  const unknown = pattern.tokens.filter(token => !NAME_TOKENS.includes(token))
  return { tokens: pattern.tokens.filter(token => NAME_TOKENS.includes(token)), unknown }
}

/**
 * Render `class_name` from the stored pattern. Display only -- nothing ever keys on this.
 *
 * Unknown tokens contribute nothing here, deliberately: this renders honestly and `checkNamePattern` is what
 * refuses. A silent fallback inside the renderer would hide the very mistake the preview has to show.
 */
function composeClassName (pattern, { gradeLabel, stream, groupLabel }) {
  const values = { grade: gradeLabel, stream, group: groupLabel }
  const tokens = checkNamePattern(pattern).tokens
  const separators = (pattern && Array.isArray(pattern.separators)) ? pattern.separators : DEFAULT_NAME_PATTERN.separators

  let out = ''
  let written = 0
  for (const token of tokens) {
    const value = normalise(values[token])
    // A token with nothing behind it contributes nothing AND drags no separator with it, so an unnamed
    // stream yields "Grade 2 Awali" rather than "Grade 2 Awali-".
    if (!value) continue
    if (written > 0) out += separators[Math.min(written - 1, separators.length - 1)] || ' '
    out += value
    written++
  }
  return out
}

/**
 * Build a `class-registration` response for one set.
 * Identity fields are written twice: onto the form inputs (rendered, exported) and onto the document (queried).
 */
function buildClass ({
  template, set, createdBy, groupId, importRunId, now = Date.now(), newId,
  classFieldPolicy = DEFAULT_CLASS_FIELD_POLICY
}) {
  const doc = skeletonFrom(template)
  const findings = []

  doc._id = newId()
  doc.groupId = groupId
  doc.startDatetime = (new Date(now)).toLocaleString()
  doc.startUnixtime = now

  /**
   * Fill the inputs this form declares (first declared candidate from the class field policy wins);
   * a value with no home is carried on the document only. Nothing is required, no absence is reported.
   * `stream` is passed as its own value, never folded into `class_name`.
   */
  const values = {
    className: set.className,
    stream: set.stream,
    grade: set.gradeId,
    gradeNumber: set.gradeNumber,
    year: set.year,
    term: set.term,
    schoolLabel: set.schoolLabel,
    schoolCode: set.school
  }
  const declared = new Set(eachInput(doc).map(({ input }) => input.name))
  const written = []
  for (const [value, candidates] of Object.entries(values)) {
    if (normalise(values[value]) === '') continue
    const name = (classFieldPolicy[value] || []).find(candidate => declared.has(candidate))
    if (!name) continue
    setInputValue(doc, name, values[value])
    written.push(name)
  }

  /**
   * Warn only when a template declares none of these inputs: that is an empty or wrong template,
   * not a differently-shaped class form.
   */
  if (written.length === 0) {
    findings.push({
      code: 'CLASS_TEMPLATE_HAS_NO_FIELDS',
      field: 'template',
      value: [...declared].join(', '),
      message: 'The stored class-registration template has no input this import can fill -- not a name, a ' +
        'grade or a year. Regenerate it on the Templates tab; a template generated without the form ' +
        'rendering looks exactly like this, and every class would be created blank.'
    })
  }

  // The curricula this set assesses, as the form's own checkbox shape. Derived from the GROUP, never from
  // the file: a group binds its curricula in the curriculum list, and a file naming form ids would drift
  // from that list the first time content changed.
  const curriculum = setCurriculum(doc, set.formIds)
  if (curriculum.missing.length) {
    findings.push({
      code: 'NO_CURRICULUM_INPUT',
      field: 'curriculum',
      value: curriculum.missing.join(', '),
      message: 'This class-registration form has no `curriculum` input, so the ' +
        `${curriculum.missing.length} form(s) "${set.groupLabel}" binds were not recorded on the class. ` +
        'Nothing will know what this class assesses.'
    })
  }

  applyLocation(doc, set.locationPath)

  doc.rosterOwned = true
  doc.rosterClass = true
  doc.rosterClassKey = set.key
  doc.createdBy = createdBy

  // The parts of the key, stored plainly so nothing has to reverse the hash and so the reconciliation view
  // can group by any one of them.
  doc.groupNodeId = set.groupNodeId
  // An all-groups class has a synthetic `groupNodeId` that matches no node in the list, so the groups it
  // actually covers are stamped too. Without this the mover and the reconciliation view would look up
  // `<grade>:all` in the curriculum list, find nothing, and read the class as bound to a deleted group.
  if (set.memberGroupIds) doc.groupNodeIds = set.memberGroupIds.slice()
  doc.stream = set.stream
  doc.schoolCode = set.school
  doc.gradeNodeId = set.gradeId
  doc.schoolYear = set.year
  if (normalise(set.term)) doc.term = set.term

  // Every teacher of the set, on every class of it. Not one class per teacher: they share one register.
  doc.teacherProfileIds = set.teacherProfileIds.slice()

  // Delivery: `accessUserIds` is what puts the class on teachers' tablets; stamp it here because the
  // import service account's `createdBy` delivers it to nobody.
  doc.accessUserIds = set.teacherProfileIds.slice()

  if (importRunId) doc.importRunId = importRunId

  return { doc, findings }
}

/**
 * Write this set's curricula onto the `curriculum` checkbox input.
 * `class-curriculum-list.json` is the only authority; the template's options and the form's `on-open` are never
 * consulted, so whatever is in the input is replaced.
 */
function setCurriculum (doc, formIds = []) {
  const entry = eachInput(doc).find(({ input }) => input.name === 'curriculum')
  if (!entry) return { missing: formIds.slice(), built: false }

  // Replaced wholesale, not merged: a re-import must not leave a curriculum ticked that the list no longer
  // binds to this group, and there is no option here worth keeping that the list did not just supply.
  entry.input.value = formIds.map(formId => ({
    name: formId,
    label: '',
    value: 'on',
    // The shape `tangy-checkboxes` stores, so the widget renders these as ordinary checked boxes.
    tagName: 'TANGY-CHECKBOX',
    hidden: false,
    disabled: false,
    required: false,
    skipped: false,
    hideButton: false,
    invalid: false,
    incomplete: false
  }))

  return { missing: [], built: formIds.length > 0 }
}

/**
 * The `classId` values a student core holds as an array, or NULL when the core has no `classId` input.
 * Not `enrolmentsOf` (returns `[]` then): no input means the form does not express enrolment, which is reported.
 */
function declaredEnrolmentsOf (core) {
  const entry = eachInput(core).find(({ input }) => input.name === 'classId')
  if (!entry) return null
  const value = entry.input.value
  if (Array.isArray(value)) return value.filter(id => normalise(id) !== '')
  return normalise(value) === '' ? [] : [String(value)]
}

/** Read a named input off a core. */
function valueOf (core, name) {
  const entry = eachInput(core).find(({ input }) => input.name === name)
  return entry ? entry.input.value : undefined
}

/**
 * Import assignment rows.
 *
 * @param {object} db group database
 * @param {object} args
 * @param {object[]} args.rows `{school, teacher, grade, stream, group}`
 * @param {object} args.options `{dryRun, allowUnsafe, year, term, namePattern, placedPolicy}`
 * @param {object} args.locationList the group's geographic list
 * @param {object} args.curriculumList `class-curriculum-list.json`
 * @param {string} args.groupId
 * @param {object} [args.actor]
 */
async function importClasses (db, {
  rows = [], options = {}, locationList, curriculumList, groupId, groupDoc, actor, now = Date.now(),
  newId = () => crypto.randomUUID(), userTrust
} = {}) {
  const report = createReport()

  const year = normalise(options.year)
  const term = normalise(options.term)
  const namePattern = options.namePattern || DEFAULT_NAME_PATTERN
  // Where each of a class's values goes on THIS group's form. Defaulted rather than required, like the
  // student field policy: no group should be unable to import until somebody edits a database document.
  const { policy: classFieldPolicy, isDefault: classFieldsAreDefault } = readClassFieldPolicy(groupDoc)
  const placedPolicy = PLACED_POLICIES.includes(options.placedPolicy) ? options.placedPolicy : DEFAULT_PLACED_POLICY

  /**
   * Reasons this batch cannot be applied that belong to no row. Kept out of `report.errors` (which must
   * partition the rows; `finalize` asserts it) and out of a thrown `badRequest` (a 400 shows no preview).
   */
  const blockers = []
  const namePatternCheck = checkNamePattern(options.namePattern)
  if (!namePatternCheck.unknown.length && !namePatternCheck.tokens.length) {
    // Every chip deselected. Distinct from an ABSENT pattern, which means "no preference" and defaults: this
    // is an expressed choice that happens to name every class ''.
    blockers.push({
      code: 'NAME_PATTERN_EMPTY',
      field: 'namePattern',
      message: 'The class name pattern selects nothing, so every class would be created with an empty name. ' +
        `Choose at least one of ${NAME_TOKENS.map(token => `"${token}"`).join(', ')}.`
    })
  }
  if (namePatternCheck.unknown.length) {
    blockers.push({
      code: 'NAME_PATTERN_UNKNOWN_TOKEN',
      field: 'namePattern',
      value: namePatternCheck.unknown.join(', '),
      message: `The class name pattern uses ${namePatternCheck.unknown.length} token(s) this server does ` +
        `not know: ${namePatternCheck.unknown.map(token => `"${token}"`).join(', ')}. ` +
        `It composes names from ${NAME_TOKENS.map(token => `"${token}"`).join(', ')}. ` +
        (namePatternCheck.tokens.length
          ? 'Those tokens contribute nothing, so every class would be named without them.'
          : 'No usable token is left, so every class would be created with an empty name.')
    })
  }

  // The year is operator-chosen and part of the set identity: refused up front, never defaulted.
  if (!year) {
    const error = new Error(
      'This import needs a school year. It identifies a class along with its school, grade, stream and ' +
      'group, so importing without one and adding it later would create every class twice.')
    error.badRequest = true
    error.code = 'YEAR_REQUIRED'
    throw error
  }

  const groups = readGroups(curriculumList)
  // A list that is not grouped at all cannot resolve a single row, so this is a caller-level refusal rather
  // than one error per row -- 500 identical row errors describe the same one fact.
  const blocking = groups.problems.filter(problem => problem.code === 'LIST_NOT_GROUPED')
  if (blocking.length || !groups.grades.length) {
    const error = new Error(
      (blocking[0] && blocking[0].message) ||
      'This group has no curriculum groups, so there is nothing for a class to be. Add a ' +
      'Grade -> Group -> Subject curriculum list first.')
    error.badRequest = true
    error.code = 'CURRICULUM_LIST_NOT_USABLE'
    throw error
  }

  const createdBy = await requireServiceAccountId(db)
  const template = (await requireTemplate(db, CLASS_FORM_ID)).template
  const index = indexLocations(locationList)
  const runId = runIdFor(rows, actor, 'classes')

  // Teachers, by ministry id. Only imported profiles are matched on an id: a profile a device created has
  // no `sisId`, and matching a teacher by name is forbidden outright by the contract.
  const teacherDocs = await readTeacherProfiles(db)
  const teachersBySisId = new Map(teacherDocs.filter(doc => doc.sisId).map(doc => [String(doc.sisId), doc]))

  // Only trusted, unarchived teachers are stamped (core's `deactivatedTeacherIds`); others stay on
  // `teacherProfileIds`. `userTrust` is required from the caller (trust lives in `{group}-devices`).
  const deactivatedTeachers = deactivatedTeacherIds(teacherDocs, userTrust)

  // --- resolve every row, before folding and before any write ---------------------------------------
  const resolved = []
  const refusedRows = new Set()
  const schoolNameProblems = new Map()

  rows.forEach((row, rowIndex) => {
    const school = normalise(row.school)
    const teacherId = normalise(row.teacher)
    const gradeValue = normalise(row.grade)
    const stream = normalise(row.stream)
    const groupValue = normalise(row.group)

    const fail = (code, field, value, message) => {
      addError(report, { row, rowIndex, code, field, value, message })
      refusedRows.add(rowIndex)
    }

    if (!school) return fail('SCHOOL_REQUIRED', 'school', school, 'An assignment row must name a school.')
    const locationPath = resolvePath(index, school)
    if (!locationPath) {
      return fail('SCHOOL_NOT_FOUND', 'school', school,
        `No school in the location list matches "${school}". Import the schools first.`)
    }
    noteSchoolNameMismatch(schoolNameProblems, { row, rowIndex, code: school, path: locationPath, schoolName: row.schoolName })

    if (!teacherId) {
      return fail('TEACHER_REQUIRED', 'teacher', teacherId,
        'An assignment row must name a teacher. A class with nobody assigned reaches no device.')
    }
    const teacher = teachersBySisId.get(teacherId)
    if (!teacher) {
      return fail('TEACHER_NOT_FOUND', 'teacher', teacherId,
        `No imported teacher has the id "${teacherId}". Import the teachers first, or correct the id -- ` +
        'teachers are never matched by name.')
    }

    // All groups of the grade: `*` resolves to a synthetic group (union of every group's formIds) that keys
    // ONE multi-subject class per (school, grade, stream), instead of one class per subject.
    if (groupValue === ALL_GROUPS && !isUngroupedGrade(findGrade(groups, gradeValue))) {
      const grade = findGrade(groups, gradeValue)
      if (!grade) {
        return fail('GRADE_NOT_FOUND', 'grade', gradeValue,
          `No grade in the curriculum list matches "${gradeValue}".`)
      }
      const bound = grade.groups.filter(candidate => candidate.formIds.length)
      if (!bound.length) {
        return fail('GRADE_HAS_NO_CURRICULUM', 'group', groupValue,
          `No group of ${grade.label} binds any curriculum, so a class covering all of them would have ` +
          'nothing to assess. Bind a form to at least one group first.')
      }
      // Union, de-duplicated and in list order: two groups of one grade may legitimately bind the same form
      // (an intake group and the group after it), and a class must not carry it twice.
      const formIds = []
      for (const candidate of bound) {
        for (const formId of candidate.formIds) if (!formIds.includes(formId)) formIds.push(formId)
      }
      resolved.push({
        row, rowIndex, school, stream, locationPath,
        group: {
          id: `${grade.id}:${ALL_GROUPS_SUFFIX}`,
          // Empty on purpose: the `group` name token then contributes nothing and a class comes out as
          // "Grade 2 A" rather than "Grade 2 All groups A". Nothing keys on the label.
          label: '',
          gradeId: grade.id,
          gradeLabel: grade.label,
          formIds,
          allGroups: true,
          memberGroupIds: bound.map(candidate => candidate.id)
        },
        gradeId: grade.id,
        gradeLabel: grade.label,
        teacherProfileId: teacher._id,
        teacherSisId: teacherId,
        schoolLabel: (locationPath[locationPath.length - 1] || {}).label
      })
      return
    }

    const outcome = resolveGroup(groups, gradeValue, groupValue)
    if (outcome.error) {
      // `resolveGroup` already refuses blanks, unknowns and ambiguity with a message naming what the grade
      // does have. Passing its code straight through keeps one explanation of group resolution.
      return fail(outcome.error.code, outcome.error.code.startsWith('GRADE') ? 'grade' : 'group',
        outcome.error.code.startsWith('GRADE') ? gradeValue : groupValue, outcome.error.message)
    }
    const group = outcome.group
    if (!group.formIds.length) {
      return fail('GROUP_HAS_NO_SUBJECT', 'group', groupValue,
        `"${group.label}" binds no curriculum in the curriculum list, so a class there would have nothing ` +
        'to assess. Bind a form to it first.')
    }

    resolved.push({
      row, rowIndex, school, stream, locationPath, group,
      gradeId: group.gradeId, gradeLabel: group.gradeLabel,
      teacherProfileId: teacher._id, teacherSisId: teacherId,
      schoolLabel: (locationPath[locationPath.length - 1] || {}).label
    })
  })

  reportSchoolNameMismatches(report, schoolNameProblems)

  // --- fold rows into sets ---------------------------------------------------------------------------
  const sets = new Map()
  for (const entry of resolved) {
    const key = classKeyFor({
      school: entry.school, gradeId: entry.gradeId, stream: entry.stream,
      groupNodeId: entry.group.id, year, term
    })
    let set = sets.get(key)
    if (!set) {
      set = {
        key,
        school: entry.school,
        schoolLabel: entry.schoolLabel,
        locationPath: entry.locationPath,
        gradeId: entry.gradeId,
        gradeLabel: entry.gradeLabel,
        // What the form's own `grade_number` select offers -- the digits, not the node id.
        gradeNumber: (entry.gradeLabel.match(/\d+/) || [''])[0],
        stream: entry.stream,
        groupNodeId: entry.group.id,
        groupLabel: entry.group.label,
        allGroups: entry.group.allGroups === true,
        memberGroupIds: entry.group.memberGroupIds,
        formIds: entry.group.formIds.slice(),
        year,
        term,
        teacherProfileIds: [],
        teacherSisIds: [],
        rowIndexes: [],
        // A CLASS SPANS ROWS -- one per teacher -- so status is collected across all of them and resolved
        // once the fold is complete. Kept as a set of the distinct values seen, because rows that disagree
        // about whether a class exists is a question for the operator, not something to average.
        statusWanted: new Set(),
        statusUnrecognised: new Set()
      }
      set.className = composeClassName(namePattern, {
        gradeLabel: entry.gradeLabel, stream: entry.stream, groupLabel: entry.group.label
      })
      sets.set(key, set)
    }
    if (!set.teacherProfileIds.includes(entry.teacherProfileId)) {
      set.teacherProfileIds.push(entry.teacherProfileId)
      set.teacherSisIds.push(entry.teacherSisId)
    }
    set.rowIndexes.push(entry.rowIndex)
    const parsed = parseStatus(entry.row)
    if (parsed.unrecognised !== null) set.statusUnrecognised.add(parsed.unrecognised)
    else if (parsed.wanted) set.statusWanted.add(parsed.wanted)
  }

  // The rest of the ladder: create the other groups of the grade EMPTY (promotion needs destinations),
  // with the same teachers as the seeding row; no enrolment changes.
  // Skipped for an all-groups `*` row (one class, no ladder).
  const ladderSets = []
  if (options.createGroupLadder !== false) {
    for (const set of [...sets.values()]) {
      if (set.allGroups) continue
      for (const sibling of groupsForGrade(groups, set.gradeId)) {
        if (sibling.id === set.groupNodeId) continue
        // A group binding no curriculum cannot be a class -- same rule the named row is held to.
        if (!sibling.formIds.length) continue
        const key = classKeyFor({
          school: set.school, gradeId: set.gradeId, stream: set.stream,
          groupNodeId: sibling.id, year, term
        })
        // A rung the file named itself wins: it carries that row's own teachers and its enrolment.
        if (sets.has(key)) continue
        const ladder = Object.assign({}, set, {
          key,
          groupNodeId: sibling.id,
          groupLabel: sibling.label,
          formIds: sibling.formIds.slice(),
          teacherProfileIds: set.teacherProfileIds.slice(),
          teacherSisIds: set.teacherSisIds.slice(),
          // Not enrolled into. The enrolment pass below skips these entirely.
          ladder: true,
          className: composeClassName(namePattern, {
            gradeLabel: set.gradeLabel, stream: set.stream, groupLabel: sibling.label
          })
        })
        sets.set(key, ladder)
        ladderSets.push(ladder)
      }
    }
  }

  // Streams per (school, grade), for the single-stream fallback: with exactly one stream a child needs no
  // `section`; with two or more, a child without one cannot be placed and is reported.
  const streamsByGradeAtSchool = new Map()
  // Groups each (school, grade, stream) offers, and which are alternatives: tells STRANDED (names a group
  // the file never offers) from UNDECIDED (names nothing where two alternatives exist).
  const groupsOfferedByStream = new Map()
  for (const set of sets.values()) {
    const gradeKey = `${set.school}::${set.gradeId}`
    if (!streamsByGradeAtSchool.has(gradeKey)) streamsByGradeAtSchool.set(gradeKey, new Set())
    streamsByGradeAtSchool.get(gradeKey).add(set.stream)

    // Ladder rungs are excluded on purpose: a synthesised destination is somewhere a child may LATER be
    // promoted to, never somewhere this file starts her, so counting it here would silently accept a
    // starting group nobody teaches.
    if (set.ladder) continue
    set.streamKey = `${set.school}::${set.gradeId}::${set.stream}`
    if (!groupsOfferedByStream.has(set.streamKey)) groupsOfferedByStream.set(set.streamKey, new Set())
    groupsOfferedByStream.get(set.streamKey).add(set.groupNodeId)
  }

  // `groupNodeId -> the other groups of this stream sharing its exclusive set`. Empty when the list
  // declares no sets, which is what keeps a parallel-subject deployment byte-for-byte unchanged.
  const exclusiveSets = curriculumList ? exclusiveSetIndex(groups) : new Map()
  const exclusiveSiblings = new Map()
  for (const [, offered] of groupsOfferedByStream) {
    const bySetKey = new Map()
    for (const groupNodeId of offered) {
      const declared = exclusiveSets.get(groupNodeId)
      if (!declared) continue
      if (!bySetKey.has(declared.setKey)) bySetKey.set(declared.setKey, new Set())
      bySetKey.get(declared.setKey).add(groupNodeId)
    }
    for (const [, members] of bySetKey) {
      if (members.size < 2) continue
      for (const groupNodeId of members) exclusiveSiblings.set(groupNodeId, members)
    }
  }

  // --- existing classes and children ----------------------------------------------------------------
  const existingClasses = await readRosterClasses(db)
  const classByKey = new Map(existingClasses.filter(doc => doc.rosterClassKey).map(doc => [doc.rosterClassKey, doc]))

  const cores = await readStudentCores(db)
  const coresBySchoolGrade = new Map()
  for (const core of cores) {
    const schoolCode = (core.location && core.location.School) || ''
    const grade = normalise(valueOf(core, 'grade'))
    const gradeKey = `${schoolCode}::${grade}`
    if (!coresBySchoolGrade.has(gradeKey)) coresBySchoolGrade.set(gradeKey, [])
    coresBySchoolGrade.get(gradeKey).push(core)
  }

  // --- plan the classes -----------------------------------------------------------------------------
  const plannedClasses = []
  // Counted, not derived from `plannedClasses`, because a RESTORE has to be counted too and an un-archived
  // class carries no flag to spot it by. The route gates the access reconcile on this: a status the roster
  // recorded and never recomputed delivery for is a deactivation that did not happen.
  const statusChanges = { archived: 0, restored: 0 }
  // Counts sets that only gained a teacher: `after-import.js` reads it to choose the wide reconcile pass
  // (the cores-only pass would give her the children but not their assessments).
  const teacherChanges = { classes: 0, added: 0, removed: 0 }
  let classesLosingTeachers = 0
  const setSummaries = []

  /**
   * Form-level findings are reported once per run, keyed by code and field, not once per set.
   */
  const FORM_LEVEL = ['CLASS_TEMPLATE_HAS_NO_FIELDS', 'NO_CURRICULUM_INPUT']
  const saidAboutTheForm = new Set()
  const addFinding = (finding, firstRow, rowIndex) => {
    if (FORM_LEVEL.includes(finding.code)) {
      const key = `${finding.code}::${finding.field || ''}`
      if (saidAboutTheForm.has(key)) return
      saidAboutTheForm.add(key)
    }
    addWarning(report, Object.assign({ row: firstRow, rowIndex }, finding))
  }

  for (const set of sets.values()) {
    const existing = classByKey.get(set.key)
    const firstRow = rows[set.rowIndexes[0]]
    const rowIndex = set.rowIndexes[0]

    // --- resolve the set's status ------------------------------------------------------------------
    //
    // A ladder rung is synthesised, not stated by any row, so it inherits nothing and stays as it is.
    const wantedWords = set.statusWanted ? [...set.statusWanted] : []
    let wantedStatus = null
    if (set.ladder !== true) {
      if (set.statusUnrecognised && set.statusUnrecognised.size) {
        for (const token of set.statusUnrecognised) {
          addError(report, {
            row: firstRow, rowIndex, code: 'STATUS_UNRECOGNISED', field: 'status', value: token,
            message: `"${token}" is not a status this import understands. Use "active" or "tobedeleted" ` +
              '(a blank cell means active). It was NOT read as active.'
          })
        }
        continue
      }
      if (wantedWords.length > 1) {
        // Two rows of one class disagreeing about whether it exists cannot be resolved by picking one:
        // "active wins" silently keeps a class somebody retired, "inactive wins" silently retires a class
        // another row says is running. Refused so the operator fixes the file.
        addError(report, {
          row: firstRow, rowIndex, code: 'STATUS_CONFLICT', field: 'status',
          value: wantedWords.join(', '),
          message: `The rows for "${set.className}" disagree about its status (${wantedWords.join(', ')}). ` +
            'A class is one thing: every row naming it has to say the same. Nothing was changed.'
        })
        continue
      }
      wantedStatus = wantedWords[0] || null
    }
    // Read again by the enrolment loop below, which is a second pass over the same sets.
    set.wantedStatus = wantedStatus
    // A ladder rung is not a row: counting it would break the row-count reconciliation; reported as `ladderClasses`.
    const isLadder = set.ladder === true
    const tally = outcome => { if (!isLadder) count(report, outcome) }
    const diff = entry => { if (!isLadder) addDiff(report, entry) }

    if (existing) {
      const changes = []
      const storedTeachers = Array.isArray(existing.teacherProfileIds) ? existing.teacherProfileIds : []
      // The file is the truth for every class it names: a re-import replaces that class's teachers.
      // A class the file does not name is never visited.
      const fileTeachers = set.teacherProfileIds.slice()
      const addedTeachers = fileTeachers.filter(id => !storedTeachers.includes(id))
      const removedTeachers = storedTeachers.filter(id => !fileTeachers.includes(id))
      if (addedTeachers.length || removedTeachers.length) {
        changes.push({ field: 'teacherProfileIds', from: storedTeachers.length, to: fileTeachers.length })
        // Finding 75: the reason `afterClassImport` must run the WIDE pass rather than cores-only -- and a
        // removal needs it as much as an addition, or the removed teacher keeps the children's work.
        teacherChanges.classes++
        teacherChanges.added += addedTeachers.length
        teacherChanges.removed += removedTeachers.length
        if (removedTeachers.length) classesLosingTeachers++
      }
      // `teacherProfileIds` keeps departed teachers on purpose; `accessUserIds` is what delivers, so the
      // deactivated are subtracted from it. A class with no `accessUserIds` counts as changed, so it gets rewritten.
      const deliverable = fileTeachers.filter(id => !deactivatedTeachers.has(id))
      const storedAccess = Array.isArray(existing.accessUserIds) ? existing.accessUserIds : []
      const accessDrifted = storedAccess.length !== deliverable.length
        || deliverable.some(id => !storedAccess.includes(id))
      if (accessDrifted) {
        changes.push({ field: 'accessUserIds', from: storedAccess.length, to: deliverable.length })
      }
      const storedName = normalise(valueOf(existing, 'class_name'))
      if (storedName !== set.className) {
        changes.push({ field: 'class_name', from: storedName, to: set.className })
      }
      const statusChange = statusDiff(existing, wantedStatus)
      if (statusChange) {
        changes.push(statusChange)
        if (statusChange.to === INACTIVE) statusChanges.archived++
        else statusChanges.restored++
      }

      if (!changes.length) {
        tally(OUTCOME.UNCHANGED)
      } else {
        diff({
          row: firstRow, rowIndex, kind: 'updated', sourcedId: set.key, name: set.className, changes
        })
        tally(OUTCOME.UPDATED)
        const updated = JSON.parse(JSON.stringify(existing))
        updated.teacherProfileIds = fileTeachers
        updated.accessUserIds = deliverable.slice()
        setInputValue(updated, 'class_name', set.className)
        applyStatus(updated, wantedStatus)
        updated.importRunId = runId
        plannedClasses.push({ set, doc: updated, isNew: false })
      }
      set.classId = existing._id
    } else {
      const built = buildClass({
        template, set, createdBy, groupId, importRunId: runId, now, newId, classFieldPolicy
      })
      // Same subtraction as the update branch, for the same reason (finding 76): a file may name a teacher
      // who has since been archived or blocked, and a class created today must not be born delivering to
      // her. `teacherProfileIds` keeps her -- the assignment happened.
      built.doc.accessUserIds = built.doc.accessUserIds.filter(id => !deactivatedTeachers.has(id))
      if (built.doc.teacherProfileIds.length) {
        teacherChanges.classes++
        teacherChanges.added += built.doc.teacherProfileIds.length
      }
      for (const finding of built.findings) addFinding(finding, firstRow, rowIndex)
      // A class created already archived: the file describes it and says it is over. It still counts, so the
      // reconcile runs and nothing is delivered for it.
      if (applyStatus(built.doc, wantedStatus)) statusChanges.archived++
      diff({
        row: firstRow, rowIndex, kind: 'created', sourcedId: set.key, name: set.className, changes: []
      })
      tally(OUTCOME.CREATED)
      plannedClasses.push({ set, doc: built.doc, isNew: true })
      set.classId = built.doc._id
    }
  }

  // --- plan the enrollments -------------------------------------------------------------------------
  //
  // One function, one call site. Multi-group enrollment is a change to how `classId` is written, and it has
  // to be changeable in one place rather than wherever a class happens to be created.
  const enrollments = new Map()   // core._id -> {core, add: [], keep: [], move: []}
  const placedChoices = []

  for (const set of sets.values()) {
    // A ladder rung is a DESTINATION, not a placement. It exists so a promotion has somewhere to land,
    // and it stays empty until one happens -- enrolling into it here would put every child of the stream
    // into every group at once, which is the opposite of what the operator chose on the row.
    if (set.ladder) continue
    // An archived class takes no children (no Teach view renders it); existing enrolment is left alone.
    if (set.wantedStatus === INACTIVE) {
      addWarning(report, {
        row: rows[set.rowIndexes[0]], rowIndex: set.rowIndexes[0], code: 'CLASS_ARCHIVED_NOT_ENROLLED',
        field: 'status', value: set.className,
        message: `"${set.className}" is marked inactive in the file, so it was archived and NO children ` +
          'were enrolled into it. It stops appearing on the tablets; the class and its records stay on the ' +
          'server, and re-importing the rows as active brings it back. Children already enrolled keep the ' +
          'enrolment they have -- moving them is a placement, not something a status column decides.'
      })
      continue
    }
    const gradeKey = `${set.school}::${set.gradeId}`
    const streamCount = (streamsByGradeAtSchool.get(gradeKey) || new Set()).size
    // The grade nodes are `grade2`/`grade3` but a child's `grade` input holds `"2"`. Match on the digits,
    // and fall back to the node id for a deployment whose grade values are node ids.
    const gradeNumber = set.gradeNumber
    const candidates = (coresBySchoolGrade.get(`${set.school}::${gradeNumber}`) || [])
      .concat(coresBySchoolGrade.get(`${set.school}::${set.gradeId}`) || [])

    const children = []
    for (const core of candidates) {
      const section = normalise(valueOf(core, 'section'))
      if (streamCount > 1) {
        if (!section) continue          // reported below, once per set, not once per child
        if (section.toLowerCase() !== set.stream.toLowerCase()) continue
      } else if (section && set.stream && section.toLowerCase() !== set.stream.toLowerCase()) {
        // One stream in the file but the child names a different one. Trust the child's record: it is more
        // specific than an assignment sheet that only had one stream to give.
        continue
      }
      // The child's own starting group picks which of her stream's classes she joins; blank joins every group.
      // An all-groups set ignores it: the synthetic `<gradeId>:all` group matches no declared id.
      const startingGroup = normalise(core.rosterStartingGroup)
      if (startingGroup && !set.allGroups && startingGroup !== set.groupNodeId) continue
      children.push(core)
    }

    // Children whose starting group no row offers fall out of every set silently;
    // `SET_HAS_NO_CHILDREN` fires only when a set is completely empty, so report them here.
    if (!set.allGroups) {
      const streamCandidates = candidates.filter(core => {
        const section = normalise(valueOf(core, 'section'))
        if (streamCount > 1) return !!section && section.toLowerCase() === set.stream.toLowerCase()
        return !section || !set.stream || section.toLowerCase() === set.stream.toLowerCase()
      })
      const stranded = streamCandidates.filter(core => {
        const startingGroup = normalise(core.rosterStartingGroup)
        return startingGroup && !groupsOfferedByStream.get(set.streamKey).has(startingGroup)
      })
      if (stranded.length) {
        addUnsafe(report, {
          row: rows[set.rowIndexes[0]], rowIndex: set.rowIndexes[0],
          code: 'CHILD_STARTING_GROUP_NOT_IN_FILE', field: 'startingGroup', value: set.stream,
          message: `${stranded.length} child(ren) of ${set.gradeLabel}${set.stream ? ` stream ${set.stream}` : ''} ` +
            `at ${set.schoolLabel} name a starting group that no row of this file gives them ` +
            `(${[...new Set(stranded.map(core => normalise(core.rosterStartingGroup)))].join(', ')}). ` +
            'They would be enrolled in nothing. Add a row for that group, or correct the students\' ' +
            'startingGroup column and re-import the students.'
        })
      }
    }

    // Two exclusive alternatives and a child naming neither would be enrolled in both (incoherent).
    // Keyed on the shared `setKey` only, never on content's `order` or `intake` fields.
    const siblingSet = exclusiveSiblings.get(set.groupNodeId)
    if (siblingSet && !set.allGroups) {
      const undeclared = children.filter(core => !normalise(core.rosterStartingGroup)).length
      if (undeclared) {
        addUnsafe(report, {
          row: rows[set.rowIndexes[0]], rowIndex: set.rowIndexes[0],
          code: 'EXCLUSIVE_SET_NEEDS_STARTING_GROUP', field: 'startingGroup', value: set.groupNodeId,
          message: `${set.gradeLabel}${set.stream ? ` stream ${set.stream}` : ''} at ${set.schoolLabel} is ` +
            `given ${siblingSet.size} groups that are alternatives to one another (${[...siblingSet].join(', ')}), ` +
            `and ${undeclared} of its children name no starting group. They would be enrolled in ALL of ` +
            'them at once, which cannot be true. Add a startingGroup column to the student file naming ' +
            'which one each child begins in, and re-import the students.'
        })
      }
    }

    const unplaceable = streamCount > 1
      ? candidates.filter(core => !normalise(valueOf(core, 'section'))).length
      : 0

    if (unplaceable) {
      // UNSAFE, not a bare warning (D6): a child a stream file cannot place is a child left out of every
      // register, and "empty classes or unassigned kids should fail during import". Refuses the batch by
      // default; `allowUnsafe` is the deliberate override for an operator who is fixing the student file next.
      addUnsafe(report, {
        row: rows[set.rowIndexes[0]], rowIndex: set.rowIndexes[0],
        code: 'CHILD_HAS_NO_STREAM', field: 'stream', value: set.stream,
        message: `${set.gradeLabel} at ${set.schoolLabel} has ${streamCount} streams in this file, and ` +
          `${unplaceable} of its children have no stream on their own record, so they cannot be placed in ` +
          'one of them. Add a stream column to the student file and re-import the students.'
      })
    }

    if (!children.length) {
      // A warning, not unsafe (classes before children is normal); names the school code, since a wrong code is the other cause.
      addWarning(report, {
        row: rows[set.rowIndexes[0]], rowIndex: set.rowIndexes[0],
        code: 'SET_HAS_NO_CHILDREN', field: 'stream', value: set.stream,
        message: `"${set.className}" at ${set.schoolLabel} (${set.school}) has no children yet: no imported ` +
          `child is at that school in ${set.gradeLabel}${set.stream ? ` stream ${set.stream}` : ''}. ` +
          `${set.teacherProfileIds.length} teacher(s) will see an empty register until that school's ` +
          'students are imported. If students are already imported, check the school code.'
      })
    }

    for (const core of children) {
      let plan = enrollments.get(core._id)
      if (!plan) {
        plan = { core, current: declaredEnrolmentsOf(core), add: [], elsewhere: [], assigned: [] }
        enrollments.set(core._id, plan)
      }
      if (plan.current === null) {
        // The identity form has no `classId` at all, so this content set does not express enrollment this
        // way. Silently doing nothing would report a successful import that enrolled nobody.
        continue
      }
      // Every class this file places her in, held-already or not. `newyear` keeps exactly this set, so a
      // re-asserted current enrolment must be recorded here or it would be dropped as if the file omitted it.
      if (!plan.assigned.includes(set.classId)) plan.assigned.push(set.classId)
      if (plan.current.includes(set.classId) || plan.add.includes(set.classId)) continue

      // Already in a class that is NOT one this file assigns her to. The only per-child decision here.
      const otherClasses = plan.current.filter(id => id !== set.classId)
      if (otherClasses.length && placedPolicy === 'keep') {
        plan.elsewhere.push({ classId: set.classId, held: otherClasses })
        continue
      }
      plan.add.push(set.classId)
    }
  }

  let coresWithoutClassId = 0
  for (const plan of enrollments.values()) {
    if (plan.current === null) { coresWithoutClassId++; continue }
    for (const held of plan.elsewhere) {
      placedChoices.push({
        studentId: plan.core._id,
        sisId: plan.core.sisId,
        name: normalise(valueOf(plan.core, 'student_name')),
        heldClassIds: held.held,
        wouldJoin: held.classId
      })
    }
  }

  if (coresWithoutClassId) {
    addWarning(report, {
      code: 'NO_ENROLLMENT_FIELD', field: 'classId',
      message: `${coresWithoutClassId} student record(s) have no classId input, so they cannot be enrolled. ` +
        'This content set expresses enrollment some other way, or those records were built from a stale ' +
        'template.'
    })
  }

  if (placedChoices.length && placedPolicy === 'keep') {
    addWarning(report, {
      code: 'CHILDREN_ALREADY_PLACED', field: 'classId',
      message: `${placedChoices.length} child(ren) are already in a different class and were left where ` +
        'they are. Choose "add" to also place them in this class, or "replace" to move them out of their other class, ' +
        'or "check" to list them without changing anything. ' +
        'This is the one case an import does not refuse outright -- it is a decision about a named child.'
    })
  }

  // `newyear` DROPS enrolments the file did not re-assert. That is the point of the policy, but it is
  // destructive, so it is said out loud rather than buried in a count -- an operator who chose it on a
  // partial mid-year file would otherwise unenrol children from subjects simply absent from this sheet.
  if (placedPolicy === 'newyear') {
    const removed = [...enrollments.values()].filter(plan =>
      plan.current !== null &&
      enrolmentRemovals(resolveNextEnrolment(plan, placedPolicy), plan.current).length).length
    if (removed) {
      addWarning(report, {
        code: 'NEWYEAR_ENROLMENTS_DROPPED', field: 'classId',
        message: `${removed} child(ren) will be REMOVED from classes this file does not list, because the ` +
          'New Year policy makes each child\'s enrolment exactly what this file assigns. Use this only on a ' +
          'full year-rollover file that lists every subject -- on a partial file it unenrols children from ' +
          'the subjects it happens to omit.'
      })
    }
  }

  // A re-import REPLACES a named class's teachers, so a teacher dropped from the file loses those children.
  // That is the rule, but it is a removal, so it is said out loud on the dry run rather than found afterwards.
  if (teacherChanges.removed) {
    addWarning(report, {
      code: 'CLASS_TEACHERS_REPLACED', field: 'teacher',
      message: `${teacherChanges.removed} teacher assignment(s) will be REMOVED from ${classesLosingTeachers} ` +
        'class(es), because this file names those classes without them. A re-import replaces the teachers of ' +
        'every class it lists. Check the file lists every teacher who should keep each class.'
    })
  }

  // Children left with no class: every child at a school and grade this file covers whose enrolment
  // would be empty after this run, whatever the cause. Children outside the file's schools and grades are not judged.
  const coveredKeys = new Set()
  for (const set of sets.values()) {
    if (set.ladder) continue
    coveredKeys.add(`${set.school}::${set.gradeNumber}`)
    coveredKeys.add(`${set.school}::${set.gradeId}`)
  }
  const coveredCores = new Set()
  for (const key of coveredKeys) for (const core of coresBySchoolGrade.get(key) || []) coveredCores.add(core)
  const childrenWithoutClass = []
  for (const core of coveredCores) {
    if (statusOf(core) === INACTIVE) continue   // either flag -- the editor's Archive button sets only `archived`
    const current = declaredEnrolmentsOf(core)
    if (current === null) continue        // reported as NO_ENROLLMENT_FIELD
    const plan = enrollments.get(core._id)
    const next = plan ? resolveNextEnrolment(plan, placedPolicy) : current
    if (next.length) continue
    childrenWithoutClass.push({
      studentId: core._id,
      sisId: core.sisId,
      name: normalise(valueOf(core, 'student_name')),
      school: (core.location && core.location.School) || '',
      grade: normalise(valueOf(core, 'grade')),
      stream: normalise(valueOf(core, 'section'))
    })
  }
  if (childrenWithoutClass.length) {
    const named = childrenWithoutClass.slice(0, 10)
      .map(child => `${child.name || '(no name)'} (${child.sisId || child.studentId})`)
    const more = childrenWithoutClass.length - named.length
    addWarning(report, {
      code: 'CHILD_WITHOUT_CLASS', field: 'classId',
      message: `${childrenWithoutClass.length} child(ren) at the schools and grades in this file would be in NO ` +
        `class after it: ${named.join(', ')}${more ? `, and ${more} more` : ''}. No teacher will see them. ` +
        'Check their stream and starting group, or add a row for the class they belong in.'
    })
  }

  // Every row is accounted for by its SET's outcome, so a set of four rows counts once and the other three
  // are `unchanged` -- they described a class that the first row already created.
  const rowsCountedBySet = new Set()
  for (const set of sets.values()) rowsCountedBySet.add(set.rowIndexes[0])
  const followerRows = resolved.filter(entry => !rowsCountedBySet.has(entry.rowIndex)).length
  for (let i = 0; i < followerRows; i++) count(report, OUTCOME.UNCHANGED)

  finalize(report, rows.length)

  // What archiving takes away: an archived class stops delivering, so its teachers lose its children.
  // Counts are reported on the dry run, taken from current enrolment (the file's rows enrol no one into it).
  const deactivating = plannedClasses.filter(entry => entry.doc && statusOf(entry.doc) === INACTIVE)
  const deactivatingIds = new Set(deactivating.map(entry => entry.doc._id))
  const deactivationTeachers = new Set()
  for (const entry of deactivating) {
    for (const id of (entry.doc.teacherProfileIds || [])) deactivationTeachers.add(id)
  }
  const deactivationStudents = deactivatingIds.size === 0 ? 0 : cores.filter(core =>
    declaredEnrolmentsOf(core) && declaredEnrolmentsOf(core).some(classId => deactivatingIds.has(classId))
  ).length

  // Name AND school: two classes can share a name across schools, and the preview must tell them apart.
  const classNames = new Map(existingClasses.map(doc => [doc._id, { className: normalise(valueOf(doc, 'class_name')), schoolCode: doc.schoolCode || '' }]))
  for (const set of sets.values()) if (set.classId) classNames.set(set.classId, { className: set.className, schoolCode: set.school || '' })
  const named = classId => Object.assign({ classId, className: '', schoolCode: '' }, classNames.get(classId))
  const moves = []
  for (const plan of enrollments.values()) {
    if (plan.current === null || !EXACT_POLICIES.includes(placedPolicy)) continue
    const next = resolveNextEnrolment(plan, placedPolicy)
    const leaves = enrolmentRemovals(next, plan.current)
    if (!leaves.length) continue
    moves.push({
      studentId: plan.core._id,
      sisId: plan.core.sisId,
      name: normalise(valueOf(plan.core, 'student_name')),
      leaves: leaves.map(named),
      joins: next.filter(classId => !plan.current.includes(classId)).map(named)
    })
  }

  const result = {
    report,
    importRunId: runId,
    statusChanges: Object.assign({}, statusChanges, { total: statusChanges.archived + statusChanges.restored }),
    // Finding 75 — read by `after-import.js` to choose the reconcile. Reported rather than hidden so an
    // operator can see why a run did the expensive pass.
    teacherChanges: Object.assign({}, teacherChanges, { total: teacherChanges.classes }),
    // Present on the DRY RUN too -- that is the whole point of it.
    deactivation: {
      classes: deactivating.length,
      teachers: deactivationTeachers.size,
      students: deactivationStudents,
      classIds: [...deactivatingIds],
      note: deactivating.length === 0
        ? undefined
        : `${deactivating.length} class(es) are marked inactive, so ${deactivationTeachers.size} teacher(s) ` +
          `stop receiving ${deactivationStudents} child(ren). Reversible: re-import them as active. ` +
          'Copies already synced to a tablet stay there until that device is re-onboarded.'
    },
    year,
    term: term || undefined,
    namePattern,
    placedPolicy,
    // Reported for the same reason the student import reports its policy: a deployment that needs a
    // different one should find out by reading its own dry run.
    classFieldPolicy: { policy: classFieldPolicy, isDefault: classFieldsAreDefault },
    // The sets the file described; ladder rungs are listed separately so operators can match rows.
    sets: [...sets.values()].filter(set => !set.ladder).map(set => ({
      key: set.key,
      className: set.className,
      school: set.school,
      schoolLabel: set.schoolLabel,
      grade: set.gradeLabel,
      stream: set.stream,
      // What the screen shows for the group column. An all-groups class has no group label of its own.
      group: set.allGroups ? `All ${(set.memberGroupIds || []).length} groups` : set.groupLabel,
      groupNodeId: set.groupNodeId,
      allGroups: set.allGroups === true,
      curriculum: set.formIds,
      teachers: set.teacherSisIds,
      // Resolved profile ids, for the New Year summary: which teachers teach in the new period.
      teacherProfileIds: set.teacherProfileIds.slice(),
      rows: set.rowIndexes.map(index => index + 1),
      classId: set.classId,
      // The `children` count below already reflects the starting-group split, because it counts the
      // enrolment PLANS. This names the alternatives so the screen can say WHY two classes on one stream
      // have different children -- a count that halved with no visible reason reads as a bug.
      exclusiveAlternatives: exclusiveSiblings.has(set.groupNodeId)
        ? [...exclusiveSiblings.get(set.groupNodeId)].filter(id => id !== set.groupNodeId)
        : undefined,
      children: [...enrollments.values()].filter(plan =>
        (plan.current || []).includes(set.classId) || plan.add.includes(set.classId)).length
    })),
    placedChoices,
    // Who would be in no register after this run -- the list behind CHILD_WITHOUT_CLASS.
    childrenWithoutClass,
    // Shown in the preview and blocking Apply. Non-row reasons the batch is refused.
    blockers,
    curriculumProblems: groups.problems,
    wouldWriteClasses: plannedClasses.length,
    // A core is written when its resolved enrolment differs from what it holds -- which under `newyear`
    // includes a child whose only change is being REMOVED from a class the file did not re-assert.
    wouldEnroll: [...enrollments.values()].filter(plan =>
      plan.current !== null && enrolmentChanged(resolveNextEnrolment(plan, placedPolicy), plan.current)).length,
    wouldUnenroll: moves.filter(move => move.leaves.length).length,
    // Every child whose classes this run changes by REMOVAL, named, with what she leaves and joins: the
    // explicit list an operator confirms before Apply (owner ruling, #67). Empty for add-only policies.
    moves,
    // Said out loud: this run creates classes the file did not ask for. An operator who counted rows and
    // got seven times as many classes would be right to distrust the whole import.
    ladderClasses: ladderSets.length,
    ladderNote: ladderSets.length
      ? `${ladderSets.length} further class(es) are created EMPTY so that promotion has somewhere to ` +
        'land: the groups of a grade are a progression, and a child moved out of the group named on the ' +
        'row needs the next one to exist. No child is enrolled in them -- children go only into the ' +
        'group the row named. Same teachers, so a promoted child stays with her teacher.'
      : undefined,
    applied: false,
    written: 0
  }

  // A blocker refuses exactly as an error does. `allowUnsafe` deliberately does NOT override one: it exists
  // for a judgement call about data, and a pattern naming a token that does not exist is not a judgement call.
  const refuse = blockers.length > 0 || report.errors.length > 0 ||
    (!options.allowUnsafe && report.unsafe.length > 0)
  if (options.dryRun || refuse) return result
  if (placedPolicy === 'check') {
    result.checkedOnly = true
    return result
  }
  // Nothing to do only when no class is written AND no core's enrolment changes -- a `newyear` run can
  // change an enrolment by REMOVAL alone (empty `add`), so the check is `enrolmentChanged`, not `add.length`.
  const anyEnrolmentChange = [...enrollments.values()].some(plan =>
    plan.current !== null && enrolmentChanged(resolveNextEnrolment(plan, placedPolicy), plan.current))
  // A `newyear` run is never a no-op: the route archives last term's classes and locks teachers only on an
  // APPLIED run, and that work lies outside this file. So it goes on through (writing nothing) to `applied`.
  if (!plannedClasses.length && !anyEnrolmentChange && placedPolicy !== 'newyear') return result

  // The audit doc is written in two passes: before any data write (traceable if the run dies), and after,
  // recording what actually happened (every class and enrolment touched, and any failure).
  const runDocId = `roster-run:${runId}`
  const baseRunDoc = {
    _id: runDocId,
    type: 'roster-run',
    entity: 'classes',
    startedAt: now,
    actor,
    year,
    term: term || undefined,
    namePattern,
    placedPolicy
  }
  // runIdFor is clock-free, so re-running the same file yields the same id — carry the current _rev so each
  // pass (and a whole retried run) overwrites its own prior audit doc rather than 409ing on a plain create.
  async function putRun (fields) {
    const doc = Object.assign({}, baseRunDoc, fields)
    try { doc._rev = (await db.get(runDocId))._rev } catch (error) { if (error.status !== 404) throw error }
    await db.put(doc)
  }

  await putRun({
    status: 'started',
    // What this run INTENDS to do -- superseded by the completed record below, kept so a crash between the
    // two passes is still legible as "started but did not finish".
    plannedCounts: {
      classes: plannedClasses.length,
      enrolments: [...enrollments.values()].filter(plan =>
        plan.current !== null && enrolmentChanged(resolveNextEnrolment(plan, placedPolicy), plan.current)).length
    }
  })

  const failures = []
  // What this run actually wrote, in write order: the trace a rollback reads. Enrolment writes are recorded
  // here, not only classes, because they mutate student cores and undoing an import means undoing them too.
  const touched = []
  // Enrollments are written after the classes, never before, and never for a class that failed: a `classId`
  // pointing at a document that does not exist is a child enrolled in nothing, and it looks identical to a
  // successful import.
  const failedClassIds = new Set()
  for (const plan of plannedClasses) {
    try {
      await db.put(plan.doc)
      touched.push({ _id: plan.doc._id, action: plan.isNew ? 'created' : 'updated',
        stage: 'class', rosterClassKey: plan.set.key })
    } catch (error) {
      failedClassIds.add(plan.doc._id)
      failures.push({ classKey: plan.set.key, className: plan.set.className, stage: 'class', message: error.message })
    }
  }

  let enrolled = 0
  let unenrolled = 0
  for (const plan of enrollments.values()) {
    if (plan.current === null) continue
    // The resolved holding under the policy: add-only for keep/move, exactly-the-file for newyear. A class
    // whose own write failed above is excluded, so a child is never enrolled in a class that does not exist.
    const next = resolveNextEnrolment(plan, placedPolicy, failedClassIds)
    if (!enrolmentChanged(next, plan.current)) continue
    const removals = enrolmentRemovals(next, plan.current).length
    try {
      const doc = JSON.parse(JSON.stringify(plan.core))
      // A single value stays a single value, so a deployment that never assigns two groups keeps exactly
      // the document shape it has today and the existing view emits exactly one row for it. `next` is never
      // empty here: a child only enters this map by being a child of some set, so she keeps ≥1 enrolment.
      setInputValue(doc, 'classId', next.length === 1 ? next[0] : next)
      doc.importRunId = runId
      await db.put(doc)
      enrolled++
      if (removals) unenrolled++
      touched.push({ _id: doc._id, action: 'enrolled', stage: 'enrollment', removals })
    } catch (error) {
      failures.push({ studentId: plan.core._id, stage: 'enrollment', message: error.message })
    }
  }

  // The second pass: what actually happened. `touched` and `counts` now reflect the writes, not the plan, so
  // a partly-failed run leaves an honest record.
  const classesFailed = failures.filter(failure => failure.stage === 'class').length
  const enrolmentsFailed = failures.filter(failure => failure.stage === 'enrollment').length
  await putRun({
    status: failures.length ? 'partial' : 'completed',
    counts: {
      classesWritten: plannedClasses.length - classesFailed,
      classesFailed,
      enrolled,
      unenrolled,
      enrolmentsFailed
    },
    touched,
    failures: failures.length ? failures : undefined
  })

  result.applied = true
  result.written = plannedClasses.length - failures.filter(failure => failure.stage === 'class').length
  result.enrolled = enrolled
  result.unenrolled = unenrolled
  if (failures.length) {
    result.failures = failures
    result.failureNote = 'Some writes did not complete. Re-running is safe: classes match on their own key ' +
      'and an enrollment is only added when it is absent.'
  }
  return result
}

module.exports = {
  ALL_GROUPS,
  CLASS_FORM_ID,
  STUDENT_FORM_ID,
  PLACED_POLICIES,
  DEFAULT_PLACED_POLICY,
  NAME_TOKENS,
  DEFAULT_NAME_PATTERN,
  classKeyFor,
  checkNamePattern,
  composeClassName,
  setCurriculum,
  declaredEnrolmentsOf,
  buildClass,
  importClasses
}
