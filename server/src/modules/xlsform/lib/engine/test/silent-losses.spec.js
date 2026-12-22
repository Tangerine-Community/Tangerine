// Every column, setting and attribute the converter does not carry over must
// be named in the report, so the person converting sees it on screen. Before
// this, guidance_hint, required_message, choice_filter, media, default and
// friends were dropped with no word to anyone.
//
// Callers: none -- test file, run by `npm test` (node --test).
const assert = require('node:assert/strict')
const { buildForm } = require('../tangerine/write.js')
const { readForm } = require('../tangerine/read.js')

const dropped = (report) => report.filter((r) => r.status === 'column-dropped')
const about = (report, column) => dropped(report).find((r) => r.column === column)

// An invented market survey with one of each column the converter ignores.
const MARKET = {
  survey: [
    { __row: 2, type: 'text', name: 'stall', label: { '': 'Stall number' },
      guidance_hint: { '': 'Painted on the awning' }, required: 'yes',
      required_message: { '': 'Every stall has a number' } },
    { __row: 3, type: 'select_one region', name: 'region', label: { '': 'Region' } },
    { __row: 4, type: 'select_one town', name: 'town', label: { '': 'Town' },
      choice_filter: 'region = ${region}' },
    { __row: 5, type: 'integer', name: 'traders', label: { '': 'Traders today' },
      default: '1', guidance_hint: { '': 'Count the ones present' } },
    { __row: 6, type: 'note', name: 'map', label: { '': 'Market map' },
      media: { image: 'market.png' }, $kuid: 'ab12cd' },
    { __row: 7, type: 'range', name: 'busy', label: { '': 'How busy?' },
      parameters: 'start=1 end=5 step=1', trigger: '${traders}' }
  ],
  choices: {
    region: [
      { __row: 2, list_name: 'region', name: 'north', label: { '': 'North' } },
      { __row: 3, list_name: 'region', name: 'south', label: { '': 'South' } }
    ],
    town: [
      { __row: 4, list_name: 'town', name: 'ama', label: { '': 'Ama' }, region: 'north', image: { '': 'ama.png' } },
      { __row: 5, list_name: 'town', name: 'oko', label: { '': 'Oko' }, region: 'south' }
    ]
  },
  settings: { __row: 2, form_id: 'market', form_title: 'Market survey',
    version: '2026110201', default_language: 'English (en)', style: 'pages' }
}

test('import: every ignored survey column is reported once, with the rows that use it', () => {
  const { report } = buildForm(MARKET)
  for (const column of ['guidance_hint', 'required_message', 'choice_filter', 'default',
    'media', 'parameters', 'trigger']) {
    assert.ok(about(report, column), column + ' is reported')
  }
  assert.deepEqual(about(report, 'guidance_hint').rows, [2, 5])
  assert.equal(about(report, 'choice_filter').row, 4)
  assert.equal(dropped(report).filter((r) => r.column === 'guidance_hint').length, 1,
    'one entry per column, not one per row')
})

test('import: columns the converter does read are not reported', () => {
  const { report } = buildForm(MARKET)
  for (const column of ['type', 'name', 'label', 'hint', 'required', 'readonly',
    'relevant', 'constraint', 'constraint_message', 'calculation', 'appearance', '__row']) {
    assert.equal(about(report, column), undefined, column + ' is read, so not reported')
  }
})

test('import: bookkeeping columns from other tools ($kuid and the like) are not reported', () => {
  const { report } = buildForm(MARKET)
  assert.equal(dropped(report).some((r) => r.column.startsWith('$')), false)
})

test('import: extra choice columns are reported against the choices sheet', () => {
  const { report } = buildForm(MARKET)
  const filter = about(report, 'choices.region')
  assert.ok(filter, 'the filter column on the choices sheet is reported')
  assert.deepEqual(filter.rows, [4, 5])
  assert.ok(about(report, 'choices.image'))
  assert.equal(about(report, 'choices.list_name'), undefined)
  assert.equal(about(report, 'choices.name'), undefined)
})

test('import: settings beyond id and title are reported; id and title are not', () => {
  const { report } = buildForm(MARKET)
  for (const key of ['version', 'default_language', 'style']) {
    assert.ok(about(report, 'settings.' + key), key + ' is reported')
  }
  for (const key of ['form_id', 'id_string', 'form_title']) {
    assert.equal(about(report, 'settings.' + key), undefined)
  }
})

test('import: a workbook that uses only what converts reports nothing', () => {
  const plain = {
    survey: [{ __row: 2, type: 'text', name: 'q', label: { '': 'Q' }, hint: { '': 'h' } }],
    choices: {},
    settings: { __row: 2, form_id: 'f', id_string: 'f', form_title: 'F' }
  }
  assert.deepEqual(buildForm(plain).report, [])
})

// --- export: Tangerine -> XLSForm ------------------------------------------

const PRICES = `<tangy-form id="prices" title="Prices">
  <tangy-form-item id="p" title="Prices">
    <template>
      <tangy-input name="price" type="number" label="Price" min="1" max="500"></tangy-input>
      <tangy-input name="note" label="Anything else?"></tangy-input>
    </template>
  </tangy-form-item>
</tangy-form>`

test('export: min and max on an input are reported, not lost silently', () => {
  const { report } = readForm(PRICES)
  const entry = report.find((r) => r.name === 'price')
  assert.ok(entry, 'price is reported')
  assert.match(entry.reason, /min="1"/)
  assert.match(entry.reason, /max="500"/)
  assert.equal(report.some((r) => r.name === 'note'), false, 'an input without them is not')
})
