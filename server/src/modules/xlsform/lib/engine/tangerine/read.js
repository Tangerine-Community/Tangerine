// Turns a Tangerine form.html back into XLSForm rows. The inverse of
// tangerine/write.js, and the first half of the export direction.
//
// The governing rule is the one that governs the import direction, in mirror
// image: nothing is guessed at. Only the canonical markup and the canonical
// JavaScript this tool emits are recognised. A hand-written on-change block,
// or an element outside the table, is reported by name and left out -- never
// approximated into something that would look right in a spreadsheet and
// behave wrongly on a tablet.
//
// Callers: src/xlsform/write.js (via the page), test/export.test.js.
const { parse } = require('node-html-parser')
const { reverseLookup, XLS_NAME } = require('../map.js')
const { untranspile } = require('../expr/to-xpath.js')

// A label attribute holds either plain text or the t-lang elements Tangerine
// translates against. Both come back as the { lang: text } shape the XLSForm
// writer expects, with '' meaning "the form's one unlabelled language".
const T_LANG = /<t-lang\s+([^>\s]+)\s*>([\s\S]*?)<\/t-lang>/g

function parseLabel (value) {
  const raw = String(value == null ? '' : value)
  if (raw.trim() === '') return null
  const out = {}
  let found = false
  for (const [, lang, text] of raw.matchAll(T_LANG)) {
    out[lang] = toMarkdownText(text)
    found = true
  }
  // langMode 'all' writes the languages joined by <br> with no code attached,
  // so there is nothing to key them by; that line stays as one default label.
  return found ? out : { '': toMarkdownText(raw) }
}

// Turns a label's HTML into the Markdown XLSForm tools render. Paragraphs and
// <br> become lines, bold and italic become ** and *, entities decode, and
// every other tag keeps only its text.
const BLOCK = new Set(['p', 'div', 'tr', 'li', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'table', 'figure', 'ul', 'ol', 'blockquote'])
const MARK = { strong: '**', b: '**', i: '*', em: '*' }
function toMarkdownText (html) {
  const walk = (node) => {
    if (node.nodeType === 3) return node.text
    const tag = tagOf(node)
    if (tag === 'style' || tag === 'script') return ''
    if (tag === 'br') return '\n'
    const inner = (node.childNodes || []).map(walk).join('')
    // <strong>&nbsp;</strong> is spacing, not emphasis: no empty ** **.
    if (MARK[tag]) return /^[\s\u00a0]*$/.test(inner) ? inner : MARK[tag] + inner.trim() + MARK[tag]
    if (tag === 'td' || tag === 'th') return inner + ' '
    return BLOCK.has(tag) ? '\n' + inner + '\n' : inner
  }
  return walk(parse(String(html)))
    .split('\n')
    .map((line) => line.replace(/[ \u00a0]+/g, ' ').trim())
    .filter(Boolean)
    .join('\n')
}

// Section gates live in the FORM's on-change, one if/else per screen, because
// tangy-form-item has no item-level show-if. Read back, each gate becomes the
// `relevant` on that screen's begin_group row.
//
// Authored forms write the same gate with or without braces and semicolons,
// and as often disable-first as enable-first (EGMA's "skip the second page if
// nothing was correct"). Disable-first becomes not(...).
//
// The condition cannot contain { } or ; -- no gate condition does. Without
// that, the lazy match started at a hand-written `if (...) { ... }` earlier in
// the handler and ran on to the next gate's paren, swallowing both.
const GATE = /if\s*\(([^{};]*?)\)\s*\{?\s*section(Enable|Disable)\(\s*'([^']*)'\s*\)\s*;?\s*\}?\s*else\s*\{?\s*section(Enable|Disable)\(\s*'([^']*)'\s*\)\s*;?\s*\}?/

// A calculation is the one rule with no attribute equivalent, so it stays a
// statement in the item's on-change handler. A name that is not a JavaScript
// identifier (XLSForm allows - and .) is written inputs['a-b'], not inputs.a-b.
const CALCULATION = /if\s*\(inputs(\.[A-Za-z0-9_$]+|\['[^']+'\])\)\s*inputs\1\.value\s*=\s*([^\n]+)/
const accessorName = (accessor) => accessor[0] === '.' ? accessor.slice(1) : accessor.slice(2, -2)

const globally = (re) => new RegExp(re.source, 'g')

// The one path every rule takes: translated, or named in the report as the
// kind of rule it was. A rule that is blank once trimmed is neither.
function translate (js, opts, report, name, what) {
  const result = untranspile(js, opts)
  if (result.ok) return result.expr
  report.push({
    name,
    status: 'logic-dropped',
    reason: what + ' not translated (' + result.reason + '): ' + String(js).trim()
  })
  return null
}

function readGates (onChange, report, opts) {
  const gates = {}
  const source = String(onChange || '')
  for (const match of source.matchAll(globally(GATE))) {
    const [whole, js, firstVerb, firstId, secondVerb, secondId] = match
    // One screen turned on and a different one turned off, or the same verb
    // twice, is not a gate. It is still logic the form had, so it is named.
    if (firstId !== secondId || firstVerb === secondVerb) {
      report.push({
        name: firstId,
        status: 'logic-dropped',
        reason: 'not a section gate (each branch must turn the same screen the opposite way), so it was left out: ' +
          whole.replace(/\s+/g, ' ').trim()
      })
      continue
    }
    const expr = translate(js, opts, report, firstId, 'section gate')
    if (expr) gates[firstId] = firstVerb === 'Enable' ? expr : 'not(' + expr + ')'
  }
  reportLeftover(source, report, 'the form')
  return gates
}

function readCalculations (onChange, report, itemId, opts) {
  const calculations = {}
  const source = String(onChange || '')
  for (const [, accessor, js] of source.matchAll(globally(CALCULATION))) {
    const name = accessorName(accessor)
    const expr = translate(js, opts, report, name, 'calculation')
    if (expr) calculations[name] = expr
  }
  reportLeftover(source, report, itemId)
  return calculations
}

// Whatever is left once every canonical statement is struck out was written by
// a human. It is named and left alone -- translating it would be guessing.
function reportLeftover (source, report, where) {
  let remaining = source
  for (const re of [GATE, CALCULATION]) remaining = remaining.replace(globally(re), '')
  if (remaining.trim() === '') return
  report.push({
    name: where,
    status: 'unconvertible',
    reason: 'hand-written on-change code has no XLSForm equivalent and was left out: ' +
      remaining.trim().replace(/\s+/g, ' ').slice(0, 120)
  })
}

const tagOf = (node) => String(node.rawTagName || node.tagName || '').toLowerCase()

// Every authored Tangerine form wraps its inputs in a <template> inside the
// tangy-form-item, and inside that they nest freely in divs and headings --
// see content-sets/Teach PCE/client/about/form.html. Walking only the item's
// direct children found the <template> and nothing else, so a real exported
// form read as zero questions.
//
// Descend through anything that is not a tangy element; stop AT one, because a
// grid's <option> children and a widget's inner markup belong to that element,
// not to the screen.
function tangyElementsIn (root) {
  const found = []
  const visit = (node) => {
    for (const child of node.childNodes || []) {
      if (tagOf(child).startsWith('tangy-')) { found.push(child); continue }
      visit(child)
    }
  }
  visit(root)
  return found
}

/**
 * A screen's tangy elements in order, each tangy-input-groups replaced by a
 * begin marker, its own elements, and an end marker.
 * @param {object} root a parsed node
 * @returns {Array<object>} elements and { repeat, end } markers
 */
function elementsWithRepeats (root) {
  return tangyElementsIn(root).flatMap((node) => tagOf(node) === 'tangy-input-groups'
    ? [{ repeat: node }, ...elementsWithRepeats(node), { repeat: node, end: true }]
    : [node])
}

// The XLSForm columns that hold an expression, and a ${name} inside one.
const RULE_COLUMNS = ['relevant', 'constraint', 'calculation']
const REFERENCE = /\$\{([^}]+)\}/g
const xlsName = (name) => XLS_NAME.test(name)
  ? name
  : name.replace(/[^A-Za-z0-9_.-]/g, '_').replace(/^(?=[^A-Za-z_])/, '_')

/**
 * @param {string} html a Tangerine form.html
 * @param {object} opts { gridAttempted: true } adds a "last item reached"
 *   integer after each timed grid, so rules counting how far the student got
 *   (numberOfItemsAttempted / numberOfCorrectItems) can carry over. The
 *   person exporting chooses this; it is never assumed.
 * @returns {{survey: Array, choices: object, settings: object, report: Array}}
 */
function readForm (html, opts = {}) {
  // A rule counting how far the student got in a grid needs a "last item
  // reached" question. It is added for every grid, and below dropped again
  // from grids no rule reads -- unless the caller asked to keep them all.
  const keepAllAttempted = Boolean(opts.gridAttempted)
  const ruleOpts = { gridAttempted: true }
  // name -> the row and report entry added for it, removed by identity, never by name.
  const addedAttempted = new Map()
  const report = []
  const root = parse(String(html == null ? '' : html))
  const form = root.querySelector('tangy-form')
  if (!form) throw new Error('Not a Tangerine form: no <tangy-form> element found.')

  const settings = {
    form_id: form.getAttribute('id') || 'exported_form',
    form_title: form.getAttribute('title') || form.getAttribute('id') || 'Exported form'
  }

  const gates = readGates(form.getAttribute('on-change'), report, ruleOpts)

  const survey = []
  const choices = {}
  // __row is the row this will occupy in the written spreadsheet, so a report
  // entry can point a human at a line. Row 1 is the header.
  let rowNumber = 1
  const push = (row) => survey.push({ __row: ++rowNumber, ...row })
  // Every element's XLSForm name, decided in one place. XLSForm names hold no
  // spaces and start with a letter (xlsName), and pyxform refuses two
  // questions with one name, so a later one gets _2 (screens are not counted).
  //
  // A rule reading an original name reads the FIRST element that had it, as
  // it did in Tangerine, so only that first one goes into `renames`. The final
  // name -- after both steps -- is what is recorded; recording the safe name
  // before the _2 bump sent rules to the wrong question.
  // ponytail: a real question named <grid>_attempted collides with the added
  // last-item question; whichever comes first keeps the name.
  const renames = {}
  const seen = new Set()
  const used = new Set()
  const nameFor = (original, isQuestion) => {
    const safe = xlsName(original)
    let final = safe
    if (isQuestion) {
      for (let n = 2; used.has(final); n++) final = safe + '_' + n
      used.add(final)
    }
    const first = !seen.has(original)
    seen.add(original)
    if (first && final !== original) renames[original] = final
    // A screen is named twice (begin and end); it is reported once.
    if (!first && !isQuestion) return final
    if (safe !== original) {
      report.push({
        name: original,
        status: 'approximated',
        reason: 'renamed to ' + final + ', because XLSForm names cannot contain spaces or start with a digit' +
          (final !== safe ? ', and ' + safe + ' was already taken' : '')
      })
    } else if (final !== safe) {
      report.push({ name: original, status: 'approximated', reason: 'renamed to ' + final + ', because another element in the form already has that name' })
    }
    return final
  }

  for (const item of form.querySelectorAll('tangy-form-item')) {
    const id = item.getAttribute('id') || 'item' + (survey.length + 1)
    const calculations = readCalculations(item.getAttribute('on-change'), report, id, ruleOpts)

    const group = { type: 'begin_group', name: nameFor(id, false) }
    const title = parseLabel(item.getAttribute('title'))
    if (title) group.label = title
    if (gates[id]) group.relevant = gates[id]
    push(group)

    const thresholds = thresholdRules(item, report)

    const repeatNames = new Map()
    for (const node of elementsWithRepeats(item)) {
      if (node.repeat) {
        const groups = node.repeat
        if (node.end) {
          push({ type: 'end_repeat', name: repeatNames.get(groups) })
          continue
        }
        const original = groups.getAttribute('name') || 'repeat'
        const row = { type: 'begin_repeat', name: nameFor(original, true) }
        repeatNames.set(groups, row.name)
        const label = parseLabel(groups.getAttribute('label'))
        if (label) row.label = label
        const counts = ['initial-count', 'max-count'].filter((a) => groups.getAttribute(a))
        const initial = groups.getAttribute('initial-count')
        if (/^\d+$/.test(initial || '') && initial === groups.getAttribute('max-count')) {
          row.repeat_count = initial
        } else if (counts.length) {
          report.push({
            name: original,
            status: 'approximated',
            reason: counts.map((a) => a + '="' + groups.getAttribute(a) + '"').join(' ') +
              ' not carried over: an XLSForm repeat_count is one fixed number of copies'
          })
        }
        push(row)
        continue
      }
      const tag = tagOf(node)
      const name = node.getAttribute('name')
      if (!name) continue

      const entry = reverseLookup(tag, node.attributes || {})
      if (entry.status === 'unconvertible') {
        report.push({ name, status: 'unconvertible', reason: entry.note })
        continue
      }

      // A select filled in at run time (from a location list, a roster...)
      // has no <option> children, and an empty choice list is not XLSForm.
      if (entry.needsList && !entry.synthesisedList && node.querySelectorAll('option').length === 0) {
        report.push({ name, status: 'unconvertible', reason: 'has no options in the form (they are filled in at run time), so there is nothing to list' })
        continue
      }

      const row = { type: entry.type, name: nameFor(name, true) }

      // A hidden tangy-input is a calculate when it carries a calculation and
      // a plain hidden field when it does not.
      if (entry.hidden) row.type = calculations[name] ? 'calculate' : 'hidden'
      if (entry.needsList) row.type = entry.type + ' ' + listFor(row.name, node, entry, choices)

      const label = entry.labelFromContent
        ? parseLabel(node.innerHTML)
        : parseLabel(node.getAttribute('label') || node.getAttribute('prompt'))
      if (label) row.label = label

      const hint = parseLabel(node.getAttribute('hint-text'))
      if (hint) row.hint = hint

      // pyxform refuses a visible question with neither label nor hint.
      // Authored timed grids often have none; the instruction sits in a box
      // above them.
      if (!label && !hint && !entry.hidden) {
        row.label = { '': name }
        report.push({ name, status: 'approximated', reason: 'had no label, so its name is used as the label' })
      }

      // XLSForm has no min/max column; say so rather than drop them quietly.
      const limits = ['at-least', 'at-most'].filter((a) => tag === 'tangy-rank' && node.getAttribute(a))
      if (limits.length) {
        report.push({
          name,
          status: 'approximated',
          reason: limits.map((a) => a + '="' + node.getAttribute(a) + '"').join(' ') +
            ' not carried over: an XLSForm rank has no limit on how many are ranked'
        })
      }
      const bounds = ['min', 'max'].filter((a) => node.getAttribute(a))
      if (bounds.length) {
        report.push({
          name,
          status: 'approximated',
          reason: bounds.map((a) => a + '="' + node.getAttribute(a) + '"').join(' ') +
            ' not carried over: XLSForm has no min/max, so add a constraint by hand'
        })
      }

      if (node.hasAttribute('required')) row.required = 'yes'
      if (node.hasAttribute('disabled')) row.readonly = 'yes'

      const appearance = []
      if (entry.appearance) appearance.push(entry.appearance)
      // columns on a select is what `horizontal` became on the way in.
      if (node.getAttribute('columns') &&
          (tag === 'tangy-radio-buttons' || tag === 'tangy-checkboxes')) {
        appearance.push('horizontal')
      }
      if (appearance.length) row.appearance = appearance.join(' ')

      const rule = (attribute, what, opts = ruleOpts) => {
        const js = node.getAttribute(attribute)
        return js ? translate(js, opts, report, name, what) : null
      }
      const show = rule('show-if', 'relevant')
      // skip-if is show-if inverted; when a question has both, it shows only
      // while the first holds and the second does not.
      const skip = rule('skip-if', 'skip-if')
      if (skip) row.relevant = (show ? '(' + show + ') and ' : '') + 'not(' + skip + ')'
      else if (show) row.relevant = show
      if (thresholds.has(node)) {
        row.relevant = (row.relevant ? '(' + row.relevant + ') and ' : '') + thresholds.get(node)
      }
      // XLSForm's read_only is a yes/no, not a condition.
      const disableIf = node.getAttribute('disable-if')
      if (disableIf && disableIf.trim()) {
        report.push({
          name,
          status: 'logic-dropped',
          reason: 'disable-if has no XLSForm equivalent and was left out: ' + disableIf.trim()
        })
      }
      const constraint = rule('valid-if', 'constraint', { ...ruleOpts, stripBlankGuard: name })
      if (constraint) {
        row.constraint = constraint
        const message = parseLabel(node.getAttribute('error-text'))
        if (message) row.constraint_message = message
      }

      if (calculations[name]) row.calculation = calculations[name]
      if (entry.status === 'approximated') {
        report.push({ name, status: 'approximated', reason: entry.note })
      }

      push(row)

      if (ruleOpts.gridAttempted && tag === 'tangy-timed') {
        const text = 'Last item the student reached (number)'
        const attempted = nameFor(name + '_attempted', true)
        push({
          type: 'integer',
          name: attempted,
          label: Object.fromEntries(Object.keys(row.label || { '': '' }).map((lang) => [lang, text]))
        })
        const note = {
          name: attempted,
          status: 'approximated',
          reason: 'added so skips on how far the student got carry over; the assessor types it, where Tangerine counted it from the grid'
        }
        report.push(note)
        addedAttempted.set(attempted, [survey[survey.length - 1], note])
      }
    }

    push({ type: 'end_group', name: nameFor(id, false) })
  }

  // A rename has to reach every expression that reads the old name. One pass
  // per expression, so a -> b and b -> b_2 cannot chain a into b_2.
  for (const row of survey) {
    for (const column of RULE_COLUMNS) {
      if (!row[column]) continue
      row[column] = row[column].replace(REFERENCE, (ref, n) =>
        Object.hasOwn(renames, n) ? '${' + renames[n] + '}' : ref)
    }
  }

  // Drop the added last-item questions no rule reads.
  if (!keepAllAttempted && addedAttempted.size) {
    const read = new Set(survey.flatMap((row) => RULE_COLUMNS.flatMap((c) =>
      [...String(row[c] || '').matchAll(REFERENCE)].map((m) => m[1]))))
    const unused = new Set([...addedAttempted].filter(([n]) => !read.has(n)).flatMap(([, objects]) => objects))
    for (let i = survey.length - 1; i >= 0; i--) if (unused.has(survey[i])) survey.splice(i, 1)
    for (let i = report.length - 1; i >= 0; i--) if (unused.has(report[i])) report.splice(i, 1)
    survey.forEach((row, i) => { row.__row = i + 2 })
  }

  // A rule naming something that is not a question here -- a field from
  // another form, one set only by on-change code, or one reported above as
  // unconvertible -- would be refused by pyxform, and is meaningless anyway.
  const questions = new Set(survey.filter((r) => !/_(group|repeat)$/.test(r.type)).map((r) => r.name))
  for (const row of survey) {
    for (const column of RULE_COLUMNS) {
      if (!row[column]) continue
      const missing = [...row[column].matchAll(REFERENCE)].map((m) => m[1]).find((n) => !questions.has(n))
      if (!missing) continue
      report.push({
        name: row.name,
        status: 'logic-dropped',
        reason: column + ' refers to ' + missing + ', which is not a question in this form, so it was left out: ' + row[column]
      })
      delete row[column]
      if (column === 'constraint') delete row.constraint_message
    }
  }

  return { survey, choices, settings, report }
}

// incorrect-threshold="N" on a screen hides its remaining radio questions once
// N in a row were answered wrong (tangy-form-item-callback-helpers.js
// hideInputsUponThreshhold). It applies only on a screen where some answer is
// marked correct, and there a question with no correct answer counts any
// answer as wrong. In XLSForm: question k shows unless some N consecutive
// questions before it were all answered wrong.
function thresholdRules (item, report) {
  const rules = new Map()
  const n = parseInt(item.getAttribute('incorrect-threshold'), 10)
  if (!(n > 0) || !item.querySelector('option[correct]')) return rules
  const radios = tangyElementsIn(item).filter((el) => tagOf(el) === 'tangy-radio-buttons' && el.getAttribute('name'))
  // A } ends a ${...} reference early. Leaving just that question out would make
  // its neighbours count as "in a row", so the whole screen's rule is dropped.
  const broken = radios.find((el) => el.getAttribute('name').includes('}'))
  if (broken) {
    report.push({
      name: item.getAttribute('id') || '',
      status: 'logic-dropped',
      reason: 'incorrect-threshold not carried over: the question name ' + broken.getAttribute('name') + ' cannot be written into an XLSForm rule'
    })
    return rules
  }
  // Quoted as the expression emitter quotes literals (to-xpath.js).
  const literal = (v) => "'" + String(v).replace(/'/g, "''") + "'"
  const wrong = radios.map((el) => {
    const ref = '${' + el.getAttribute('name') + '}'
    const correct = el.querySelectorAll('option[correct]').map((o) => ref + ' != ' + literal(o.getAttribute('value') || ''))
    return '(' + [ref + " != ''", ...correct].join(' and ') + ')'
  })
  radios.forEach((el, k) => {
    const runs = []
    for (let start = 0; start + n <= k; start++) runs.push('(' + wrong.slice(start, start + n).join(' and ') + ')')
    if (runs.length) rules.set(el, 'not(' + runs.join(' or ') + ')')
  })
  return rules
}

// The choice list a select's <option> children belong to. XLSForm keeps
// choices in their own sheet keyed by a list name; the form carries no such
// name, so the question's own name is used. Two questions sharing an identical
// list are written as two lists -- harmless, and clearer than inventing a
// shared name that was never in the form.
function listFor (name, node, entry, choices) {
  if (entry.synthesisedList) {
    choices[name] = entry.synthesisedList.map((c) => ({ name: c.name, label: { '': c.label } }))
    return name
  }
  choices[name] = node.querySelectorAll('option').map((option) => ({
    name: option.getAttribute('value') || '',
    label: parseLabel(option.innerHTML) || { '': '' }
  }))
  return name
}

module.exports = { parseLabel, readForm }
