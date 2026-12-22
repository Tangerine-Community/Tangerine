// Suggestions, not conversions.
//
// Some Tangerine elements have no XLSForm type at all: tangy-consent, and the
// two grids. A workbook can hint at them, but never state them, so this module
// only proposes -- the operator confirms in the review pane, and the converter
// keeps emitting the faithful element until they do. Guessing here would
// silently change what a form records.
//
// Callers: src/main.js (the report pane), and the review UI once it exists.
const { splitType } = require('./map.js')

// A choice list is binary when it offers exactly two answers, ignoring the
// refused/skipped codes every EGRA-derived instrument carries.
const NON_ANSWER = new Set(['999', '998', '99', '-99', '-999'])
const answerable = (rows) => rows.filter((c) => !NON_ANSWER.has(String(c.name).trim()))

const YES = /^(yes|y|1|true|ndiyo|oui|si|sí|نعم)$/i
const NO = /^(no|n|0|false|hapana|non|كلا)$/i

function labelValues (choice) {
  const label = choice.label
  if (label == null) return []
  if (typeof label === 'string') return [label]
  return Object.values(label)
}

// Yes/no in any of the form's languages -- the real file is Arabic first, and
// its yes/no list carries no English at all in some columns.
function isYesNoList (rows) {
  const answers = answerable(rows)
  if (answers.length !== 2) return false
  const texts = answers.flatMap((c) => [String(c.name), ...labelValues(c)])
  return texts.some((t) => YES.test(String(t).trim())) &&
    texts.some((t) => NO.test(String(t).trim()))
}

// A word-reading list: many short items, no sentence among them. This is what
// an EGRA grid looks like in a workbook that has no way to say "grid".
const GRID_MIN_CHOICES = 20
function looksLikeItemList (rows) {
  if (rows.length < GRID_MIN_CHOICES) return false
  return rows.every((c) =>
    labelValues(c).every((l) => String(l).trim().split(/\s+/).length <= 3))
}

const CONSENT_NAME = /(^|_)(consent|assent)(_|$)/i

// Which choice code means yes and which means no. Refusal codes are ignored,
// so a yes/no/refused list still resolves.
function yesNoCodes (rows) {
  const answers = answerable(rows)
  const find = (re) => answers.find((c) =>
    [String(c.name), ...labelValues(c)].some((t) => re.test(String(t).trim())))
  const yes = find(YES)
  const no = find(NO)
  if (!yes || !no || yes === no) {
    throw new Error('cannot tell which choice means yes and which means no; ' +
      'the rules that read this question must be rewritten by hand')
  }
  return { yes: String(yes.name), no: String(no.name) }
}

// Every place a rule can live. A rewrite that misses one leaves a rule
// comparing against a code the element no longer stores.
const RULE_COLUMNS = ['relevant', 'constraint', 'calculation', 'choice_filter', 'required']

/**
 * Accepting a tangy-consent suggestion. The element stores 'yes' or 'no'
 * (tangy-consent.js:221-232), not the choice code, so every rule that reads the
 * question has to be rewritten or it stops matching -- silently, because a
 * comparison that is never true just hides a section.
 *
 * Rewrites the XLSForm expression rather than the emitted JavaScript, so the
 * report and the preview show the rule that is actually in force.
 *
 * @returns {{survey: Array, changes: Array}} a NEW row array; the input is not
 *   mutated, so the pane can still show the original alongside the rewrite.
 */
function applyConsent (survey = [], choices = {}, name) {
  const question = survey.find((r) => r.name === name)
  const { list } = splitType(question ? question.type : '')
  const codes = yesNoCodes(list ? (choices[list] || []) : [])
  const changes = []

  // ${name} followed by = or != and a code, quoted or not. The code is matched
  // exactly so that =1 does not also rewrite =10.
  const pattern = new RegExp(
    '(\\$\\{' + name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&') + '\\}\\s*(!?=)\\s*)' +
    "'?([A-Za-z0-9_.-]+)'?", 'g')

  const rewritten = survey.map((row) => {
    let changed = null
    const next = { ...row }

    for (const column of RULE_COLUMNS) {
      if (typeof row[column] !== 'string' || !row[column].includes('${' + name + '}')) continue
      const after = row[column].replace(pattern, (match, head, op, code) => {
        if (code === codes.yes) return head + "'yes'"
        if (code === codes.no) return head + "'no'"
        return match
      })
      if (after !== row[column]) {
        next[column] = after
        changed = changed || { row: row.__row, name: row.name, column, before: row[column], after }
      }
    }

    if (changed) changes.push(changed)
    return next
  })

  return { survey: rewritten, changes }
}

/**
 * @param {Array} survey rows from xlsform/read.js
 * @param {object} choices list name -> choice rows
 * @returns {Array} [{ row, name, current, suggest?, options?, reason, warning? }]
 */
function suggestions (survey = [], choices = {}) {
  const out = []

  for (const row of survey) {
    const { base, list } = splitType(row.type)
    const rows = list ? (choices[list] || []) : []
    const appearance = String(row.appearance || '').toLowerCase()

    if (base === 'select_one' && CONSENT_NAME.test(String(row.name || '')) &&
        isYesNoList(rows)) {
      out.push({
        row: row.__row,
        name: row.name,
        current: 'tangy-radio-buttons',
        suggest: 'tangy-consent',
        reason: 'named "' + row.name + '" over a yes/no choice list',
        // tangy-consent.js:221-232 -- the buttons assign the strings 'yes' and
        // 'no', not the XLSForm choice value. Any rule written against the
        // choice codes stops matching the moment this is switched over.
        warning: "tangy-consent stores 'yes' or 'no', not the choice value, so " +
          'any rule reading ${' + row.name + '} must be rewritten to compare ' +
          'against those.'
      })
      continue
    }

    // A grid takes <option> children, each one binary pressed/not-pressed. A
    // select_multiple over a long list of short items is the shape of one; a
    // select_one is not, because its answers are not per-item.
    if (base === 'select_multiple' && looksLikeItemList(rows)) {
      const marked = /\b(literacy|numeracy|egra|emga|grid)\b/.test(appearance)
      out.push({
        row: row.__row,
        name: row.name,
        current: 'tangy-checkboxes',
        options: ['tangy-timed', 'tangy-untimed-grid'],
        reason: rows.length + ' short choices' +
          (marked ? ', appearance "' + appearance + '"' : '') +
          ' -- the shape of an item grid, but the workbook cannot say which kind',
        // Neither of these exists anywhere in XLSForm, so they are always the
        // operator's to set.
        warning: 'A timed grid needs a duration, and auto-stop (how many ' +
          'consecutive wrong answers end the task) has no XLSForm column at all ' +
          '-- both must be set by hand.'
      })
    }
  }

  return out
}

module.exports = { applyConsent, suggestions }
