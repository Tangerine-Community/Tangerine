const assert = require('node:assert/strict')
const { readWorkbook, parseHeader, languageCode } = require('../xlsform/read.js')
const { lookup, splitType } = require('../map.js')
const { buildWorkbook } = require('./fixture.js')

test('language codes come from the parenthesised suffix', () => {
  assert.equal(languageCode('English (en)'), 'en')
  assert.equal(languageCode('Español (es_gt)'), 'es_gt')
  assert.equal(languageCode(''), '')
})

test('bind:: and instance:: are passthroughs, not translations', () => {
  assert.deepEqual(parseHeader('bind::oc:itemgroup'), { field: 'bind::oc:itemgroup', lang: null })
  assert.deepEqual(parseHeader('label::English (en)'), { field: 'label', lang: 'en' })
})

test('select types split into base and choice list', () => {
  assert.deepEqual(splitType('select_one sex'), { base: 'select_one', list: 'sex' })
  assert.deepEqual(splitType('select_multiple subjects'), { base: 'select_multiple', list: 'subjects' })
  assert.deepEqual(splitType('integer'), { base: 'integer', list: null })
})

test('reads survey, choices and settings', async () => {
  const { survey, choices, settings } = await readWorkbook(await buildWorkbook())

  assert.equal(settings.form_id, 'baseline_survey')
  assert.equal(settings.default_language, 'English (en)')

  const name = survey.find((r) => r.name === 'pupil_name')
  assert.deepEqual({ ...name.label }, { en: 'Pupil name', sw: 'Jina la mwanafunzi' })
  assert.deepEqual({ ...name.hint }, { en: 'Full name' })
  assert.equal(name.required, 'yes')

  assert.deepEqual(choices.sex.map((c) => c.name), ['f', 'm'])
  assert.deepEqual({ ...choices.sex[0].label }, { en: 'Female', sw: 'Mke' })
})

test('every row keeps its spreadsheet row number for the report', async () => {
  const { survey } = await readWorkbook(await buildWorkbook())
  // Header is row 1, so the first survey row is row 2.
  assert.equal(survey[0].__row, 2)
  assert.equal(survey.find((r) => r.name === 'age').__row, 4)
})

test('unconvertible types are flagged, not silently dropped', async () => {
  const { survey } = await readWorkbook(await buildWorkbook())
  const plot = survey.find((r) => r.name === 'plot')
  assert.equal(lookup(plot.type).status, 'unconvertible')
})

test('a workbook with no survey sheet is rejected by name', async () => {
  const ExcelJS = require('exceljs')
  const wb = new ExcelJS.Workbook()
  wb.addWorksheet('Sheet1').addRow(['a'])
  const buf = await wb.xlsx.writeBuffer()
  await assert.rejects(() => readWorkbook(buf), /no "survey" sheet/)
})
