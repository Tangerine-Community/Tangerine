const ExcelJS = require('exceljs')

// Reads an XLSForm workbook into plain rows. Accepts an ArrayBuffer (browser
// File.arrayBuffer()) or a Node Buffer, so the same module serves the page and
// the tests.
//
// Multilingual columns are folded into objects keyed by language code:
//   "label::English (en)" and "label::Kiswahili (sw)"
//     -> { label: { en: '...', sw: '...' } }
// A bare "label" column becomes { label: { '': '...' } }; the empty key means
// "the default language", resolved against settings.default_language later.

// The fields read as one column per language. xlsform/write.js imports this,
// so the two directions cannot drift. ('media::image' used to be listed too,
// but parseHeader splits at the first '::', so it could never match.)
const TRANSLATABLE = new Set(['label', 'hint', 'guidance_hint', 'constraint_message',
  'required_message', 'image', 'audio', 'video'])

// "English (en)" -> "en".  "English" -> "English".  "" -> "".
function languageCode (suffix) {
  if (!suffix) return ''
  const m = suffix.match(/\(([^)]+)\)\s*$/)
  return m ? m[1].trim() : suffix.trim()
}

function parseHeader (raw) {
  const header = String(raw == null ? '' : raw).trim()
  const idx = header.indexOf('::')
  if (idx === -1) return { field: header, lang: TRANSLATABLE.has(header) ? '' : null }
  const field = header.slice(0, idx).trim()
  const suffix = header.slice(idx + 2).trim()
  // bind::, instance:: and body:: are XForm passthroughs, not translations.
  if (field === 'bind' || field === 'instance' || field === 'body') {
    return { field: header, lang: null }
  }
  return { field, lang: languageCode(suffix) }
}

// ExcelJS gives rich text, formulas and hyperlinks as objects. Everything in an
// XLSForm is meant to be read as text, so flatten to a trimmed string.
function cellText (value) {
  if (value == null) return ''
  if (typeof value === 'string') return value.trim()
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  if (value instanceof Date) return value.toISOString().slice(0, 10)
  if (Array.isArray(value.richText)) return value.richText.map((r) => r.text).join('').trim()
  // A formula cell carries its cached result; an error result ({error:'#REF!'})
  // has no text, and a shared formula ({sharedFormula:'D3'}) has no value at
  // all. Real published templates are full of both, and String() on either of them
  // yields the literal text "[object Object]" in the converted form.
  if (value.result != null) {
    return typeof value.result === 'object' ? '' : String(value.result).trim()
  }
  if (value.formula != null || value.sharedFormula != null) return ''
  if (value.text != null) {
    return typeof value.text === 'object' ? '' : String(value.text).trim()
  }
  if (typeof value === 'object') return ''
  return String(value).trim()
}

function sheetToRows (sheet) {
  if (!sheet) return []
  const headers = []
  const headerRow = sheet.getRow(1)
  headerRow.eachCell({ includeEmpty: true }, (cell, col) => {
    headers[col] = parseHeader(cellText(cell.value))
  })

  const rows = []
  sheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
    if (rowNumber === 1) return
    // rowNumber is the spreadsheet's own 1-based row, kept so the conversion
    // report can point a human at the line they need to fix.
    // Keys are header text from an untrusted workbook: with a prototype,
    // "__proto__::x (y)" set Object.prototype.y and "constructor::keys (x)"
    // overwrote Object.keys, server-wide. No prototype, no inherited keys.
    const out = Object.assign(Object.create(null), { __row: rowNumber })
    let empty = true
    row.eachCell({ includeEmpty: false }, (cell, col) => {
      const head = headers[col]
      if (!head || !head.field) return
      const text = cellText(cell.value)
      if (text === '') return
      empty = false
      if (head.lang === null) {
        out[head.field] = text
      } else {
        out[head.field] = out[head.field] || Object.create(null)
        out[head.field][head.lang] = text
      }
    })
    // A survey row with neither a type nor a name is not a question. The published
    // XLSForm template ships hundreds of rows carrying only prefilled translation
    // placeholders; counting them as questions swamps the conversion report.
    const isFiller = sheet.name.trim().toLowerCase() === 'survey' && !out.type && !out.name
    if (!empty && !isFiller) rows.push(out)
  })
  return rows
}

async function readWorkbook (input) {
  const workbook = new ExcelJS.Workbook()
  // An exact copy, never input.buffer: Node hands small Buffers out of a shared
  // pool, so .buffer can carry another upload's bytes after this one, and the
  // zip reader takes the LAST end-of-directory record it finds -- that one's.
  const buffer = input instanceof ArrayBuffer ? input : Uint8Array.prototype.slice.call(input)
  await workbook.xlsx.load(buffer)

  // Sheet names are matched case-insensitively; real forms in the wild use
  // "Survey" and "survey" interchangeably.
  const byName = (want) => workbook.worksheets.find(
    (s) => s.name.trim().toLowerCase() === want)

  const survey = sheetToRows(byName('survey'))
  const choiceRows = sheetToRows(byName('choices') || byName('choice'))
  const settingsRows = sheetToRows(byName('settings'))

  if (!byName('survey')) {
    throw Object.assign(new Error('Not an XLSForm: the workbook has no "survey" sheet. ' +
      `Sheets found: ${workbook.worksheets.map((s) => s.name).join(', ') || 'none'}`), { code: 'NO_SURVEY' })
  }

  // choices are grouped by list_name so a select row can look up its own list.
  const choices = Object.create(null)
  for (const row of choiceRows) {
    const list = row.list_name || row.list__name || row.listname
    if (!list) continue
    ;(choices[list] = choices[list] || []).push(row)
  }

  // The settings sheet is one row of key/value columns, not a key/value table.
  const settings = settingsRows[0] || Object.create(null)

  // Every other sheet, keyed by its lowercased name: a choice file travels as one.
  const sheets = Object.create(null)
  const FORM_SHEETS = new Set(['survey', 'choices', 'choice', 'settings'])
  for (const sheet of workbook.worksheets) {
    const key = sheet.name.trim().toLowerCase()
    if (FORM_SHEETS.has(key) || Object.hasOwn(sheets, key)) continue
    const columns = []
    sheet.getRow(1).eachCell({ includeEmpty: false }, (cell) => {
      const field = parseHeader(cellText(cell.value)).field
      if (field && !columns.includes(field)) columns.push(field)
    })
    sheets[key] = { columns, rows: sheetToRows(sheet) }
  }

  return { survey, choices, settings, sheets, sheetNames: workbook.worksheets.map((s) => s.name) }
}

module.exports = { TRANSLATABLE, languageCode, parseHeader, cellText, readWorkbook }
