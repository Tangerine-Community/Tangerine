const assert = require('node:assert/strict')
const ExcelJS = require('exceljs')
const { readWorkbook, cellText } = require('../xlsform/read.js')
const { lookup } = require('../map.js')

// Shapes ExcelJS really returns, taken from the stats4sd example workbooks.
test('a formula cell reads its cached result', () => {
  assert.equal(
    cellText({ formula: 'IF(ISBLANK(A1),"","French Translation")', result: 'French Translation' }),
    'French Translation')
})

test('a shared formula with no cached value reads empty, not "[object Object]"', () => {
  assert.equal(cellText({ sharedFormula: 'D3' }), '')
})

test('a formula whose result is an error reads empty', () => {
  assert.equal(cellText({ formula: 'A1/0', result: { error: '#DIV/0!' } }), '')
})

test('an unrecognised object never stringifies to [object Object]', () => {
  assert.equal(cellText({ something: 'unexpected' }), '')
})

test('a row with neither type nor name is template filler, not a question', async () => {
  const wb = new ExcelJS.Workbook()
  const survey = wb.addWorksheet('survey')
  survey.addRow(['type', 'name', 'label', 'hint::French'])
  survey.addRow(['text', 'real_question', 'A real question', ''])
  // 950 of these appear in real published templates: prefilled translation helpers.
  survey.addRow(['', '', '', 'French Translation'])
  survey.addRow(['', '', '', 'French Translation'])
  wb.addWorksheet('choices').addRow(['list_name', 'name', 'label'])
  wb.addWorksheet('settings').addRow(['form_title'])

  const { survey: rows } = await readWorkbook(await wb.xlsx.writeBuffer())
  assert.equal(rows.length, 1)
  assert.equal(rows[0].name, 'real_question')
})

test('imei is a metadata type, not an unknown one', () => {
  assert.equal(lookup('imei').status, 'metadata')
})
