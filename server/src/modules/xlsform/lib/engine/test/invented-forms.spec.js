// End-to-end conversions of the invented forms in test/invented-forms.js, in
// both directions. Where review-fixes.test.js pins one finding at a time,
// these check that a whole, realistic form comes out right.
//
// Callers: none -- test file, run by `npm test` (node --test).
const assert = require('node:assert/strict')
const { readForm } = require('../tangerine/read.js')
const { buildForm } = require('../tangerine/write.js')
const { buildWorkbook } = require('../xlsform/write.js')
const { readWorkbook } = require('../xlsform/read.js')
const { LIBRARY_VISIT, READING_CHECK, CLINIC_ROWS } = require('./invented-forms.js')

const row = (result, name) => result.survey.find((r) => r.name === name)
const reported = (result, name, pattern) =>
  result.report.some((r) => r.name === name && pattern.test(r.reason))

// --- export: Tangerine -> XLSForm ------------------------------------------

test('library visit: both authored gates become screen relevants', () => {
  const result = readForm(LIBRARY_VISIT)
  assert.equal(row(result, 'books').relevant, "${visited} = 'yes'")
  assert.equal(row(result, 'opinion').relevant, "not(${books_read} = '0')")
  // The hand-written if before the second gate is named, and does not take
  // the gate down with it.
  assert.ok(reported(result, 'the form', /console\.log\('check age'\)/))
})

test('library visit: validations on length, pattern, range and another field', () => {
  const result = readForm(LIBRARY_VISIT)
  assert.equal(row(result, 'reader_id').constraint,
    "string-length(.) = 8 and regex(., '^[A-Z]{2}[0-9]{6}$')")
  assert.equal(row(result, 'reader_id').constraint_message[''], 'Two letters then six digits')
  assert.equal(row(result, 'age').constraint, '${age} >= 5 and ${age} <= 99')
  assert.equal(row(result, 'books_borrowed').constraint, '${books_borrowed} <= ${books_read}')
})

test('library visit: show-if, skip-if, both, and a calculation', () => {
  const result = readForm(LIBRARY_VISIT)
  assert.equal(row(result, 'why_not').relevant, "${visited} = 'no'")
  assert.equal(row(result, 'next_visit').relevant, "not(${visited} != 'yes')")
  assert.equal(row(result, 'science_topic').relevant,
    "(selected(${genres}, 'science')) and not(${age} < 10)")
  assert.equal(row(result, 'books_total').type, 'calculate')
  assert.equal(row(result, 'books_total').calculation, '${books_read} + ${books_borrowed}')
})

test('library visit: renames, the duplicate, readonly and disable-if are all accounted for', () => {
  const result = readForm(LIBRARY_VISIT)
  assert.equal(row(result, 'member_since').readonly, 'yes')
  assert.ok(row(result, 'age_2'), 'the second "age" is renamed')
  // Rules reading "age" still read the first one.
  assert.equal(row(result, 'science_topic').relevant.includes('${age}'), true)
  assert.ok(reported(result, 'reader id', /renamed to reader_id/))
  assert.ok(reported(result, 'age', /renamed to age_2/))
  assert.ok(reported(result, 'favourite', /disable-if/))
})

// Owner 2026-11-24: the last-item question is added on its own wherever a rule reads it.
test('reading check: without being asked, the timed-grid skips still carry over', () => {
  const result = readForm(READING_CHECK)
  assert.equal(row(result, 'passage_attempted').type, 'integer')
  assert.equal(row(result, 'comprehension').relevant, '${passage_attempted} >= 4')
  assert.equal(row(result, 'q2').relevant, '${passage_attempted} >= 2')
})

test('reading check: with it, the timed-grid skips carry over', () => {
  const result = readForm(READING_CHECK, { gridAttempted: true })
  assert.equal(row(result, 'passage_attempted').type, 'integer')
  assert.equal(row(result, 'comprehension').relevant, '${passage_attempted} >= 4')
  assert.equal(row(result, 'q2').relevant, '${passage_attempted} >= 2')
  // An untimed grid gets no last-item question, so its count is reported.
  assert.equal(row(result, 'passage_page').relevant, undefined)
  assert.ok(reported(result, 'passage_page', /letters_attempted/))
})

test('both invented forms survive the workbook writer and reader', async () => {
  for (const html of [LIBRARY_VISIT, READING_CHECK]) {
    const result = readForm(html, { gridAttempted: true })
    const back = await readWorkbook(await buildWorkbook(result))
    assert.deepEqual(back.survey.map((r) => r.name), result.survey.map((r) => r.name))
    assert.deepEqual(back.survey.map((r) => r.relevant), result.survey.map((r) => r.relevant))
  }
})

// --- import: XLSForm -> Tangerine, and back --------------------------------

test('clinic visit: every rule converts, with nothing reported', () => {
  const { html, report } = buildForm(CLINIC_ROWS)
  assert.deepEqual(report, [])
  assert.match(html, /inputs\['bmi-score'\]\.value = /)
  assert.match(html, /<tangy-input name="clinic_code"[^>]* disabled/)
  assert.match(html, /sectionEnable\('follow_up'\)/)
})

test('clinic visit: rules come back the same after Tangerine and out again', () => {
  const back = readForm(buildForm(CLINIC_ROWS).html)
  assert.equal(row(back, 'bmi-score').calculation,
    '${weight-kg} * 10000 div (${height_cm} * ${height_cm})')
  assert.equal(row(back, 'clinic_code').readonly, 'yes')
  assert.equal(row(back, 'temperature').relevant, "${fever} = 'yes'")
  assert.equal(row(back, 'follow_up').relevant, '${temperature} > 38')
  assert.equal(row(back, 'fever').appearance, 'horizontal')
  // `.` comes back spelled as the field itself; XLSForm reads both the same.
  assert.equal(row(back, 'weight-kg').constraint, '${weight-kg} > 0 and ${weight-kg} < 200')
})
