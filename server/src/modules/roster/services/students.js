/**
 * The student import: canonical rows in, student cores and annexes out.
 *
 * Orchestration only (rules live in `field-policy`, `student-duplicates`, `student-core`, `template-store`): nothing silently dropped,
 * duplicates detected before the first apply, `accessUserIds` left to the reconciler. Matching is by `sisId` only, never by name.
 */

const crypto = require('crypto')

const { flatten } = require('./loc-tree')
const { findSiblingTwin } = require('./location-merge')
const { templateFieldPolicy, policyConflicts, splitRow } = require('./field-policy')
const { readGroups, groupIdSet } = require('./curriculum-groups')
const { findDuplicates, fullName, displayName } = require('./student-duplicates')
const { requireTemplate } = require('./template-store')
const { requireServiceAccountId } = require('./service-account')
const { parseStatus, statusDiff, applyStatus, INACTIVE } = require('./record-status')
const { readStudentCores, readAnnexesByCoreId } = require('./roster-repository')
const {
  buildStudentCore, buildStudentAnnex, diffStudentCore, applyToExistingCore,
  diffStudentAnnex, applyToExistingAnnex, eachInput
} = require('./student-core')
const {
  createReport, count, addError, addWarning, addDiff, finalize, OUTCOME
} = require('./report')

const STUDENT_FORM_ID = 'student-registration'
const ANNEX_FORM_ID = 'student-annex'

/**
 * Problems that are a property of a field, not a row: counted and reported once, so row-specific warnings stay findable.
 */
const FIELD_LEVEL_CODES = ['FIELD_NOT_IN_TEMPLATE']

const FIELD_PROBLEM_MESSAGE = {
  FIELD_NOT_IN_POLICY: (field, rows, total) =>
    `"${field}" is not an input on the student-registration or student-annex template, so it was ignored ` +
    `in ${describeRows(rows, total)}. Add the input to the form and regenerate its template to import it.`,
  FIELD_NOT_IN_TEMPLATE: (field, rows, total) =>
    `The identity form has no input named "${field}", so the value was not written in ` +
    `${describeRows(rows, total)}. Either the field policy names a field this form does not collect, or ` +
    'the template is stale.',
  ANNEX_BLANK_IN_FILE: (field, rows, total) =>
    `"${field}" is blank in the file but already has a value on the contact record in ` +
    `${describeRows(rows, total)}, so the value on the record was LEFT AS IT IS. A blank cell means "this ` +
    'file says nothing here", never "delete it" -- so a column you meant to fill, or one that lost its ' +
    'values on the way out of a spreadsheet, shows up here as rows the import chose not to touch.',
  ANNEX_VALUE_REPLACED: (field, rows, total) =>
    `"${field}" already had a different value on the contact record in ${describeRows(rows, total)}, and ` +
    'the file\'s value REPLACED it. The file is the register of record: a teacher who finds it wrong asks ' +
    'for the file to be corrected, so a re-import has to be able to deliver that correction. Check this ' +
    'count against what you expect to be changing -- it is the number of values somebody typed that this ' +
    'run overwrites.',
  STARTING_GROUP_NOT_FOUND: (value, rows, total) =>
    `"${value}" is not a curriculum group, and it appears in ${describeRows(rows, total)}. Name the group ` +
    'by its id, exactly as the curriculum list spells it. A value nothing matches is worse than a blank ' +
    'one: the class import would never match those children, so they would be enrolled in nothing at all ' +
    'and no later check would say so.',
  STARTING_GROUP_KEPT: (field, rows, total) =>
    `The file names a DIFFERENT starting group than the roster already holds, for ${describeRows(rows, total)}. ` +
    'Nothing was changed: `startingGroupPolicy` is "keep". Where a child began is not the same fact as ' +
    'where she is now -- a promotion is a placement, and correcting a start does not undo one. Re-run with ' +
    '`startingGroupPolicy: "overwrite"` if the file is right and the roster is wrong.',
  STARTING_GROUP_OVERWRITTEN: (field, rows, total) =>
    `The file names a DIFFERENT starting group than the roster already holds, for ${describeRows(rows, total)}, ` +
    'and it REPLACED it. Check this count against what you expect to be correcting.',
  STATUS_ARCHIVED: (field, rows, total) =>
    `${describeRows(rows, total)} are marked inactive in the file, so those records were ARCHIVED: they stop ` +
    'appearing on the tablets. Nothing is deleted and nothing is revoked -- the record and its history stay ' +
    'on the server, and re-importing the row as active brings it back.',
  STATUS_RESTORED: (field, rows, total) =>
    `${describeRows(rows, total)} are archived in the roster but ACTIVE in the file, so they were ` +
    'UN-ARCHIVED and appear on the tablets again. The file is the register of record, so this is the ' +
    'correction arriving -- but it is the consequential direction, so check the count against what you ' +
    'expect to be restoring. A row with no status cell counts as active.'
}

function describeRows (rows, total) {
  return rows >= total ? `every row (${total})` : `${rows} of ${total} rows`
}

function countFieldProblem (problems, code, field) {
  const key = `${code}::${field}`
  const existing = problems.get(key)
  if (existing) { existing.rows++; return }
  problems.set(key, { code, field, rows: 1 })
}

/**
 * Keyed on value as well as field: an unmapped option refuses the batch rather than leaving the field empty.
 */
/**
 * How many rows this run flipped between active and archived.
 *
 * Derived from the field tally. The route gates the access reconcile on this, since archiving revokes delivery.
 */
function statusChangeTally (fieldProblems) {
  const rowsFor = code => ((fieldProblems.get(`${code}::status`) || {}).rows) || 0
  const archived = rowsFor('STATUS_ARCHIVED')
  const restored = rowsFor('STATUS_RESTORED')
  return { archived, restored, total: archived + restored }
}

/**
 * Collect an unmapped option value once per (field, value) -- and it is an ERROR, not a warning.
 */
function countOptionProblem (problems, field, value, options) {
  const key = `${field}::${value}`
  const existing = problems.get(key)
  if (existing) { existing.rows++; return }
  problems.set(key, { field, value, options, rows: 1 })
}

/**
 * Index the geographic list so a row's `school` code can be resolved to a path.
 *
 * Matches the node's own id first, then `metadata.sisId` (the location merge's precedence).
 */
function indexLocations (locationList) {
  const flat = flatten(locationList || { locations: {}, locationsLevels: [] })
  const byId = new Map(flat.locations.map(node => [node.id, node]))
  const bySisId = new Map()
  for (const node of flat.locations) {
    const sisId = node.metadata && node.metadata.sisId
    if (sisId && !bySisId.has(sisId)) bySisId.set(sisId, node)
  }
  return { byId, bySisId }
}

/** Root-first path of `{level, id, label}` for a node, or null when the code resolves to nothing. */
function resolvePath (index, code) {
  if (!code) return null
  const node = index.byId.get(code) || index.bySisId.get(code)
  if (!node) return null
  const path = []
  let cursor = node
  const guard = new Set()
  while (cursor && !guard.has(cursor.id)) {
    guard.add(cursor.id)
    path.unshift({ level: cursor.level, id: cursor.id, label: cursor.label })
    cursor = index.byId.get(cursor.parent)
  }
  return path
}

/**
 * Does a row's school NAME disagree with the school its code resolved to?
 *
 * The code stays the only key (this never changes where a row lands); the name catches a valid-but-wrong code.
 * Agreement uses the location merge's resemblance rules (case, punctuation, word order, one name inside the other).
 */
function schoolNameDisagrees (path, schoolName) {
  const name = String(schoolName === undefined || schoolName === null ? '' : schoolName).trim()
  const school = path && path[path.length - 1]
  if (!name || !school || !school.label) return false
  return !findSiblingTwin([{ label: school.label }], name)
}

/** Collect a disagreement once per (code, name), keeping the first row so the warning still has a line. */
function noteSchoolNameMismatch (problems, { row, rowIndex, code, path, schoolName }) {
  if (!schoolNameDisagrees(path, schoolName)) return
  const name = String(schoolName).trim()
  const key = `${code}::${name}`
  const existing = problems.get(key)
  if (existing) { existing.rows++; return }
  problems.set(key, { row, rowIndex, code, name, label: path[path.length - 1].label, rows: 1 })
}

/** One WARNING per disagreement. A warning, never a refusal: only a human can say which column is wrong. */
function reportSchoolNameMismatches (report, problems) {
  for (const [, problem] of problems) {
    addWarning(report, {
      row: problem.row,
      rowIndex: problem.rowIndex,
      code: 'SCHOOL_NAME_MISMATCH',
      field: 'schoolName',
      value: problem.name,
      message: `School code "${problem.code}" is "${problem.label}" in the location list, but the file calls it ` +
        `"${problem.name}" (${problem.rows} ${problem.rows === 1 ? 'row' : 'rows'}). The rows were placed by the ` +
        'code. Check the code is the school you meant before applying.'
    })
  }
}

/** Existing cores, shaped for the duplicate rules and for matching. */
function summarizeCores (cores) {
  return cores.map(doc => {
    const values = new Map(eachInput(doc).map(({ input }) => [input.name, input.value]))
    return {
      _id: doc._id,
      doc,
      sisId: doc.sisId,
      student_num: values.get('student_num'),
      section: values.get('section'),
      birthDate: values.get('birthDate'),
      // `age` as well as `birthDate`: the stock identity form collects only the former, so without it the
      // soft duplicate rule has nothing to narrow on against records already in the roster.
      age: values.get('age'),
      school: (doc.location && (doc.location.School || doc.location.school)) || values.get('school'),
      name: fullName({
        student_name: values.get('student_name'),
        middle_name: values.get('middle_name'),
        student_surname: values.get('student_surname')
      })
    }
  })
}

/** A run id derived from its own contents, so re-running the same batch is recognisable. */
function runIdFor (rows, actor, entity) {
  // No clock in the hash: an identical re-run of the same file must produce the SAME id, so the audit
  // trail recognises a retry instead of minting a fresh run every time. `entity` keeps a students run and
  // a classes run with byte-identical rows from colliding on one roster-run id.
  return crypto.createHash('sha256')
    .update(JSON.stringify({ entity, rows, actor: actor && actor.username }))
    .digest('hex').slice(0, 16)
}

/**
 * Import students.
 *
 * @param {object} db - the group database
 * @param {object} args
 * @param {object[]} args.rows
 * @param {object} args.options - `{dryRun, allowUnsafe, startingGroupPolicy}` from the envelope
 * @param {object} args.locationList
 * @param {object} [args.curriculumList] - `class-curriculum-list.json`, only to validate `startingGroup`
 * @param {string} args.groupId
 * @param {object} [args.actor] - `{userId, username}`, for the audit document
 * @returns {Promise<object>} the report, plus what was applied
 */
async function importStudents (db, { rows = [], options = {}, locationList, curriculumList, groupId, actor } = {}) {
  const report = createReport()
  // `keep` (the default) leaves an existing starting group alone and REPORTS the difference; `overwrite`
  // writes the file's value. Never silent either way -- a file disagreeing with the roster about where a
  // child began is worth seeing whichever way it is resolved.
  const startingGroupPolicy = options.startingGroupPolicy === 'overwrite' ? 'overwrite' : 'keep'

  // Fail before touching anything if the group cannot attribute a record or shape one.
  const createdBy = await requireServiceAccountId(db)
  const coreTemplate = (await requireTemplate(db, STUDENT_FORM_ID)).template

  // The annex is optional: a deployment may collect no contact fields at all, and demanding a template
  // for a form it does not use would block the whole import. Without one, a contact column is an input on
  // no template and is reported like any other.
  let annexTemplate = null
  try {
    annexTemplate = (await requireTemplate(db, ANNEX_FORM_ID)).template
  } catch (error) {
    if (error.code !== 'TEMPLATE_MISSING') throw error
  }

  // What a file may write is what the group's own forms declare -- see `field-policy.js`.
  const policy = templateFieldPolicy(coreTemplate, annexTemplate)
  const conflicts = policyConflicts(policy)

  // A field in both lists cannot be both identity and contact. Surfaced, not silently resolved.
  for (const field of conflicts) {
    addWarning(report, {
      code: 'FIELD_POLICY_CONFLICT',
      field,
      message: `"${field}" is declared in both the core and the annex lists. It was treated as core.`
    })
  }

  // `school` is a placement key (it lives in `doc.location`), not necessarily a form input; warn once, not per row, if the form lacks one.
  const coreInputNames = new Set(eachInput({ items: coreTemplate.items }).map(({ input }) => input.name))
  const schoolIsAnInput = coreInputNames.has('school')
  if (!schoolIsAnInput && rows.some(row => splitRow(row, policy).core.school)) {
    addWarning(report, {
      code: 'SCHOOL_NOT_AN_INPUT',
      field: 'school',
      message: 'The identity form has no "school" input, so the school code was used to place each ' +
        'record (its location) and was not written as a field. That is normal.'
    })
  }

  // Starting group: validated only when a row carries the column (a group with no curriculum list must keep working); the route demands the list.
  const wantsStartingGroup = rows.some(row => Object.keys(splitRow(row, policy).owned).length > 0)
  let validGroupIds = null
  if (wantsStartingGroup) {
    if (curriculumList) {
      validGroupIds = groupIdSet(readGroups(curriculumList))
    } else {
      // Unvalidated rather than refused: the route already refuses this combination, so reaching here means
      // a caller passed rows without a list, and writing an unchecked group id would be worse than saying so.
      addWarning(report, {
        code: 'STARTING_GROUP_UNVALIDATED',
        field: 'startingGroup',
        message: 'Rows name a starting group but no curriculum list was supplied, so the values could not ' +
          'be checked against the groups that exist. A typo will enrol a child in nothing.'
      })
    }
  }

  const index = indexLocations(locationList)
  const existingCores = summarizeCores(await readStudentCores(db))
  const bySisId = new Map(existingCores.filter(c => c.sisId).map(c => [c.sisId, c]))

  // The annexes of students already in the roster, loaded so a re-import can add a missing annex (it is a second document, not a second import).
  const annexByCoreId = await readAnnexesByCoreId(db)

  // --- duplicates, before anything is written ------------------------------------------------------
  const duplicates = findDuplicates(rows, { existing: existingCores })
  for (const finding of duplicates.errors) addError(report, Object.assign({ row: rows[finding.rowIndex] }, finding))
  for (const finding of duplicates.warnings) addWarning(report, Object.assign({ row: rows[finding.rowIndex] }, finding))

  const fieldProblems = new Map()
  const optionProblems = new Map()
  // Kept apart from `fieldProblems` because these are ERRORS, not warnings, and they key on the bad VALUE
  // rather than on a field name -- the same shape as the unmapped-option report below, and for the same
  // reason: one wrong value in four thousand rows is one problem to fix, not four thousand to read.
  const startingGroupProblems = new Map()
  // Same shape, same reason: keyed on the unknown VALUE, because the actionable unit is "this word has
  // nowhere to go", not "this row is bad".
  const statusProblems = new Map()
  const schoolNameProblems = new Map()
  const refusedRows = new Set(duplicates.errors.map(e => e.rowIndex))
  const runId = runIdFor(rows, actor, 'students')
  const touched = []
  const writes = []

  rows.forEach((row, rowIndex) => {
    // A row that failed a hard duplicate rule is already counted as an error; counting it again as
    // skipped would break the reconciliation assertion.
    if (refusedRows.has(rowIndex)) return

    const sisId = row.sourcedId
    if (!sisId) {
      addError(report, {
        row, rowIndex, code: 'SOURCED_ID_REQUIRED', field: 'sourcedId',
        message: 'A student row needs a sourcedId. It is the only key -- names are never matched on.'
      })
      return
    }

    const { core, annex, owned, notInPolicy } = splitRow(row, policy)
    // A field is either covered or it is not -- the answer is the same for every row, so it is counted
    // here and reported once after the loop. One warning per row for 4,000 children buries the errors
    // that are genuinely per row, which is the whole reason a report is worth reading.
    for (const field of notInPolicy) countFieldProblem(fieldProblems, 'FIELD_NOT_IN_POLICY', field)

    // A starting group naming no declared group is a typo that is invisible later, so catch it now; counted per distinct value.
    let startingGroup = String(owned.startingGroup === undefined || owned.startingGroup === null
      ? '' : owned.startingGroup).trim()
    if (startingGroup && validGroupIds && !validGroupIds.has(startingGroup)) {
      // Per row, like `SCHOOL_NOT_FOUND`: `finalize` counts `errors.length`, so aggregating would break reconciliation; the warning after the loop summarises per value.
      countFieldProblem(startingGroupProblems, 'STARTING_GROUP_NOT_FOUND', startingGroup)
      addError(report, {
        row, rowIndex, code: 'STARTING_GROUP_NOT_FOUND', field: 'startingGroup', value: startingGroup,
        message: `"${startingGroup}" is not a curriculum group, so this child would be enrolled in nothing. ` +
          'Name the group by its id, exactly as the curriculum list spells it.'
      })
      return
    }

    // Active or inactive. `wantedStatus` is null when the file says nothing -- see `record-status.js`: a
    // file with no status column must leave an archived record archived, so null means "do not touch".
    const { wanted: wantedStatus, unrecognised } = parseStatus(row)
    if (unrecognised !== null) {
      // Refused, not read as active, and counted per distinct value the way an unmapped option is: one
      // unknown word repeated across four thousand rows is one decision to make. Guessing active here would
      // leave visible a child the file says is gone, which no later check would ever report.
      countFieldProblem(statusProblems, 'STATUS_UNRECOGNISED', unrecognised)
      addError(report, {
        row, rowIndex, code: 'STATUS_UNRECOGNISED', field: 'status', value: unrecognised,
        message: `"${unrecognised}" is not a status this import understands. Use "active" or "tobedeleted" ` +
          '(or leave the cell blank, which means active). It was NOT read as active: a record the file says ' +
          'is gone must not stay visible because of a spelling.'
      })
      return
    }

    let locationPath = []
    if (core.school) {
      const resolved = resolvePath(index, core.school)
      if (!resolved) {
        addError(report, {
          row, rowIndex, code: 'SCHOOL_NOT_FOUND', field: 'school', value: core.school,
          message: `No school in the location list matches "${core.school}". Import the schools first -- ` +
            'a student stamped with an unknown place cannot be delivered to anyone.'
        })
        return
      }
      locationPath = resolved
      noteSchoolNameMismatch(schoolNameProblems, { row, rowIndex, code: core.school, path: resolved, schoolName: row.schoolName })
      // Placement is done. Carrying it on as a field would be reported per row for no gain.
      if (!schoolIsAnInput) delete core.school
    }

    const existing = bySisId.get(sisId)

    if (existing) {
      // THE POLICY IS ENFORCED BY WITHHOLDING THE VALUE, not by a rule further down. Under `keep` the
      // diff and the write never see it, so there is exactly one place a starting group can change and no
      // way for the two to disagree. The difference is still reported below, so `keep` is never silent.
      const held = String(existing.doc.rosterStartingGroup || '')
      const differs = !!startingGroup && held !== '' && held !== startingGroup
      if (differs) {
        countFieldProblem(fieldProblems, startingGroupPolicy === 'overwrite'
          ? 'STARTING_GROUP_OVERWRITTEN' : 'STARTING_GROUP_KEPT', 'startingGroup')
      }
      if (differs && startingGroupPolicy === 'keep') startingGroup = ''

      const coreChanges = diffStudentCore(existing.doc, core, { locationPath, template: coreTemplate, startingGroup })
      // Folded into the SAME change list, so a record needing only its status flipped is counted `updated`
      // rather than `unchanged` -- the identical trap the starting group hit, where a document field diffed
      // nowhere meant the correction never landed while the report said the record was already right.
      const statusChange = statusDiff(existing.doc, wantedStatus)
      if (statusChange) {
        coreChanges.push(statusChange)
        countFieldProblem(fieldProblems, statusChange.to === INACTIVE ? 'STATUS_ARCHIVED' : 'STATUS_RESTORED', 'status')
      }
      const existingAnnex = annexByCoreId.get(existing.doc._id)
      const wantsContact = Object.keys(annex).length > 0

      // The contact half, planned before anything is counted. An existing student may need NO change to
      // their identity record and still be missing every contact detail in the file.
      let annexChanges = []
      let annexReplaced = []
      if (annexTemplate && wantsContact) {
        if (existingAnnex) {
          const plan = diffStudentAnnex(existingAnnex, annex, { template: annexTemplate })
          annexChanges = plan.changes
          annexReplaced = plan.replaced
        } else {
          annexChanges = Object.entries(annex).map(([field, value]) => ({ field, from: '(no contact record)', to: value }))
        }
      }

      // Counted once per field with a row count; tells the operator how much typed-in data the run will replace, so it survives to the dry-run report.
      for (const entry of annexReplaced) countFieldProblem(fieldProblems, 'ANNEX_VALUE_REPLACED', entry.field)

      // Blank cell against a stored value changes nothing (correct), but is counted so silence is not read as coverage; blank-vs-blank is not counted.
      if (existingAnnex) {
        const stored = new Map(eachInput(existingAnnex).map(({ input }) => [input.name, input.value]))
        for (const field of policy.annex) {
          const supplied = row[field]
          const isBlank = supplied === undefined || supplied === null || String(supplied).trim() === ''
          if (!isBlank) continue
          const held = stored.get(field)
          if (held === undefined || String(held) === '') continue
          countFieldProblem(fieldProblems, 'ANNEX_BLANK_IN_FILE', field)
        }
      }

      if (coreChanges.length === 0 && annexChanges.length === 0) {
        count(report, OUTCOME.UNCHANGED)
        return
      }

      // One diff row per student, core and contact fields together. The operator mapped one file of
      // children and should read one list of what changes -- which document each value lands in is
      // storage, not something to make them reason about.
      addDiff(report, {
        row, rowIndex, kind: 'updated', sourcedId: sisId, name: displayName(row),
        changes: coreChanges.concat(annexChanges)
      })
      count(report, OUTCOME.UPDATED)

      const collect = findings => {
        for (const finding of findings) {
          if (finding.code === 'OPTION_VALUE_UNMAPPED') countOptionProblem(optionProblems, finding.field, finding.value, finding.options)
          else if (FIELD_LEVEL_CODES.includes(finding.code)) countFieldProblem(fieldProblems, finding.code, finding.field)
          else addError(report, Object.assign({ row, rowIndex }, finding))
        }
      }

      // The identity record is only rewritten when it actually differs: an untouched `_rev` is what tells
      // every later reader that a re-import did not disturb a record it had nothing to say about.
      if (coreChanges.length > 0) {
        const { doc: updated, findings } = applyToExistingCore(existing.doc, core, { locationPath, template: coreTemplate, startingGroup })
        collect(findings)
        applyStatus(updated, wantedStatus)
        updated.importRunId = runId
        writes.push(updated)
        touched.push({ _id: updated._id, action: 'updated', sisId })
      }

      if (annexChanges.length > 0 && existingAnnex) {
        const { doc: filled, findings } = applyToExistingAnnex(existingAnnex, annex, { locationPath, template: annexTemplate })
        collect(findings)
        filled.importRunId = runId
        writes.push(filled)
        touched.push({ _id: filled._id, action: 'updated', sisId, annexOf: existing.doc._id })
      } else if (annexChanges.length > 0) {
        const builtAnnex = buildStudentAnnex({
          template: annexTemplate, annexFields: annex, annexOf: existing.doc._id,
          createdBy, groupId, locationPath, importRunId: runId
        })
        collect(builtAnnex.findings)
        writes.push(builtAnnex.doc)
        touched.push({ _id: builtAnnex.doc._id, action: 'created', sisId, annexOf: existing.doc._id })
      }
      return
    }

    let built
    try {
      built = buildStudentCore({
        template: coreTemplate, coreFields: core, sisId, startingGroup, createdBy, groupId, locationPath, importRunId: runId
      })
    } catch (error) {
      addError(report, { row, rowIndex, code: 'CORE_BUILD_FAILED', message: error.message })
      return
    }

    for (const finding of built.findings) {
      if (finding.code === 'OPTION_VALUE_UNMAPPED') {
        countOptionProblem(optionProblems, finding.field, finding.value, finding.options)
      } else if (FIELD_LEVEL_CODES.includes(finding.code)) {
        countFieldProblem(fieldProblems, finding.code, finding.field)
      } else {
        addWarning(report, Object.assign({ row, rowIndex }, finding))
      }
    }
    // A row can arrive already inactive -- a ministry file listing last year's leavers alongside this
    // year's children. The record is created (its history has to exist somewhere) and archived, so it
    // never appears on a tablet.
    if (applyStatus(built.doc, wantedStatus)) countFieldProblem(fieldProblems, 'STATUS_ARCHIVED', 'status')
    addDiff(report, { row, rowIndex, kind: 'created', sourcedId: sisId, name: displayName(row), changes: [] })
    count(report, OUTCOME.CREATED)
    writes.push(built.doc)
    touched.push({ _id: built.doc._id, action: 'created', sisId })

    if (annexTemplate && Object.keys(annex).length > 0) {
      const builtAnnex = buildStudentAnnex({
        template: annexTemplate, annexFields: annex, annexOf: built.doc._id,
        createdBy, groupId, locationPath, importRunId: runId
      })
      for (const finding of builtAnnex.findings) addWarning(report, Object.assign({ row, rowIndex }, finding))
      writes.push(builtAnnex.doc)
      touched.push({ _id: builtAnnex.doc._id, action: 'created', sisId, annexOf: built.doc._id })
    }
  })

  // One warning per field that was dropped, with how many rows carried it -- the count is what tells an
  // operator whether a column is missing everywhere or only in a few rows.
  for (const [, problem] of fieldProblems) {
    addWarning(report, {
      code: problem.code,
      field: problem.field,
      message: FIELD_PROBLEM_MESSAGE[problem.code](problem.field, problem.rows, rows.length)
    })
  }

  // The per-VALUE summary, beside the per-row errors above. One typo repeated across four thousand rows is
  // one thing to fix, and that is not visible from four thousand identical errors.
  for (const [, problem] of startingGroupProblems) {
    addWarning(report, {
      code: 'STARTING_GROUP_NOT_FOUND',
      field: 'startingGroup',
      value: problem.field,
      message: FIELD_PROBLEM_MESSAGE.STARTING_GROUP_NOT_FOUND(problem.field, problem.rows, rows.length)
    })
  }

  reportSchoolNameMismatches(report, schoolNameProblems)

  for (const [, problem] of statusProblems) {
    addWarning(report, {
      code: 'STATUS_UNRECOGNISED',
      field: 'status',
      value: problem.field,
      message: `"${problem.field}" is not a status this import understands, and it appears in ` +
        `${describeRows(problem.rows, rows.length)}. Use "active" or "tobedeleted"; a blank cell means active.`
    })
  }

  // One error per unmapped VALUE, with the options it could have been. An error, not a warning: the row
  // would otherwise be written with that field blank, and counted as a success.
  for (const [, problem] of optionProblems) {
    addError(report, {
      code: 'OPTION_VALUE_UNMAPPED',
      field: problem.field,
      value: problem.value,
      message: `"${problem.field}" only accepts the form's own options ` +
        `(${(problem.options || []).map(option => `"${option}"`).join(', ')}), and your file has ` +
        `"${problem.value}" in ${describeRows(problem.rows, rows.length)}. Map that value to one of the ` +
        'options on the mapping screen. Writing it as it stands would leave the field empty on every one ' +
        'of those records.'
    })
  }

  finalize(report, rows.length)

  const result = {
    report,
    fieldPolicy: { policy, source: 'templates' },
    importRunId: runId,
    wouldWrite: writes.length,
    applied: false,
    written: 0,
    statusChanges: statusChangeTally(fieldProblems),
    // Said out loud, because a successful import that reaches nobody looks exactly like a broken one.
    deliveryNote: writes.length > 0
      ? 'Imported cores carry an empty accessUserIds. They reach no teacher until the reconciler runs ' +
        '(POST /roster/reconcile-access).'
      : undefined
  }

  const refuse = report.errors.length > 0 || (!options.allowUnsafe && report.unsafe.length > 0)
  if (options.dryRun || refuse || writes.length === 0) return result

  // The audit document is written in TWO passes (D3), like classes and teachers. The first lands before any
  // write, so a run that dies mid-write is still traceable; the second lands after and records what actually
  // happened, so a partly-failed bulk write no longer leaves a record asserting every core landed.
  const runDocId = `roster-run:${runId}`
  const baseRunDoc = {
    _id: runDocId,
    type: 'roster-run',
    entity: 'students',
    startedAt: Date.now(),
    actor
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
    plannedCounts: {
      created: report.created, updated: report.updated, unchanged: report.unchanged, errors: report.errors.length
    }
  })

  // _bulk_docs returns 2xx with per-row {error:'forbidden'|'conflict'} in the body, so inspect every row (as classes.js does).
  // Writes are chunked after whole-payload duplicate detection; `outcomes` stays in `writes` order for failure correlation.
  const outcomes = await bulkDocsChunked(db, writes, WRITE_CHUNK)
  const failures = []
  outcomes.forEach((outcome, index) => {
    if (outcome && outcome.ok && !outcome.error) return
    const doc = writes[index] || {}
    const touch = touched[index] || {}
    failures.push({
      _id: doc._id,
      sisId: touch.sisId,
      stage: touch.annexOf ? 'annex' : 'student',
      message: (outcome && (outcome.reason || outcome.message || outcome.error)) || 'unknown write failure'
    })
  })

  result.applied = true
  result.written = writes.length - failures.length

  // The second pass: what actually happened. `touched` lists the docs whose write was accepted, and the
  // status/failures are honest about the rest.
  const acceptedIds = new Set(failures.map(failure => failure._id))
  await putRun({
    status: failures.length ? 'partial' : 'completed',
    counts: {
      written: result.written,
      failed: failures.length
    },
    touched: touched.filter(entry => !acceptedIds.has(entry._id)),
    failures: failures.length ? failures : undefined
  })

  if (failures.length) {
    result.failures = failures
    result.failureNote = 'Some writes did not complete. Re-running is safe: cores match on their sisId ' +
      'alias and a field is only rewritten when it differs.'
  }
  return result
}

/** How many documents go to CouchDB in one `_bulk_docs`. Bounds request size for a district-scale file. */
const WRITE_CHUNK = 200

/**
 * `db.bulkDocs` in bounded chunks, outcomes flattened into one array in `writes` order (the caller correlates by index).
 * A chunk returning a non-array becomes one empty outcome per document, read as a write failure.
 */
async function bulkDocsChunked (db, writes, chunkSize = WRITE_CHUNK) {
  const outcomes = []
  for (let i = 0; i < writes.length; i += chunkSize) {
    const chunk = writes.slice(i, i + chunkSize)
    const res = await db.bulkDocs(chunk)
    const rows = Array.isArray(res) ? res : chunk.map(() => ({}))
    for (const row of rows) outcomes.push(row)
  }
  return outcomes
}

module.exports = {
  STUDENT_FORM_ID, ANNEX_FORM_ID, WRITE_CHUNK, bulkDocsChunked,
  indexLocations, resolvePath, summarizeCores, importStudents,
  schoolNameDisagrees, noteSchoolNameMismatch, reportSchoolNameMismatches
}
