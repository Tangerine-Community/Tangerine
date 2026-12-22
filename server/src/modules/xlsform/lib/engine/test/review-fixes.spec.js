// Regression tests for the 2026-11-02 code review of the converter. Each test
// names the finding it covers. The forms here are invented for the purpose;
// none is copied from a content set or a rig group.
//
// Callers: none -- test file, run by `npm test` (node --test).
const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const nodePath = require('node:path')
const { readForm } = require('../tangerine/read.js')
const { buildForm } = require('../tangerine/write.js')
const { buildWorkbook } = require('../xlsform/write.js')
const { readWorkbook } = require('../xlsform/read.js')

const source = (path) => readFileSync(nodePath.join(__dirname, '..', path), 'utf8')
const page = (id, inner) =>
  '<tangy-form-item id="' + id + '"><template>' + inner + '</template></tangy-form-item>'
const input = (name, extra = '') =>
  '<tangy-input name="' + name + '" label="' + name + '"' + extra + '></tangy-input>'
const form = (onChange, ...pages) =>
  '<tangy-form id="probe"' + (onChange ? ' on-change="' + onChange + '"' : '') + '>' +
  pages.join('') + '</tangy-form>'
const row = (result, name) => result.survey.find((r) => r.name === name)

// --- 1. a hand-written if before a gate must not swallow the gate ----------

test('finding 1: a gate after a hand-written if still translates', () => {
  const result = readForm(form(
    "if (getValue('fruit') === '1') { inputs.note.value = 2 }\n" +
    "if (getValue('fruit') === '2') { sectionEnable('p2') } else { sectionDisable('p2') }",
    page('p1', input('fruit') + input('note')),
    page('p2', input('colour'))))
  assert.equal(row(result, 'p2').relevant, "${fruit} = '2'")
  // The hand-written statement is still named, as hand-written code.
  assert.ok(result.report.some((r) => r.name === 'the form' && r.status === 'unconvertible' &&
    /inputs\.note\.value = 2/.test(r.reason)))
})

// --- 2. a gate-shaped if/else that is not a gate is reported ---------------

test('finding 2: an if/else naming two different screens is reported, not dropped', () => {
  const result = readForm(form(
    "if (getValue('fruit') === '1') { sectionEnable('p2') } else { sectionDisable('p1') }",
    page('p1', input('fruit')), page('p2', input('colour'))))
  assert.equal(row(result, 'p1').relevant, undefined)
  assert.equal(row(result, 'p2').relevant, undefined)
  assert.ok(result.report.some((r) => r.status === 'logic-dropped' &&
    /sectionEnable\('p2'\)/.test(r.reason)), JSON.stringify(result.report))
})

test('finding 2: the same verb on both branches is reported, not dropped', () => {
  const result = readForm(form(
    "if (getValue('fruit') === '1') { sectionEnable('p2') } else { sectionEnable('p2') }",
    page('p1', input('fruit')), page('p2', input('colour'))))
  assert.ok(result.report.some((r) => r.status === 'logic-dropped'), JSON.stringify(result.report))
})

// --- 3. renames and duplicates must not redirect a rule --------------------

test('finding 3: a renamed name that collides keeps its rules on itself', () => {
  const result = readForm(form('',
    page('p1', input('pet_name')),
    page('p2', input('pet name') +
      input('owner', " show-if=\"getValue('pet name') === 'rex'\""))))
  assert.deepEqual(result.survey.filter((r) => !/group/.test(r.type)).map((r) => r.name),
    ['pet_name', 'pet_name_2', 'owner'])
  assert.equal(row(result, 'owner').relevant, "${pet_name_2} = 'rex'")
})

test('finding 3: a rule reading the original name is not chained through a later rename', () => {
  // "pet name" becomes pet_name first; the real pet_name then becomes
  // pet_name_2. A rule on the real pet_name must reach pet_name_2, and a rule
  // on "pet name" must stay on pet_name -- not both land on one.
  const result = readForm(form('',
    page('p1', input('pet name') + input('pet_name') +
      input('a', " show-if=\"getValue('pet name') === '1'\"") +
      input('b', " show-if=\"getValue('pet_name') === '1'\""))))
  assert.equal(row(result, 'a').relevant, "${pet_name} = '1'")
  assert.equal(row(result, 'b').relevant, "${pet_name_2} = '1'")
})

test('finding 3: the added last-item question cannot duplicate an existing name', () => {
  const grid = '<tangy-timed name="sounds" label="Sounds"><option value="1">a</option></tangy-timed>'
  const result = readForm(form('', page('p1', grid + input('sounds_attempted'))),
    { gridAttempted: true })
  const names = result.survey.filter((r) => !/group/.test(r.type)).map((r) => r.name)
  assert.equal(new Set(names).size, names.length, names.join(','))
})

// --- 4. a calculate whose name is not a JS identifier ----------------------

test('finding 4: a calculate named with a dash emits working JavaScript', () => {
  const { html } = buildForm({ survey: [
    { type: 'integer', name: 'score', label: 'Score' },
    { type: 'calculate', name: 'total-score', calculation: '${score} + 1' }
  ] })
  assert.match(html, /inputs\['total-score'\]\.value = /)
  assert.doesNotMatch(html, /inputs\.total-score/)
})

test('finding 4: that calculate round-trips back to XLSForm', () => {
  const { html } = buildForm({ survey: [
    { type: 'integer', name: 'score', label: 'Score' },
    { type: 'calculate', name: 'total-score', calculation: '${score} + 1' }
  ] })
  assert.equal(row(readForm(html), 'total-score').calculation, '${score} + 1')
})

// --- 5. readonly takes the same truthy words as required -------------------

test('finding 5: readonly=yes makes the input disabled', () => {
  const { html } = buildForm({ survey: [{ type: 'text', name: 'code', label: 'Code', readonly: 'yes' }] })
  assert.match(html, /<tangy-input[^>]* disabled/)
})

test('finding 5: a disabled input survives export and re-import', () => {
  const back = readForm(form('', page('p1', input('code', ' disabled'))))
  const { html } = buildForm(back)
  assert.match(html, /<tangy-input name="code"[^>]* disabled/)
})

// --- 6. one translate-or-report path names the rule it dropped -------------

test('finding 6: an untranslatable skip-if is reported as a skip-if', () => {
  const result = readForm(form('', page('p1', input('fruit') +
    input('colour', ' skip-if="window.anything()"'))))
  const entry = result.report.find((r) => r.name === 'colour')
  assert.match(entry.reason, /^skip-if not translated/)
})

test('finding 6: a whitespace-only rule is not reported as an untranslated one', () => {
  const result = readForm(form('', page('p1', input('fruit', ' show-if="  "'))))
  assert.deepEqual(result.report, [])
})

// --- 8. one TRANSLATABLE set for reader and writer -------------------------

test('finding 8: every translatable field round-trips through the workbook', async () => {
  const { TRANSLATABLE } = require('../xlsform/read.js')
  assert.ok(TRANSLATABLE instanceof Set, 'xlsform/read.js exports TRANSLATABLE')
  assert.doesNotMatch(source('xlsform/write.js'), /new Set\(\['label'/)
  const survey = [{ type: 'note', name: 'n' }]
  for (const field of TRANSLATABLE) survey[0][field] = { en: field + ' en', fr: field + ' fr' }
  const back = await readWorkbook(await buildWorkbook({ survey, choices: {}, settings: {} }))
  for (const field of TRANSLATABLE) {
    assert.deepEqual({ ...back.survey[0][field] }, { en: field + ' en', fr: field + ' fr' }, field)
  }
})

// --- 9 and 10. the expression emitter ---------------------------------------

test('finding 9: to-xpath.js keeps no module-level mutable state', () => {
  assert.doesNotMatch(source('expr/to-xpath.js'), /^let /m)
})

test('finding 10: one argument-list parser, and no dead emitter case', () => {
  const src = source('expr/to-xpath.js')
  assert.equal(src.match(/peek\(\)\.value === ','/g).length, 1)
  assert.doesNotMatch(src, /case 'selected'/)
})
