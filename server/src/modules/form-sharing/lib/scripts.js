/**
 * Every place a form runs JavaScript, and whether a reviewer must read it.
 *
 * "simple" = nothing but tangy-form's own helper calls (exactly what `exposeHelperFunctions` hands a
 * hook: getValue, inputEnable, itemDisable, skip, ...) and value reads (`input.value`,
 * `inputs.q1.value`, each optionally `.length`) joined by literals, comparisons, logic, `if` and the
 * ternary. Anything else -- any other name, other member access, assignment, an inline function,
 * a template literal, a comment -- is "review" and shown raw. A token allow-list rather than a
 * deny-list, so an unforeseen construct lands in review instead of passing.
 */
const HELPERS = new Set([
  'getValue', 'getValueAsMoment', 'inputHide', 'inputShow', 'skip', 'unskip', 'inputDisable', 'inputEnable',
  'itemHide', 'itemShow', 'itemDisable', 'itemEnable', 'isChecked', 'notChecked', 'itemsPerMinute',
  'numberOfItemsAttempted', 'numberOfCorrectItems', 'numberOfIncorrectItems', 'gridAutoStopped',
  'hideInputsUponThreshhold', 'goTo', 'goToEnd'
])
const KEYWORDS = new Set(['if', 'else', 'true', 'false', 'null'])
// The whole read must end at a non-name character, so `input.valueOf` is not a read of `input.value`.
const VALUE_READ = /^(?:input|inputs\.[A-Za-z_$][A-Za-z0-9_$]*)\.value(?:\.length)?(?![A-Za-z0-9_$])/
// Longest first, so `===` is not read as `==` then `=`.
const OPERATORS = ['===', '!==', '==', '!=', '<=', '>=', '&&', '||', '<', '>', '!', '+', '-', '*', '(', ')', '{', '}', ';', ',', '?', ':']
// Attributes tangy-form evaluates, besides every `on-*` hook.
const JS_ATTRS = new Set(['valid-if', 'show-if', 'skip-if', 'dont-skip-if', 'disable-if', 'tangy-if', 'warn-if', 'discrepancy-if', 'custom-scoring-logic'])

function classifyScript (code) {
  const reasons = new Set()
  const tokens = []
  let i = 0
  while (i < code.length) {
    const c = code[i]
    if (/\s/.test(c)) { i++; continue }
    if (code.startsWith('//', i) || code.startsWith('/*', i)) { reasons.add('contains a comment'); break }
    if (c === '`') { reasons.add('uses a template literal'); break }
    if (c === "'" || c === '"') {
      let j = i + 1
      while (j < code.length && code[j] !== c && code[j] !== '\n') j += code[j] === '\\' ? 2 : 1
      if (code[j] !== c) { reasons.add('has an unterminated string'); break }
      tokens.push({ v: 'string' })
      i = j + 1
      continue
    }
    const number = /^\d+(\.\d+)?/.exec(code.slice(i))
    if (number) { tokens.push({ v: 'number' }); i += number[0].length; continue }
    const read = VALUE_READ.exec(code.slice(i))
    if (read) { tokens.push({ v: read[0], read: true }); i += read[0].length; continue }
    const name = /^[A-Za-z_$][A-Za-z0-9_$]*/.exec(code.slice(i))
    if (name) {
      const id = name[0]
      if (HELPERS.has(id)) tokens.push({ v: id, helper: true })
      else if (KEYWORDS.has(id)) tokens.push({ v: id })
      else reasons.add(`uses \`${id}\``)
      i += id.length
      continue
    }
    if (code.startsWith('=>', i)) { reasons.add('uses an arrow function `=>`'); i += 2; continue }
    const op = OPERATORS.find(o => code.startsWith(o, i))
    if (op) { tokens.push({ v: op }); i += op.length; continue }
    reasons.add(`uses \`${c}\``)
    i++
  }
  tokens.forEach((t, k) => {
    const next = (tokens[k + 1] || {}).v
    if (t.helper && next !== '(') reasons.add(`${t.v} used without a call`)
    if (t.read && next === '(') reasons.add(`${t.v} used as a call`)
  })
  return { level: reasons.size ? 'review' : 'simple', reasons: [...reasons] }
}

/** @param $ cheerio fragment of form.html */
const decodeMarkup = (html) => String(html || '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, '&')

function collectScripts ($) {
  const scripts = []
  $('*').each((_, el) => {
    const id = el.attribs.id || el.attribs.name || null
    for (const [attribute, code] of Object.entries(el.attribs)) {
      if (attribute.startsWith('on-') || JS_ATTRS.has(attribute)) scripts.push({ element: el.name, id, attribute, code, ...classifyScript(code) })
    }
    // Both evaluate their content as a JavaScript template literal. Show the whole markup, attributes
    // included (decoded as the element sees it), not only the text: `${...}` in a child attribute runs too.
    if (el.name === 'tangy-template') {
      scripts.push({ element: el.name, id: el.attribs.id || null, attribute: '(content)', code: decodeMarkup($(el).html()), level: 'review', reasons: ['tangy-template content is evaluated as a JavaScript template'] })
    }
    if (el.name === 'tangy-location' && $(el).html().trim()) {
      scripts.push({ element: el.name, id, attribute: '(content)', code: decodeMarkup($(el).html()), level: 'review', reasons: ['tangy-location content is evaluated as a JavaScript template'] })
    }
  })
  return scripts
}

module.exports = { classifyScript, collectScripts }
