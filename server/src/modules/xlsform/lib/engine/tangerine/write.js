// Turns XLSForm rows into a Tangerine form.html plus its forms.json entry.
//
// Two rules govern everything here:
//   - Only elements the Tangerine editor claims are emitted, so the converted
//     form stays editable in the editor afterwards.
//   - Nothing is guessed at. A row or a rule that cannot be represented is
//     dropped and named in the report, with the spreadsheet row number.
const { lookup, own, APPEARANCE_OVERRIDES, XLS_NAME } = require('../map.js')
const { transpile, typeMapOf, GRID_ATTEMPTED } = require('../expr/from-xpath.js')
const { unflatten } = require('../../../../roster/services/loc-tree.js')

// --- text helpers ----------------------------------------------------------

// Attribute values are quoted with ", so " must be escaped or the markup
// breaks. & goes first, or it double-escapes the entities added after it.
const attr = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;')
  .replace(/"/g, '&quot;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')

// Element text content: quotes are legal here, angle brackets are not.
const text = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')

// Text bound for an attribute tangy-form renders with innerHTML (label,
// hint-text, error-text, title). The workbook is untrusted, so < and > become
// entities and reach the screen as text; attr() then escapes once more for the
// file. & is left alone: an entity in innerHTML decodes to text, never markup.
const markupFree = (s) => String(s == null ? '' : s).replace(/</g, '&lt;').replace(/>/g, '&gt;')

// A label cell is { en: '...', sw: '...' } once the reader has folded the
// language columns. One unlabelled language emits bare text; more than one
// emits the t-lang elements Tangerine translates against.
//
// `raw` selects the escaping layer, and getting this wrong double-escapes.
// An attribute value is escaped once by attr() on the way out, and the browser
// decodes it once on the way in -- so the text handed to attr() must be raw, or
// an ampersand in a label reaches the tablet as "&amp;". Element content gets
// no second pass, so it is escaped here instead.
// `opts.langMode` is a WHOLE-FORM choice, never per question -- a form is
// either translated by Tangerine or it is not, and a mix would leave some
// screens blank in a language the deployment has no translation file for.
//
//   'tlang'   <t-lang xx> elements; Tangerine picks at run time. The default.
//   'single'  one chosen language, plain text. `opts.language` says which.
//   'all'     every language, plain text, one per line -- what a bilingual
//             paper form does.
// Turns the Markdown bold, italic and line breaks from read.js toMarkdownText
// back into HTML. Runs after escaping and adds only these three tags.
// A delimiter with a space inside it ("2 * 3 * 4") is not emphasis.
const fromMarkdown = (s) => s
  .replace(/\*\*(?!\s)([^*\n]+?)(?<!\s)\*\*/g, '<strong>$1</strong>')
  .replace(/\*(?!\s)([^*\n]+?)(?<!\s)\*/g, '<em>$1</em>')
  .replace(/\r?\n/g, '<br>')

function localised (value, raw = false, opts = {}) {
  const esc = (s) => fromMarkdown((raw ? markupFree : text)(s))
  if (value == null) return ''
  if (typeof value === 'string') return esc(value)
  const langs = Object.entries(value).filter(([, v]) => v !== '')
  if (langs.length === 0) return ''
  if (langs.length === 1 && langs[0][0] === '') return esc(langs[0][1])

  if (opts.langMode === 'single') {
    // Falling back to the first language matters: a language the workbook does
    // not carry must not blank out every label in the form.
    const picked = langs.find(([lang]) => aliasLang(lang) === opts.language) || langs[0]
    return esc(picked[1])
  }
  if (opts.langMode === 'all') {
    // An untranslated column just repeats its neighbour -- real workbooks are
    // full of them -- and printing the same words twice is noise, not
    // information. Only an exact repeat is dropped; anything else is a real
    // difference the operator should see.
    // <br> takes the same single escape as the t-lang tags below: attr()
    // escapes it once, the browser decodes it once on the way back in.
    return [...new Set(langs.map(([, v]) => String(v)))].map(esc).join('<br>')
  }
  return langs
    .map(([lang, v]) => '<t-lang ' + aliasLang(lang || 'en') + '>' + esc(v) + '</t-lang>')
    .join('')
}

// The languages a workbook actually carries, in the order the columns appear,
// already aliased to the codes Tangerine uses.
function languagesOf (survey = []) {
  const langs = []
  for (const row of survey) {
    for (const field of ['label', 'hint']) {
      const value = row[field]
      if (!value || typeof value !== 'object') continue
      for (const [lang, text] of Object.entries(value)) {
        const code = aliasLang(lang)
        if (text !== '' && code !== '' && !langs.includes(code)) langs.push(code)
      }
    }
  }
  return langs
}

// XLSForm writes "Spanish (es)"; Tangerine's Spanish is es_gt. Only aliases
// that actually differ are listed -- everything else passes through.
const LANG_ALIASES = { es: 'es_gt' }

// Maps a bare language name from a header such as "label::English" to the
// IANA code Tangerine matches translations on.
const LANG_NAMES = {
  english: 'en', french: 'fr', francais: 'fr', 'français': 'fr',
  spanish: 'es_gt', espanol: 'es_gt', 'español': 'es_gt',
  portuguese: 'pt', 'português': 'pt', arabic: 'ar', 'العربية': 'ar',
  swahili: 'sw', kiswahili: 'sw', amharic: 'am', hausa: 'ha', somali: 'so',
  chichewa: 'ny', setswana: 'tn', zulu: 'zu', shona: 'sn', german: 'de',
  italian: 'it', dutch: 'nl', hindi: 'hi', urdu: 'ur', bengali: 'bn',
  nepali: 'ne', khmer: 'km', indonesian: 'id', filipino: 'fil', tagalog: 'fil'
}

const aliasLang = (code) => {
  const raw = String(code == null ? '' : code).trim()
  if (own(LANG_ALIASES, raw)) return LANG_ALIASES[raw]
  const named = own(LANG_NAMES, raw.toLowerCase())
  // The code becomes an attribute NAME on <t-lang>; nothing but a code survives.
  return named || raw.replace(/[^A-Za-z0-9_-]/g, '')
}

// A key this converter cannot turn into a code: too long to be an IANA code
// and not a name it knows. Emitting it would produce a t-lang tag that matches
// no translation file, so it is named in the report instead of passing quietly.
function unknownLanguage (code) {
  const raw = String(code == null ? '' : code).trim()
  if (raw === '' || raw.length <= 3 || raw.includes('_') || raw.includes('-')) return false
  return !own(LANG_NAMES, raw.toLowerCase())
}

const indent = (s, by) => s.split('\n').map((l) => (l ? ' '.repeat(by) + l : l)).join('\n')

// A JavaScript string literal, for the expressions emitted into attributes.
const quote = (s) => "'" + String(s).replace(/\\/g, '\\\\').replace(/'/g, "\\'") + "'"

// --- element emission ------------------------------------------------------

// A grid is not a select. tangy-timed and tangy-untimed-grid build one
// tangy-toggle-button per <option> and take the button's NAME from
// option.value (tangy-timed.js:452, tangy-untimed-grid.js:387); Tangerine then
// composes the stored variable from the grid's own name plus that position.
// Authored content numbers them 1..n -- content-sets/attendance/client/
// russian/form.html:282 -- so carrying an XLSForm choice code across would
// break the naming the reports rely on.
const NUMBERED_OPTIONS = new Set(['tangy-timed', 'tangy-untimed-grid'])

const CHOICE_NAME = /^[\p{L}\p{N}_.:-]+$/u

function optionsFor (list, choices, opts, element) {
  const rows = own(choices, list) || []
  const numbered = NUMBERED_OPTIONS.has(element)
  return rows.map((choice, i) =>
    '<option value="' + attr(numbered ? i + 1 : choice.name) + '">' +
    localised(choice.label, false, opts) + '</option>')
}

// `appearance` sometimes changes which element is emitted, not just its look.
// The upload pane calls this too, so it cannot show one element and emit another.
function elementFor (row, entry) {
  // An operator's explicit choice beats an appearance rule.
  if (entry.forced) return entry.element
  const overrides = own(APPEARANCE_OVERRIDES, entry.base)
  if (overrides && row.appearance) {
    const words = String(row.appearance).split(/\s+/)
    for (const [appearance, element] of Object.entries(overrides)) {
      if (words.includes(appearance)) return element
    }
  }
  return entry.element
}

// XLSForm accepts yes, true or 1 for required, in any case, and ExcelJS hands
// back a real boolean when the cell is one. Only "yes" was accepted before,
// which made every question in an exported XLSForm come out optional.
const TRUTHY = /^(yes|y|true|1)$/i
const isTruthy = (v) => v === true || TRUTHY.test(String(v == null ? '' : v).trim())

function buildElement (row, entry, choices, types, report, opts) {
  const element = elementFor(row, entry)
  const attrs = [['name', row.name]]

  for (const [key, value] of Object.entries(entry.attrs || {})) attrs.push([key, value])

  // integer and decimal both emit type="number", so nothing in the markup
  // tells them apart and the export direction could only guess. allowed-pattern
  // is a real tangy-input property (tangy-input.js: allowedPattern), and it
  // also stops an integer question accepting "3.7" on the tablet.
  if (entry.numeric === 'int' && element === 'tangy-input') {
    attrs.push(['allowed-pattern', '[0-9]'])
  }

  // Not every element calls its question text `label`. tangy-box renders a
  // <slot>, so its text is content; tangy-consent declares `prompt` and has no
  // label property at all, so a label attribute there would silently leave the
  // tablet showing tangy-consent's own default wording.
  const label = localised(row.label, true, opts)
  if (label && !entry.labelAsContent) {
    attrs.push([element === 'tangy-consent' ? 'prompt' : 'label', label])
  }

  const hint = localised(row.hint, true, opts)
  if (hint) attrs.push(['hint-text', hint])

  if (isTruthy(row.required)) attrs.push(['required', ''])
  if (isTruthy(row.readonly)) attrs.push(['disabled', ''])

  // A horizontal select lays its options out in columns.
  if (row.appearance && /\bhorizontal\b/.test(row.appearance) &&
      (element === 'tangy-radio-buttons' || element === 'tangy-checkboxes')) {
    attrs.push(['columns', '2'])
  }

  // Grid settings exist nowhere in XLSForm -- auto-stop in particular counts
  // PRESSED buttons, and EGRA convention is that pressed means incorrect. They
  // can only come from the operator, so they arrive with the overrides.
  const grid = own(opts.grids || {}, row.name)
  if (grid && (element === 'tangy-timed' || element === 'tangy-untimed-grid')) {
    if (grid.columns) attrs.push(['columns', String(grid.columns)])
    if (grid.autoStop) {
      attrs.push(['auto-stop', String(grid.autoStop)])
      attrs.push(['auto-stop-mode', grid.autoStopMode || 'consecutive'])
    }
    if (grid.duration && element === 'tangy-timed') {
      attrs.push(['duration', String(grid.duration)])
    }
  }

  // relevant -> show-if. A refusal drops the rule but keeps the question, and
  // says so: a question shown always is far better than one that silently
  // never appears.
  const showIf = translate(row, 'relevant', types, report)
  if (showIf) attrs.push(['show-if', showIf])

  // constraint -> valid-if. tangy-form-item evaluates valid-if on next and back
  // and sets input.invalid itself (tangy-form-item.js:905, :987), so this is
  // one attribute where the on-change handler used to hand-roll the same check.
  const validIf = translate(row, 'constraint', types, report)
  if (validIf) {
    // An unanswered question is not a failed constraint -- `required` is what
    // makes an answer mandatory, and XLSForm agrees: a constraint on a blank
    // value does not fire.
    const value = 'getValue(' + quote(row.name) + ')'
    attrs.push(['valid-if', value + " === '' || " + value + ' == null || (' + validIf + ')'])
    attrs.push(['error-text',
      localised(row.constraint_message, true, opts) || 'This answer is not valid.'])
  }

  const open = '<' + element + attrs
    .map(([k, v]) => (v === '' ? ' ' + k : ' ' + k + '="' + attr(v) + '"'))
    .join('')

  // Every element is explicitly closed. A self-closing custom element is not
  // valid HTML, and tangy-form-item would swallow the rest of the form.
  const options = entry.list ? optionsFor(entry.list, choices, opts, element) : []
  if (options.length) {
    return open + '>\n' + indent(options.join('\n'), 2) + '\n</' + element + '>'
  }
  if (entry.labelAsContent && label) {
    return open + '>' + localised(row.label, false, opts) + '</' + element + '>'
  }
  return open + '></' + element + '>'
}

// --- item-level handlers ---------------------------------------------------

// calculate has no per-element attribute in tangy-form, so it stays a statement
// in the item's on-change handler. constraint does not -- see valid-if above.
// XLSForm names may hold - and ., which inputs.a-b would read as subtraction.
const JS_IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/
const inputRef = (name) => 'inputs' + (JS_IDENTIFIER.test(name) ? '.' + name : '[' + quote(name) + ']')

function handlersFor (rows, types, report) {
  const lines = []
  for (const row of rows) {
    const js = translate(row, 'calculation', types, report)
    if (js) lines.push('if (' + inputRef(row.name) + ') ' + inputRef(row.name) + '.value = ' + js)
  }
  return lines
}

// The one path every rule takes: translated, or named in the report with its
// spreadsheet row. `what` names the rule; `at` overrides where it came from
// (a screen gate reports against its begin_group row).
function translate (row, column, types, report, what = column, at = row) {
  const expr = row[column]
  if (!expr) return null
  const result = transpile(expr, { types, self: row.name })
  if (result.ok) return result.js
  report.push({
    row: at.__row,
    name: at.name,
    status: 'logic-dropped',
    reason: what + ' not translated (' + result.reason + '): ' + expr
  })
  return null
}

// --- grouping --------------------------------------------------------------

// A tangy-form-item is one screen. begin_group opens one; rows outside any
// group collect into a single item, because a Tangerine form with no item
// renders nothing at all.
function groupRows (survey) {
  const items = []
  let current = null
  const open = (id, title, gate) => {
    current = { id, title, rows: [], gate }
    items.push(current)
    return current
  }

  for (const row of survey) {
    const entry = lookup(row.type)

    if (entry.base === 'begin_group') {
      // A relevant here gates the whole screen, not one input -- see the
      // screen-gate comment in buildForm. The name becomes the item id.
      open(XLS_NAME.test(row.name || '') ? row.name : 'item' + (items.length + 1), row.label,
        row.relevant ? { expr: row.relevant, row: row.__row, name: row.name } : null)
      continue
    }
    if (entry.base === 'end_group') { current = null; continue }
    if (!current) open('item' + (items.length + 1), null)
    current.rows.push(row)
  }

  return items.filter((item) => item.rows.length > 0)
}

/**
 * Wraps a repeat's elements in a tangy-input-groups.
 * @param {{row: object, elements: string[]}} frame the begin_repeat row and its elements
 * @param {object} opts buildForm options, for the label language
 * @returns {string} the tangy-input-groups markup
 */
function inputGroups (frame, opts) {
  const { row } = frame
  const count = String(row.repeat_count == null ? '' : row.repeat_count).trim()
  const attrs = [
    ['name', XLS_NAME.test(row.name || '') ? row.name : 'repeat_' + row.__row],
    ['label', localised(row.label, true, opts) || '']
  ]
  if (/^\d+$/.test(count)) attrs.push(['initial-count', count], ['max-count', count])
  return '<tangy-input-groups' + attrs.map(([k, v]) => ' ' + k + '="' + attr(v) + '"').join('') + '>\n' +
    indent(frame.elements.join('\n'), 2) + '\n</tangy-input-groups>'
}

/**
 * Builds a location list from a choice-file sheet. Each column is a level and
 * each row one location per level; a name/label pair is the last level, named
 * after the list. Rows with an empty cell or a bad name are left out and returned.
 * @param {string} id the list id
 * @param {{columns: string[], rows: object[]}} sheet the sheet's header fields and rows
 * @param {function(*): string} cell a cell as plain text
 * @returns {{list: object, levels: string[], skipped: number[]}} the nested list, its levels, skipped row numbers
 */
function locationListOf (id, sheet, cell) {
  const named = sheet.columns.includes('name')
  const above = sheet.columns.filter((c) => c !== '__row' && !(named && (c === 'name' || c === 'label')))
  const levels = [...above, ...(named ? [id] : [])].map((l) => l.replace(/,/g, ''))
  const slug = (l) => l.replace(/[^A-Za-z0-9_-]/g, '_')
  const used = new Set()
  const unique = (want) => {
    let got = want
    for (let n = 2; used.has(got); n++) got = want + '-' + n
    used.add(got)
    return got
  }
  const nodes = []
  const byPath = new Map()
  const skipped = []
  for (const row of sheet.rows) {
    const labels = above.map((c) => markupFree(cell(row[c])))
    const code = named ? cell(row.name) : ''
    if (labels.some((l) => !l) || (named && (!CHOICE_NAME.test(code) || code.startsWith('__')))) { skipped.push(row.__row); continue }
    let parent = 'root'
    let path = ''
    labels.forEach((label, i) => {
      path += '\u0000' + label
      if (!byPath.has(path)) {
        const node = { id: unique(slug(levels[i]) + '-' + (nodes.length + 1)), label, level: levels[i], parent }
        byPath.set(path, node.id)
        nodes.push(node)
      }
      parent = byPath.get(path)
    })
    if (named) nodes.push({ id: unique(code), label: markupFree(cell(row.label)) || code, level: id, parent })
  }
  const list = unflatten({ id, name: id, locationsLevels: levels, locations: nodes, metadata: {} })
  return { list, levels, skipped }
}

// --- what is not carried over ----------------------------------------------

// The columns this file reads. Anything else on a row is dropped, so it is
// named once per column with the rows that use it -- guidance_hint, media,
// choice_filter and default used to vanish with no word to anyone.
const READ_COLUMNS = new Set(['__row', 'type', 'name', 'label', 'hint', 'required',
  'readonly', 'relevant', 'constraint', 'constraint_message', 'calculation', 'appearance', 'repeat_count'])
const READ_CHOICE_COLUMNS = new Set(['__row', 'list_name', 'list__name', 'listname', 'name', 'label'])
const READ_SETTINGS = new Set(['__row', 'form_id', 'id_string', 'form_title'])

function reportUnread (rows, read, sheet, report) {
  const seen = new Map()
  for (const row of rows) {
    for (const key of Object.keys(row)) {
      // $kuid, $autoname and friends are another tool's bookkeeping, not the form.
      if (read.has(key) || key.startsWith('$')) continue
      if (!seen.has(key)) seen.set(key, [])
      seen.get(key).push(row.__row)
    }
  }
  for (const [key, at] of seen) {
    report.push({
      row: at[0],
      rows: at,
      name: '',
      column: (sheet === 'survey' ? '' : sheet + '.') + key,
      status: 'column-dropped',
      reason: 'the ' + sheet + ' column "' + key + '" is not carried over (row' +
        (at.length === 1 ? ' ' : 's ') + at.join(', ') + ')'
    })
  }
}

// --- the converter ---------------------------------------------------------

/**
 * @param {object} parsed { survey, choices, settings, sheets } from xlsform/read.js
 * @param {object} opts overrides, grids, langMode, language, and takenLists (location list ids in use)
 * @returns {{html: string, formsJsonEntry: object, report: Array, locationLists: Array<{id: string, list: object}>}}
 */
function buildForm (parsed, opts = {}) {
  const { settings = {} } = parsed
  const report = []
  // A name ends up in attributes and in generated JavaScript, so one pyxform
  // would refuse is not carried: the question is dropped and named. A screen
  // keeps its questions under a generated id (groupRows).
  const survey = []
  for (const row of parsed.survey || []) {
    const base = lookup(row.type).base
    if (row.name && base === 'dateTime' && XLS_NAME.test(row.name)) {
      survey.push({ ...row, type: 'date', name: row.name + '_date' })
      survey.push({ __row: row.__row, type: 'time', name: row.name + '_time', required: row.required, relevant: row.relevant })
      report.push({ row: row.__row, name: row.name, type: base, status: 'approximated', reason: lookup(row.type).note })
      continue
    }
    if (!row.name || XLS_NAME.test(row.name) || base === 'end_group' || base === 'end_repeat') {
      survey.push(row)
      continue
    }
    report.push({
      row: row.__row,
      name: '',
      type: base,
      status: 'unconvertible',
      reason: 'the name ' + JSON.stringify(String(row.name)) + ' is not an XLSForm name (a letter or _ first, ' +
        'then only letters, digits, _ - and .)'
    })
    if (base === 'begin_group' || base === 'begin_repeat') survey.push(row)
  }
  // A choice name is an <option value>, and tangy-select copies it into its
  // own shadow DOM with innerHTML (tangy-select.js:160-171), where attr()'s
  // escaping is already undone -- a quote there ends the attribute. Only codes
  // made of letters (any script), digits, _ . : and - are carried; any other
  // choice is dropped and named.
  const choices = Object.create(null)
  for (const [list, entries] of Object.entries(parsed.choices || {})) {
    choices[list] = []
    for (const choice of Array.isArray(entries) ? entries : []) {
      if (CHOICE_NAME.test(String(choice.name == null ? '' : choice.name))) {
        choices[list].push(choice)
        continue
      }
      report.push({
        row: choice.__row,
        sheet: 'choices',
        name: '',
        status: 'unconvertible',
        reason: 'the choice ' + JSON.stringify(String(choice.name == null ? '' : choice.name)) + ' in list "' + list +
          '" is not a choice code (only letters, digits, _ . : and -), so it is not carried over'
      })
    }
  }
  // overrides: { fieldName: 'tangy-select' } from the review pane. An override
  // replaces the element the type table chose, and nothing else -- the label,
  // the rules and the choices are still the workbook's.
  const overrides = Object.assign(Object.create(null), opts.overrides)
  // The type map is built over the whole sheet first, so an expression
  // referencing a field declared further down still resolves.
  const types = typeMapOf(survey)
  // `forced` stops elementFor's appearance rules from overriding the
  // operator's own choice. labelAsContent follows the element, not the
  // XLSForm type: only tangy-box renders a slot.
  const chosenFor = (row) => {
    const entry = lookup(row.type)
    return overrides[row.name]
      ? { ...entry, element: overrides[row.name], forced: true, labelAsContent: overrides[row.name] === 'tangy-box' }
      : entry
  }
  // The export adds an integer <grid>_attempted after a timed grid (read.js).
  // Once that grid is a tangy-timed again it counts the last item reached
  // itself, so the question is not carried and rules reading it read the
  // grid's own count (from-xpath.js). Timed grids only.
  const gridOf = new Map()
  for (const row of survey) {
    if (!row.name || elementFor(row, chosenFor(row)) !== 'tangy-timed') continue
    const attempted = survey.find((r) => r.name === row.name + '_attempted' && lookup(r.type).base === 'integer')
    if (!attempted) continue
    gridOf.set(attempted.name, row.name)
    types[attempted.name] = GRID_ATTEMPTED
  }

  // file name -> { id, list, levels } or null when the workbook has no sheet for it.
  const sheets = parsed.sheets || {}
  const takenLists = new Set(opts.takenLists || [])
  const locationLists = []
  const listsByFile = new Map()
  const cell = (v) => {
    if (v == null) return ''
    if (typeof v !== 'object') return String(v).trim()
    const lang = opts.language && Object.hasOwn(v, opts.language) ? opts.language : Object.keys(v)[0]
    return String(v[lang] == null ? '' : v[lang]).trim()
  }
  const stemOf = (file) => String(file).replace(/\.[^.]*$/, '')
  const locationFor = (file, at) => {
    if (listsByFile.has(file)) return listsByFile.get(file)
    const sheet = own(sheets, String(file).toLowerCase()) || own(sheets, stemOf(file).toLowerCase())
    let made = null
    if (sheet) {
      const want = stemOf(file).toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|-+$/g, '') || 'choices'
      let id = want
      for (let n = 2; takenLists.has(id); n++) id = want + '-' + n
      takenLists.add(id)
      const { list, levels, skipped } = locationListOf(id, sheet, cell)
      if (skipped.length) {
        report.push({ row: at.__row, name: at.name, status: 'approximated',
          reason: 'rows ' + skipped.join(', ') + ' of the sheet ' + stemOf(file) + ' have an empty cell or a name that is not a choice code, so they are not in the location list' })
      }
      made = { id, list, levels }
      locationLists.push({ id, list })
    }
    listsByFile.set(file, made)
    return made
  }

  // Names each column language this converter cannot turn into an IANA code.
  for (const lang of languagesOf(survey)) {
    if (!unknownLanguage(lang)) continue
    report.push({
      row: 1,
      name: '',
      status: 'approximated',
      reason: 'language column "' + lang + '" is not an IANA code and is not a ' +
        'language name this converter knows, so its t-lang tags will not match ' +
        'a translation file; write the header as "label::' + lang + ' (xx)"'
    })
  }

  reportUnread(survey, READ_COLUMNS, 'survey', report)
  reportUnread(Object.values(choices).flat(), READ_CHOICE_COLUMNS, 'choices', report)
  reportUnread([settings], READ_SETTINGS, 'settings', report)

  const formId = settings.form_id || settings.id_string ||
    settings.form_title || 'converted_form'
  const title = settings.form_title || formId

  // Screen gates. tangy-form-item has no item-level show-if: skip-if and
  // friends are read off inputs only (tangy-form-item.js:533, :540). A whole
  // screen is turned on and off from the FORM's on-change with
  // sectionEnable/sectionDisable -- aliases of itemEnable/itemDisable
  // (tangy-form.js:730-735), and the shape real Tangerine content already uses.
  // Without this a `relevant` on a begin_group row vanished and the section
  // showed unconditionally.
  const gates = []
  const items = groupRows(survey)
  for (const item of items) {
    if (!item.gate) continue
    // No `self` for a gate: `.` means nothing on a screen.
    const js = translate({ gate: item.gate.expr }, 'gate', types, report, 'screen gate',
      { __row: item.gate.row, name: item.gate.name || item.id })
    if (js) {
      gates.push('if (' + js + ') {\n' +
        '  sectionEnable(' + quote(item.id) + ')\n' +
        '} else {\n' +
        '  sectionDisable(' + quote(item.id) + ')\n' +
        '}')
    }
  }

  const itemsHtml = items.map((item, index) => {
    const elements = []
    // Open repeats, innermost last; a repeat inside a repeat is not opened.
    const frames = []
    let nested = 0
    const out = () => frames.length ? frames[frames.length - 1].elements : elements
    const close = () => elements.push(inputGroups(frames.pop(), opts))

    for (const row of item.rows) {
      const entry = lookup(row.type)

      if (entry.base === 'begin_repeat') {
        if (frames.length) {
          nested++
          report.push({ row: row.__row, name: row.name || '', type: entry.base, status: 'unconvertible',
            reason: 'a repeat inside a repeat is not supported; its questions join the outer copy' })
          continue
        }
        frames.push({ row, elements: [] })
        report.push({ row: row.__row, name: row.name || '', type: entry.base, status: 'approximated', reason: entry.note })
        if (row.repeat_count != null && !/^\d+$/.test(String(row.repeat_count).trim())) {
          report.push({ row: row.__row, name: row.name || '', type: entry.base, status: 'approximated',
            reason: 'repeat_count "' + row.repeat_count + '" is not a fixed number, so it is not carried over' })
        }
        continue
      }
      if (entry.base === 'end_repeat') {
        if (nested) nested--
        else if (frames.length) close()
        continue
      }

      if (entry.status === 'metadata') continue
      if (entry.status === 'unconvertible') {
        report.push({
          row: row.__row,
          name: row.name || '',
          type: entry.base,
          status: 'unconvertible',
          reason: entry.note || 'no Tangerine equivalent'
        })
        continue
      }
      if (!entry.element) {
        if (entry.status === 'approximated') {
          report.push({ row: row.__row, name: row.name || '', type: entry.base, status: 'approximated', reason: entry.note })
        }
        continue
      }

      // A tangy element with no name cannot store a value -- it is broken on
      // the tablet, not merely unnamed, and the editor cannot repair it.
      // The published XLSForm template carries rows with a label and no name, and
      // emitting name="" for them converted a whole file into nothing.
      if (!row.name) {
        report.push({
          row: row.__row,
          name: '',
          type: entry.base,
          status: 'unconvertible',
          reason: 'the row has no name, and a tangy element with no name cannot store an answer'
        })
        continue
      }

      if (gridOf.has(row.name)) {
        report.push({
          row: row.__row,
          name: row.name,
          type: entry.base,
          status: 'approximated',
          reason: 'not carried as a question: the timed grid "' + gridOf.get(row.name) +
            '" counts the last item reached itself, and rules reading this read that count'
        })
        continue
      }
      let chosen = chosenFor(row)
      if (entry.base === 'select_one_from_file') {
        const made = locationFor(entry.list, row)
        if (!made) {
          report.push({ row: row.__row, name: row.name, type: entry.base, status: 'unconvertible',
            reason: 'the choice file ' + entry.list + ' is not in the workbook: add its rows as a sheet named ' + stemOf(entry.list) })
          continue
        }
        chosen = { ...chosen, list: null }
        if (elementFor(row, chosen) === 'tangy-location') {
          chosen.attrs = { 'location-src': './assets/locations/' + made.id + '.json', 'show-levels': made.levels.join(',') }
        }
      }
      out().push(buildElement(row, chosen, choices, types, report, opts))
      if (entry.status === 'approximated') {
        report.push({
          row: row.__row,
          name: row.name,
          type: entry.base,
          status: 'approximated',
          reason: entry.note || 'converted with a loss of fidelity'
        })
      }
    }

    while (frames.length) close()
    if (elements.length === 0) return null

    const handlers = handlersFor(item.rows, types, report)
    const itemAttrs = [
      ['id', item.id || 'item' + (index + 1)],
      ['title', localised(item.title, true, opts) || '']
    ]
    const onChange = handlers.length
      ? ' on-change="\n' + attr(indent(handlers.join('\n'), 2)) + '\n"'
      : ''

    return '<tangy-form-item' +
      itemAttrs.map(([k, v]) => ' ' + k + '="' + attr(v) + '"').join('') +
      onChange + '>\n' +
      indent(elements.join('\n'), 2) + '\n' +
      '</tangy-form-item>'
  }).filter(Boolean)

  const formOnChange = gates.length
    ? ' on-change="\n' + attr(indent(gates.join('\n'), 2)) + '\n"'
    : ''

  const html =
    '<tangy-form id="' + attr(formId) + '" title="' + attr(markupFree(title)) + '"' +
    formOnChange + '>\n' +
    indent(itemsHtml.join('\n'), 2) + '\n' +
    '</tangy-form>\n'

  const formsJsonEntry = {
    id: formId,
    src: './' + formId + '/form.html',
    title,
    type: 'form',
    listed: true,
    archived: false
  }

  return { html, formsJsonEntry, report, locationLists }
}

module.exports = { languagesOf, aliasLang, unknownLanguage, elementFor, buildForm, markupFree }
