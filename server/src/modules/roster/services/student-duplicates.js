/**
 * Duplicate detection for students, run in dry run before the first apply (merging afterwards cannot re-attribute records).
 * Hard (blocking): `DUPLICATE_SIS_ID`, `DUPLICATE_STUDENT_NUM`. Soft (warning only): `POSSIBLE_DUPLICATE_STUDENT`.
 * No fuzzy distance, ever: normalisation is only case-folding, diacritic stripping and whitespace collapse.
 */

/**
 * Case-folded, diacritics stripped, whitespace collapsed (NFD, then strip combining marks).
 * Deliberately does not reorder words: surname-first order cannot be told from two children.
 */
function normalizeName (value) {
  if (value === undefined || value === null) return ''
  return String(value)
    .normalize('NFD')
    // `\p{Diacritic}` rather than a combining-mark range: the range can only be written as literal
    // combining characters, which are invisible in an editor and get re-encoded by the next tool that
    // touches the file. This says what it means in ASCII.
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * The parts of a row that make up a name, normalised. A matching key, never shown to an operator: use `displayName`.
 */
function fullName (row = {}) {
  return normalizeName([row.student_name, row.middle_name, row.student_surname].filter(Boolean).join(' '))
}

/** The same name as it appears in the source file — for reports and diffs. */
function displayName (row = {}) {
  return [row.student_name, row.middle_name, row.student_surname]
    .filter(Boolean).map(part => String(part).trim()).filter(Boolean).join(' ')
}

/**
 * How to name a row to an operator: the line in their spreadsheet (`_sourceLine`, header = line 1).
 */
function lineOf (row = {}, rowIndex) {
  return row._sourceLine === undefined ? rowIndex + 1 : row._sourceLine
}

/**
 * Parse a date of birth to a day number, or null.
 *
 * `null` on anything unparseable rather than a throw or a guess: a missing or malformed birthDate must
 * not stop a name-and-section match from being reported, it just cannot narrow it.
 */
function birthDay (value) {
  if (!value) return null
  const parsed = Date.parse(value)
  if (Number.isNaN(parsed)) return null
  return Math.floor(parsed / 86400000)
}

/**
 * `age` as a whole number of years, or null (a separate field from `birthDate`).
 * Non-numeric or absurd values yield null, not 0, so "P4" cannot match every other unparseable row.
 */
function ageYears (value) {
  if (value === undefined || value === null || String(value).trim() === '') return null
  const parsed = Number(String(value).trim())
  if (!Number.isFinite(parsed) || parsed < 0 || parsed > 120) return null
  return parsed
}

/**
 * Are two rows close enough in age to still look like one child?
 * Birth date first when both have one, else `age` within a year; a missing measure counts as "within" (it is only a warning).
 */
function withinTolerance (a, b, toleranceDays, ageToleranceYears = 1) {
  const dayA = birthDay(a.birthDate)
  const dayB = birthDay(b.birthDate)
  if (dayA !== null && dayB !== null) return Math.abs(dayA - dayB) <= toleranceDays
  const ageA = ageYears(a.age)
  const ageB = ageYears(b.age)
  if (ageA !== null && ageB !== null) return Math.abs(ageA - ageB) <= ageToleranceYears
  return true
}

/**
 * What actually narrowed a soft match: names the field really used, and says plainly when none was.
 */
function describeNarrowing (a, b, toleranceDays, ageToleranceYears = 1) {
  if (birthDay(a.birthDate) !== null && birthDay(b.birthDate) !== null) {
    return `with dates of birth within ${toleranceDays} days`
  }
  const ageA = ageYears(a.age)
  const ageB = ageYears(b.age)
  if (ageA !== null && ageB !== null) {
    return ageA === ageB
      ? `both aged ${ageA}`
      : `aged ${ageA} and ${ageB}, within the ${ageToleranceYears}-year tolerance`
  }
  return 'and neither has an age or a date of birth, so nothing narrowed the match beyond the name'
}

/** The soft rule's grouping key. `section` scopes it; the design's default is name + section + DOB. */
function softKey (row) {
  return `${normalizeName(row.section)}::${fullName(row)}`
}

/**
 * Every duplicate finding for a batch, including against records that already exist.
 *
 * @param {object[]} rows - canonical student rows
 * @param {object}   options
 * @param {object[]} [options.existing] - `[{_id, sisId, student_num, school, section, birthDate, age, name}]`
 * @param {number}   [options.birthDateToleranceDays=365] - the soft rule's window when both have a date
 * @param {number}   [options.ageToleranceYears=1] - its window when they have `age` instead
 * @returns {{errors: Array, warnings: Array}} report entries, each with `rowIndex` and `code`
 */
function findDuplicates (rows = [], { existing = [], birthDateToleranceDays = 365, ageToleranceYears = 1 } = {}) {
  const errors = []
  const warnings = []

  // --- hard: sisId ---------------------------------------------------------------------------------
  const bySisId = new Map()
  rows.forEach((row, rowIndex) => {
    const sisId = row.sourcedId
    if (!sisId) return
    if (bySisId.has(sisId)) {
      errors.push({
        rowIndex,
        code: 'DUPLICATE_SIS_ID',
        field: 'sourcedId',
        value: sisId,
        message: `sourcedId "${sisId}" appears on lines ${lineOf(rows[bySisId.get(sisId)], bySisId.get(sisId))} ` +
          `and ${lineOf(row, rowIndex)}. ` +
          'One identifier cannot describe two children -- the source file is inconsistent.'
      })
      return
    }
    bySisId.set(sisId, rowIndex)
  })

  // --- hard: student_num, scoped to a school -------------------------------------------------------
  // Scoped, not global: two schools legitimately number their own registers from 1.
  const byStudentNum = new Map()
  const seenExistingNums = new Map()
  for (const record of existing) {
    if (!record.student_num) continue
    seenExistingNums.set(`${record.school || ''}::${String(record.student_num).trim()}`, record)
  }
  rows.forEach((row, rowIndex) => {
    if (!row.student_num) return
    const key = `${row.school || ''}::${String(row.student_num).trim()}`
    const clash = byStudentNum.get(key)
    if (clash !== undefined) {
      errors.push({
        rowIndex,
        code: 'DUPLICATE_STUDENT_NUM',
        field: 'student_num',
        value: row.student_num,
        message: `student_num "${row.student_num}" appears twice in the same school, on lines ` +
          `${lineOf(rows[clash], clash)} and ${lineOf(row, rowIndex)}.`
      })
      return
    }
    byStudentNum.set(key, rowIndex)

    // Against what is already stored -- but only when it is a DIFFERENT child. A re-import of the same
    // student matches on sourcedId and is an update, not a duplicate.
    const stored = seenExistingNums.get(key)
    if (stored && stored.sisId && row.sourcedId && stored.sisId !== row.sourcedId) {
      errors.push({
        rowIndex,
        code: 'DUPLICATE_STUDENT_NUM',
        field: 'student_num',
        value: row.student_num,
        message: `student_num "${row.student_num}" is already used at this school by a student with a ` +
          `different sourcedId ("${stored.sisId}").`
      })
    }
  })

  // A row whose `sourcedId` is already stored is a known child, not a candidate duplicate; otherwise every
  // re-import would repeat the same soft warnings for same-named children.
  const knownSisIds = new Set(existing.filter(record => record.sisId).map(record => record.sisId))

  // --- soft: same normalised name in the same section, dates of birth close ------------------------
  const byName = new Map()
  rows.forEach((row, rowIndex) => {
    const name = fullName(row)
    if (!name) return
    const key = softKey(row)
    const seen = byName.get(key) || []
    for (const previous of seen) {
      const bothAlreadyDistinctRecords = knownSisIds.has(row.sourcedId) &&
        knownSisIds.has(rows[previous].sourcedId) && row.sourcedId !== rows[previous].sourcedId
      if (bothAlreadyDistinctRecords) continue
      if (!withinTolerance(rows[previous], row, birthDateToleranceDays, ageToleranceYears)) continue
      warnings.push({
        rowIndex,
        code: 'POSSIBLE_DUPLICATE_STUDENT',
        field: 'student_name',
        value: displayName(row),
        message: `Lines ${lineOf(rows[previous], previous)} and ${lineOf(row, rowIndex)} look like the ` +
          `same child: the same name in section "${row.section || '(none)'}", ` +
          `${describeNarrowing(rows[previous], row, birthDateToleranceDays, ageToleranceYears)}. ` +
          'Frequently two different children -- confirm before applying.'
      })
    }
    byName.set(key, seen.concat(rowIndex))
  })

  // --- soft: against what is already stored --------------------------------------------------------
  const existingByName = new Map()
  for (const record of existing) {
    const key = `${normalizeName(record.section)}::${normalizeName(record.name)}`
    existingByName.set(key, (existingByName.get(key) || []).concat(record))
  }
  rows.forEach((row, rowIndex) => {
    const name = fullName(row)
    if (!name) return
    // Skipped for the WHOLE ROW, not per record. Skipping only the record it matched still warned it
    // against its same-named neighbour -- so a row that the import was about to UPDATE was told it might
    // "become a second record for one child", which that row cannot do. The claim was simply false.
    if (row.sourcedId && knownSisIds.has(row.sourcedId)) return
    for (const record of (existingByName.get(softKey(row)) || [])) {
      if (record.sisId && row.sourcedId && record.sisId === row.sourcedId) continue
      if (!withinTolerance(record, row, birthDateToleranceDays, ageToleranceYears)) continue
      warnings.push({
        rowIndex,
        code: 'POSSIBLE_DUPLICATE_STUDENT',
        field: 'student_name',
        value: displayName(row),
        message: `Line ${lineOf(row, rowIndex)} looks like a student already in the roster (${record._id}) ` +
          `with a different or absent sourcedId. Confirm before applying, or it becomes a second record ` +
          'for one child.'
      })
    }
  })

  return { errors, warnings }
}

module.exports = {
  normalizeName, fullName, displayName, lineOf, birthDay, ageYears, withinTolerance, softKey,
  describeNarrowing, findDuplicates
}
