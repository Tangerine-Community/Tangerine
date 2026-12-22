// Writes XLSForm rows back out as a three-sheet workbook. The inverse of
// xlsform/read.js, and the second half of the export direction.
//
// The output is a plain XLSForm with no tool-specific columns.
//
// Callers: src/main.js (the download button), test/export.test.js.
const ExcelJS = require('exceljs')
const { TRANSLATABLE } = require('./read.js')

// The columns a reader expects, in the order a human expects to read them.
// Anything present on a row but absent here is appended afterwards, so a
// column this converter does not know about is carried rather than dropped.
const COLUMN_ORDER = [
  'type', 'name', 'label', 'hint', 'required', 'required_message',
  'relevant', 'constraint', 'constraint_message', 'calculation',
  'appearance', 'readonly', 'default', 'choice_filter'
]

const isLangMap = (value) =>
  value != null && typeof value === 'object' && !Array.isArray(value)

// A field carrying { '': text } had no language column in the first place, so
// it goes back as a bare `label`. Anything else becomes `label::en` -- the
// reader's languageCode() takes the parenthesised code when there is one and
// the whole suffix when there is not, so a bare code round-trips unchanged.
function columnName (field, lang) {
  return lang === '' ? field : field + '::' + lang
}

// Every column any row needs: COLUMN_ORDER first, discovered order after.
function headersFor (rows) {
  const seen = new Map()
  const add = (key, field, lang) => { if (!seen.has(key)) seen.set(key, { field, lang }) }

  for (const row of rows) {
    for (const [field, value] of Object.entries(row)) {
      if (field === '__row') continue
      if (isLangMap(value) && TRANSLATABLE.has(field)) {
        for (const lang of Object.keys(value)) add(columnName(field, lang), field, lang)
      } else {
        add(field, field, null)
      }
    }
  }

  const rank = (key) => {
    const index = COLUMN_ORDER.indexOf(seen.get(key).field)
    return index === -1 ? COLUMN_ORDER.length : index
  }
  // A stable sort keeps the language columns of one field adjacent and in the
  // order they were discovered.
  return [...seen.keys()]
    .map((key, i) => ({ key, i, ...seen.get(key) }))
    .sort((a, b) => (rank(a.key) - rank(b.key)) || (a.i - b.i))
}

function cellFor (row, header) {
  const value = row[header.field]
  if (value == null) return ''
  if (header.lang === null) return isLangMap(value) ? '' : String(value)
  return isLangMap(value) ? String(value[header.lang] ?? '') : ''
}

function addSheet (workbook, name, rows) {
  const sheet = workbook.addWorksheet(name)
  const headers = headersFor(rows)
  if (headers.length === 0) return sheet
  sheet.addRow(headers.map((h) => h.key))
  for (const row of rows) sheet.addRow(headers.map((h) => cellFor(row, h)))
  return sheet
}

// choices arrive grouped by list name, which is how tangerine/read.js hands
// them over and how a select row refers to them. The sheet is flat, so the
// list name becomes a column.
function choiceRows (choices) {
  const rows = []
  for (const [list, entries] of Object.entries(choices || {})) {
    for (const entry of entries) {
      rows.push({ list_name: list, name: entry.name, label: entry.label })
    }
  }
  return rows
}

// __row is this converter's own bookkeeping -- the spreadsheet line a row came
// from. Writing it out would put a stray column in the workbook.
function stripInternal (settings) {
  const { __row, ...rest } = settings || {}
  return rest
}

/**
 * @param {object} parsed { survey, choices, settings } -- the shape
 *   tangerine/read.js returns and xlsform/read.js reads back.
 * @returns {Promise<Buffer>} the .xlsx bytes
 */
function buildWorkbook (parsed) {
  const { survey = [], choices = {}, settings = {} } = parsed || {}
  const workbook = new ExcelJS.Workbook()

  addSheet(workbook, 'survey', survey)
  addSheet(workbook, 'choices', choiceRows(choices))
  // The settings sheet is one row of key/value COLUMNS, not a key/value table
  // -- the same shape xlsform/read.js reads back from settingsRows[0].
  addSheet(workbook, 'settings', [stripInternal(settings)])

  return workbook.xlsx.writeBuffer()
}

module.exports = { buildWorkbook }
