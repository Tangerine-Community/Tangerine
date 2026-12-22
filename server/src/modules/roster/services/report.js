/**
 * The import report: nothing is silently dropped; every row is applied or reported, and
 * `finalize()` asserts the counts reconcile (a mismatch is a server bug).
 */

const OUTCOME = {
  CREATED: 'created',
  UPDATED: 'updated',
  UNCHANGED: 'unchanged',
  SKIPPED: 'skipped'
}

function createReport () {
  return {
    created: 0,
    updated: 0,
    unchanged: 0,
    // Rows that were valid but deliberately not applied -- `unsafe` rows without allowUnsafe, and
    // `tobedeleted` rows naming something that was never there.
    skipped: 0,
    expanded: {},
    errors: [],
    warnings: [],
    unsafe: [],
    // What would actually change, field by field. Counts alone cannot catch a mis-mapped column: a
    // file whose Name is bound to the wrong column reports "already correct" and looks like a clean
    // re-import. Showing `label: MKOKOTONI -> MKOKOTONI PRIMARY` makes that mistake unmissable.
    diffs: [],
    diffCount: 0
  }
}

/** Cap on how many diffs travel in the response. The count is always exact. */
const MAX_DIFFS = 500

/**
 * Row provenance. `rowIndex` locates the row in the array the caller sent; `sourceLine` locates it in
 * the file a human is looking at. They are different numbers -- the add-on skips the header, drops
 * blank rows and may reorder -- and only `sourceLine` is useful for "go and fix your spreadsheet".
 */
function locate (row = {}, rowIndex) {
  const at = {}
  if (rowIndex !== undefined) at.rowIndex = rowIndex
  if (row._sourceSheet !== undefined) at.sourceSheet = row._sourceSheet
  if (row._sourceLine !== undefined) at.sourceLine = row._sourceLine
  return at
}

function count (report, outcome) {
  if (!Object.values(OUTCOME).includes(outcome)) {
    throw new Error(`Unknown report outcome "${outcome}"`)
  }
  report[outcome]++
}

function addError (report, { row, rowIndex, code, field, value, message }) {
  report.errors.push({ ...locate(row, rowIndex), code, field, value, message })
}

function addWarning (report, { row, rowIndex, code, field, value, message }) {
  report.warnings.push({ ...locate(row, rowIndex), code, field, value, message })
}

function addUnsafe (report, { row, rowIndex, code, field, value, message }) {
  report.unsafe.push({ ...locate(row, rowIndex), code, field, value, message })
}

/**
 * Record what a row would do.
 *
 * @param {object}   args
 * @param {string}   args.kind    'created' | 'updated'
 * @param {object[]} [args.changes] `[{field, from, to}]` -- empty for a creation
 */
function addDiff (report, { row, rowIndex, kind, level, sourcedId, name, parentLabel, changes = [] }) {
  report.diffCount++
  if (report.diffs.length >= MAX_DIFFS) return
  report.diffs.push({ ...locate(row, rowIndex), kind, level, sourcedId, name, parentLabel, changes })
}

function addExpanded (report, entity, n = 1) {
  report.expanded[entity] = (report.expanded[entity] || 0) + n
}

/**
 * Assert the report accounts for every row (only the four outcomes plus errors partition input).
 */
/**
 * Only errors that locate a row count; file-level errors (`OPTION_VALUE_UNMAPPED`, once per
 * distinct value) do not, though `shouldRefuse` still fires on any error.
 */
function rowBoundErrors (report) {
  return report.errors.filter(error => error.rowIndex !== undefined || error.sourceLine !== undefined)
}

/**
 * Rows refused, counted once each. One row can break two rules -- a copied line in a student file repeats
 * the sourcedId AND the student_num -- and both errors are worth showing, but they are one row. Counted per
 * entry, 16 copied lines in a 901-row file read as "917 of 901" and killed the whole preview.
 */
function refusedRowCount (report) {
  const rows = new Set(rowBoundErrors(report).map(error => error.rowIndex !== undefined
    ? `i:${error.rowIndex}` : `s:${error.sourceSheet || ''}:${error.sourceLine}`))
  return rows.size
}

function finalize (report, rowCount) {
  const rowErrors = refusedRowCount(report)
  // `merged`: the extra rows of one person (one row per school), folded into that person's single outcome
  // by the teacher import. Absent everywhere else.
  const accounted = report.created + report.updated + report.unchanged + report.skipped + rowErrors +
    (report.merged || 0)
  if (accounted !== rowCount) {
    throw new Error(
      `Roster import report does not reconcile: accounted for ${accounted} of ${rowCount} rows ` +
      `(created ${report.created}, updated ${report.updated}, unchanged ${report.unchanged}, ` +
      `skipped ${report.skipped}, errors ${rowErrors}). This is a bug in the importer.`
    )
  }
  return report
}

/**
 * Teacher import: fold one person's extra rows (a row per school) into her single outcome or her errors.
 * A person with NO outcome and NO error folds nothing, so `finalize` still catches her as dropped -- the
 * fold must never be a plug figure that makes every run reconcile by construction.
 */
function mergePersonRows (report, { rows, errored, decided }) {
  if (!decided && !errored) return
  report.merged = (report.merged || 0) + rows - errored - decided
}

/** True when a batch must not be applied. */
function shouldRefuse (report, { allowUnsafe = false } = {}) {
  if (report.errors.length > 0) return true
  if (!allowUnsafe && report.unsafe.length > 0) return true
  return false
}

module.exports = {
  OUTCOME,
  mergePersonRows,
  createReport,
  locate,
  count,
  addError,
  addWarning,
  addUnsafe,
  addDiff,
  addExpanded,
  MAX_DIFFS,
  finalize,
  shouldRefuse
}
