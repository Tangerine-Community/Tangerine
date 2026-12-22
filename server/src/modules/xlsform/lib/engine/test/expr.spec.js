const assert = require('node:assert/strict')
const { transpile } = require('../expr/from-xpath.js')

// Field types drive numeric coercion, so every case declares them.
const TYPES = {
  age: 'integer',
  score: 'decimal',
  qty: 'integer',
  name: 'text',
  consent: 'select_one',
  subjects: 'select_multiple',
  dob: 'date'
}
const t = (expr, opts = {}) => transpile(expr, { types: TYPES, ...opts })

test('a bare field reference reads through getValue', () => {
  assert.equal(t("${name} != ''").js, "getValue('name') !== ''")
})

test('integer references are wrapped in parseInt', () => {
  assert.equal(t('${age} > 18').js, "parseInt(getValue('age'), 10) > 18")
})

test('decimal references are wrapped in parseFloat, never parseInt', () => {
  const js = t('${score} >= 50.5').js
  assert.equal(js, "parseFloat(getValue('score')) >= 50.5")
  assert.ok(!js.includes('parseInt'), 'parseInt would truncate a decimal')
})

test('addition of two numerics coerces both, so it cannot concatenate strings', () => {
  assert.equal(t('${age} + ${qty}').js,
    "parseInt(getValue('age'), 10) + parseInt(getValue('qty'), 10)")
})

test('forward references resolve because types are collected before transpiling', () => {
  // `later` appears only in the type map, never earlier in the expression.
  assert.equal(transpile('${later} > 1', { types: { later: 'integer' } }).js,
    "parseInt(getValue('later'), 10) > 1")
})

test('an unknown field is left uncoerced rather than guessed', () => {
  assert.equal(t("${mystery} = 'x'").js, "getValue('mystery') === 'x'")
})

test('equality and inequality become strict JS operators', () => {
  assert.equal(t("${consent} = 'yes'").js, "getValue('consent') === 'yes'")
  assert.equal(t("${consent} != 'yes'").js, "getValue('consent') !== 'yes'")
})

test('and / or / not become JS logical operators', () => {
  assert.equal(t("${age} > 5 and ${consent} = 'yes'").js,
    "parseInt(getValue('age'), 10) > 5 && getValue('consent') === 'yes'")
  assert.equal(t("${age} > 5 or ${age} < 2").js,
    "parseInt(getValue('age'), 10) > 5 || parseInt(getValue('age'), 10) < 2")
  assert.equal(t("not(${consent} = 'yes')").js, "!(getValue('consent') === 'yes')")
})

test('selected() becomes an includes() check', () => {
  assert.equal(t("selected(${subjects}, 'math')").js,
    "getValue('subjects').includes('math')")
})

test('div and mod are XPath spellings, not JS ones', () => {
  assert.equal(t('${age} div 2').js, "parseInt(getValue('age'), 10) / 2")
  assert.equal(t('${age} mod 2').js, "parseInt(getValue('age'), 10) % 2")
})

test('dot means the field the expression is attached to', () => {
  assert.equal(t('. >= 4 and . <= 20', { self: 'age' }).js,
    "parseInt(getValue('age'), 10) >= 4 && parseInt(getValue('age'), 10) <= 20")
})

test('parentheses keep their grouping', () => {
  assert.equal(t("(${age} > 5 or ${age} < 2) and ${name} != ''").js,
    "(parseInt(getValue('age'), 10) > 5 || parseInt(getValue('age'), 10) < 2) && getValue('name') !== ''")
})

// Evaluating the emitted JavaScript is a stronger check than comparing its
// text: it proves the string actually behaves, escaping included.
function run (expr, values, opts = {}) {
  const { ok, js, reason } = t(expr, opts)
  assert.ok(ok, 'transpile failed: ' + reason)
  const getValue = (name) => values[name]
  return new Function('getValue', 'return (' + js + ')')(getValue)
}

const APOSTROPHE_EXPR = '${name} = "it' + "'" + 's"'

test('a quote inside a string literal is escaped, not left to break the JS', () => {
  assert.equal(run(APOSTROPHE_EXPR, { name: "it" + "'" + "s" }), true)
  assert.equal(run(APOSTROPHE_EXPR, { name: 'its' }), false)
})

test('the emitted JavaScript actually evaluates correctly', () => {
  // The string-comparison trap this whole numeric table exists for.
  assert.equal(run('${age} > 18', { age: '9' }), false)
  assert.equal(run('${age} > 18', { age: '19' }), true)
  // Without parseInt, '9' > '18' is true, because JS compares them as strings.
  assert.equal('9' > '18', true)

  assert.equal(run('${age} + ${qty}', { age: '2', qty: '3' }), 5)
  assert.equal(run('${score} >= 50.5', { score: '50.4' }), false)
  assert.equal(run("selected(${subjects}, 'math')", { subjects: ['math', 'read'] }), true)
  assert.equal(run("${age} > 5 and ${consent} = 'yes'", { age: '6', consent: 'yes' }), true)
  assert.equal(run('. >= 4 and . <= 20', { age: '4' }, { self: 'age' }), true)
})

test('an unanswered numeric field yields NaN, so every comparison is false', () => {
  assert.equal(run('${age} > 18', { age: '' }), false)
  assert.equal(run('${age} <= 18', { age: '' }), false)
})

test('an unsupported function is refused, not guessed at', () => {
  const r = t("pulldata('f', 'c', 'k', ${name})")
  assert.equal(r.ok, false)
  assert.match(r.reason, /pulldata/)
  assert.equal(r.js, null)
})

test('a malformed expression is refused rather than emitting broken JS', () => {
  const r = t('${age} > ')
  assert.equal(r.ok, false)
  assert.equal(r.js, null)
})

test('an empty expression is not an error, it is simply absent', () => {
  assert.equal(t('').ok, true)
  assert.equal(t('   ').js, null)
})
