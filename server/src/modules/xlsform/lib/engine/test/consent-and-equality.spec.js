// Decisions taken 2026-09-10: accepting a consent suggestion rewrites the
// rules that depend on it, and a grid needs 20 choices to be suggested.
//
// Callers: none -- test file, run by `npm test` (node --test).
// Exercises src/expr/from-xpath.js and src/suggest.js.
const assert = require('node:assert/strict')
const { transpile, typeMapOf } = require('../expr/from-xpath.js')
const { suggestions, applyConsent } = require('../suggest.js')

const SURVEY = [
  { __row: 2, name: 'consent', type: 'select_one yesno' },
  { __row: 3, name: 'age', type: 'integer' },
  { __row: 4, name: 'weight', type: 'decimal' },
  { __row: 5, name: 'section2', type: 'begin_group', relevant: '${consent}=1' },
  { __row: 6, name: 'q1', type: 'text', relevant: '${consent}=1 and ${age}>6' },
  { __row: 7, name: 'q2', type: 'text', relevant: '${consent}!=0' },
  { __row: 8, name: 'q3', type: 'text', relevant: "${consent}='1'" }
]
const CHOICES = {
  yesno: [
    { name: '0', label: { en: 'No' } },
    { name: '1', label: { en: 'Yes' } }
  ]
}
const types = typeMapOf(SURVEY)
const js = (expr) => transpile(expr, { types }).js

// --- the equality bug ------------------------------------------------------
// getValue() returns a string. Comparing a select answer against the bare
// literal 1 is `'1' === 1`, which is false forever -- so every section gated
// on ${consent}=1 silently never appeared.

test('a choice code compared against a number literal is compared as a string', () => {
  assert.equal(js('${consent}=1'), "getValue('consent') === '1'")
  assert.equal(js('${consent}!=0'), "getValue('consent') !== '0'")
})

test('the emitted comparison actually admits the answer the tablet stores', () => {
  const run = (expr, value) =>
    new Function('getValue', 'return (' + js(expr) + ')')(() => value)
  assert.equal(run('${consent}=1', '1'), true, "getValue returns the string '1'")
  assert.equal(run('${consent}=1', '0'), false)
  assert.equal(run('${consent}!=0', '1'), true)
})

test('a numeric field still compares numerically, so 9 is not 09', () => {
  assert.equal(js('${age}=5'), "parseInt(getValue('age'), 10) === 5")
  assert.equal(js('${weight}=2.5'), "parseFloat(getValue('weight')) === 2.5")
})

test('a numeric field on either side of the comparison wins', () => {
  assert.equal(js('5=${age}'), "5 === parseInt(getValue('age'), 10)")
})

test('ordering and arithmetic are untouched -- those are numeric by definition', () => {
  assert.equal(js('${age}>6'), "parseInt(getValue('age'), 10) > 6")
  assert.equal(js('${age}+1'), "parseInt(getValue('age'), 10) + 1")
})

test('a quoted literal stays quoted exactly once', () => {
  assert.equal(js("${consent}='1'"), "getValue('consent') === '1'")
})

test('a parenthesised literal is still compared as a string', () => {
  assert.equal(js('${consent}=(1)'), "getValue('consent') === ('1')")
})

// --- accepting the consent suggestion --------------------------------------

test('accepting consent rewrites every rule that reads it', () => {
  const { survey, changes } = applyConsent(SURVEY, CHOICES, 'consent')
  assert.equal(survey.find((r) => r.name === 'section2').relevant, "${consent}='yes'")
  assert.equal(survey.find((r) => r.name === 'q1').relevant,
    "${consent}='yes' and ${age}>6")
  assert.equal(survey.find((r) => r.name === 'q2').relevant, "${consent}!='no'")
  assert.equal(survey.find((r) => r.name === 'q3').relevant, "${consent}='yes'")
  assert.equal(changes.length, 4)
  assert.equal(changes[0].row, 5)
  assert.match(changes[0].after, /'yes'/)
})

test('the rewrite leaves the rows it does not touch alone', () => {
  const { survey } = applyConsent(SURVEY, CHOICES, 'consent')
  assert.equal(survey.find((r) => r.name === 'age').relevant, undefined)
  assert.equal(survey.length, SURVEY.length)
  // The input rows must not be mutated -- the pane still shows the original.
  assert.equal(SURVEY.find((r) => r.name === 'section2').relevant, '${consent}=1')
})

test('the rewritten rule transpiles to a comparison against yes', () => {
  const { survey } = applyConsent(SURVEY, CHOICES, 'consent')
  const rule = survey.find((r) => r.name === 'section2').relevant
  const emitted = transpile(rule, { types }).js
  assert.equal(emitted, "getValue('consent') === 'yes'")
  assert.equal(new Function('getValue', 'return (' + emitted + ')')(() => 'yes'), true)
})

test('a choice list whose yes and no cannot be told apart is refused, not guessed', () => {
  const odd = {
    yesno: [
      { name: 'a', label: { en: 'Option A' } },
      { name: 'b', label: { en: 'Option B' } }
    ]
  }
  assert.throws(() => applyConsent(SURVEY, odd, 'consent'), /yes/i)
})

// --- the grid threshold ----------------------------------------------------

const wordList = (n) => ({
  words: Array.from({ length: n }, (_, i) => ({ name: 'w' + i, label: { en: 'word' } }))
})
const gridRow = [
  { __row: 9, name: 'reading', type: 'select_multiple words', appearance: 'literacy' }
]

test('19 choices is not enough to suggest a grid', () => {
  assert.equal(suggestions(gridRow, wordList(19)).length, 0)
})

test('20 choices suggests a grid', () => {
  const hint = suggestions(gridRow, wordList(20))[0]
  assert.ok(hint, 'no grid suggestion at 20 choices')
  assert.deepEqual(hint.options, ['tangy-timed', 'tangy-untimed-grid'])
})
