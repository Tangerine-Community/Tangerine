// The export direction: a Tangerine form.html back out to an XLSForm workbook.
//
// The governing rule, from the design doc: the reverse recognises ONLY the
// canonical JavaScript this tool emits. A hand-written on-change block is
// reported as unconvertible, never mangled into a plausible-looking XLSForm
// expression -- a wrong `relevant` hides questions silently, which is worse
// than no `relevant` at all.
//
// Callers: none -- test file, run by `npm test` (node --test).
// Exercises src/expr/to-xpath.js, src/tangerine/read.js, src/xlsform/write.js.
const assert = require('node:assert/strict')
const { parse } = require('node-html-parser')
const { transpile } = require('../expr/from-xpath.js')
const { untranspile } = require('../expr/to-xpath.js')
const { readForm } = require('../tangerine/read.js')
const { buildWorkbook } = require('../xlsform/write.js')
const { buildForm } = require('../tangerine/write.js')
const { readWorkbook } = require('../xlsform/read.js')
const { buildWorkbook: fixtureWorkbook } = require('./fixture.js')

// --- the expression transpiler, backwards ----------------------------------

const back = (js, opts) => untranspile(js, opts)

test('a plain field reference comes back as ${name}', () => {
  assert.deepEqual(back("getValue('age')"), { ok: true, expr: '${age}' })
})

test('the numeric wrappers unwrap to the bare field', () => {
  assert.equal(back("parseInt(getValue('age'), 10)").expr, '${age}')
  assert.equal(back("parseFloat(getValue('weight'))").expr, '${weight}')
})

test('the JavaScript operators map back to the XLSForm ones', () => {
  assert.equal(back("getValue('a') === 'x'").expr, "${a} = 'x'")
  assert.equal(back("getValue('a') !== 'x'").expr, "${a} != 'x'")
  assert.equal(back("getValue('a') === 'x' && getValue('b') === 'y'").expr,
    "${a} = 'x' and ${b} = 'y'")
  assert.equal(back("getValue('a') === 'x' || getValue('b') === 'y'").expr,
    "${a} = 'x' or ${b} = 'y'")
})

test('div and mod come back as words, not symbols', () => {
  assert.equal(back("parseInt(getValue('a'), 10) / 2").expr, '${a} div 2')
  assert.equal(back("parseInt(getValue('a'), 10) % 2").expr, '${a} mod 2')
})

test('a quoted choice code keeps its quotes', () => {
  // getValue returns a string, so the forward direction quotes choice codes.
  // Coming back the quotes stay: '1' and 1 mean different things in XLSForm
  // too, and dropping them would change the expression.
  assert.equal(back("getValue('consent') === 'yes'").expr, "${consent} = 'yes'")
})

test('not() and selected() are recognised', () => {
  assert.equal(back("!(getValue('a') === 'x')").expr, "not(${a} = 'x')")
  assert.equal(back("getValue('subjects').includes('math')").expr,
    "selected(${subjects}, 'math')")
})

test('parentheses are preserved so precedence cannot shift', () => {
  const js = "(getValue('a') === 'x' || getValue('b') === 'y') && getValue('c') === 'z'"
  assert.equal(back(js).expr, "(${a} = 'x' or ${b} = 'y') and ${c} = 'z'")
})

test('hand-written JavaScript is refused by name, never guessed at', () => {
  for (const js of [
    'someHelper(1)',
    "document.querySelector('x')",
    "getValue('a').toUpperCase() === 'X'",
    'inputs.a.value = 3; doSomethingElse()'
  ]) {
    const result = back(js)
    assert.equal(result.ok, false, js + ' should be refused')
    assert.ok(result.reason, 'a refusal must say why')
    assert.equal(result.expr, null)
  }
})

test('the valid-if blank guard is stripped back to the bare constraint', () => {
  // The forward direction wraps every constraint in a blank-value guard.
  // Carrying that guard back into XLSForm would be wrong: XLSForm already
  // skips a constraint on an empty answer.
  const js = "getValue('age') === '' || getValue('age') == null || " +
    "(parseInt(getValue('age'), 10) >= 4)"
  assert.equal(back(js, { stripBlankGuard: 'age' }).expr, '${age} >= 4')
})

// --- form.html back to rows ------------------------------------------------

const formHtml = (body) => '<tangy-form id="f" title="T">\n' + body + '\n</tangy-form>'

test('an input becomes a survey row carrying its label and hint', () => {
  const { survey } = readForm(formHtml(
    '<tangy-form-item id="s1" title="Section">' +
    '<tangy-input name="pupil" type="text" label="Pupil name" hint-text="Full name" required></tangy-input>' +
    '</tangy-form-item>'))
  const row = survey.find((r) => r.name === 'pupil')
  assert.equal(row.type, 'text')
  assert.equal(row.label[''], 'Pupil name')
  assert.equal(row.hint[''], 'Full name')
  assert.equal(row.required, 'yes')
})

test('a t-lang label comes back as one entry per language', () => {
  const { survey } = readForm(formHtml(
    '<tangy-form-item id="s1" title="S">' +
    '<tangy-input name="q" type="text" label="&lt;t-lang en&gt;Name&lt;/t-lang&gt;' +
    '&lt;t-lang sw&gt;Jina&lt;/t-lang&gt;"></tangy-input>' +
    '</tangy-form-item>'))
  assert.deepEqual(survey.find((r) => r.name === 'q').label, { en: 'Name', sw: 'Jina' })
})

test('a radio group becomes select_one plus its choice list', () => {
  const { survey, choices } = readForm(formHtml(
    '<tangy-form-item id="s1" title="S">' +
    '<tangy-radio-buttons name="sex" label="Sex">' +
    '<option value="f">Female</option><option value="m">Male</option>' +
    '</tangy-radio-buttons></tangy-form-item>'))
  const row = survey.find((r) => r.name === 'sex')
  assert.match(row.type, /^select_one /)
  const list = row.type.split(/\s+/)[1]
  assert.deepEqual(choices[list].map((c) => c.name), ['f', 'm'])
  assert.equal(choices[list][0].label[''], 'Female')
})

test('a tangy-box becomes a note carrying its slot content as the label', () => {
  const { survey } = readForm(formHtml(
    '<tangy-form-item id="s1" title="S">' +
    '<tangy-box name="thanks">Thank you</tangy-box></tangy-form-item>'))
  const row = survey.find((r) => r.name === 'thanks')
  assert.equal(row.type, 'note')
  assert.equal(row.label[''], 'Thank you')
})

test('an item becomes a begin_group / end_group pair around its questions', () => {
  const { survey } = readForm(formHtml(
    '<tangy-form-item id="intro" title="Introduction">' +
    '<tangy-input name="q" type="text" label="Q"></tangy-input></tangy-form-item>'))
  assert.equal(survey[0].type, 'begin_group')
  assert.equal(survey[0].name, 'intro')
  assert.equal(survey[0].label[''], 'Introduction')
  assert.equal(survey[survey.length - 1].type, 'end_group')
})

test('valid-if comes back as constraint and error-text as constraint_message', () => {
  const { survey } = readForm(formHtml(
    '<tangy-form-item id="s1" title="S">' +
    '<tangy-input name="age" type="number" allowed-pattern="[0-9]" label="Age" ' +
    'valid-if="getValue(\'age\') === \'\' || getValue(\'age\') == null || ' +
    '(parseInt(getValue(\'age\'), 10) &gt;= 4)" error-text="Too young"></tangy-input>' +
    '</tangy-form-item>'))
  const row = survey.find((r) => r.name === 'age')
  assert.equal(row.constraint, '${age} >= 4')
  assert.equal(row.constraint_message[''], 'Too young')
})

test('a form-level section gate comes back as relevant on the begin_group row', () => {
  const html = '<tangy-form id="f" title="T" on-change="\n' +
    "  if (getValue('consent') === 'yes') {\n" +
    "    sectionEnable('part2')\n" +
    '  } else {\n' +
    "    sectionDisable('part2')\n" +
    '  }\n">\n' +
    '<tangy-form-item id="part1"><tangy-input name="consent" label="Consent"></tangy-input></tangy-form-item>\n' +
    '<tangy-form-item id="part2" title="Part two">' +
    '<tangy-input name="q" type="text" label="Q"></tangy-input></tangy-form-item>\n' +
    '</tangy-form>'
  const { survey } = readForm(html)
  const part2 = survey.find((r) => r.name === 'part2')
  assert.equal(part2.type, 'begin_group')
  assert.equal(part2.relevant, "${consent} = 'yes'")
})

test('an on-change assignment comes back as a calculation on that row', () => {
  const html = formHtml(
    '<tangy-form-item id="s1" title="S" on-change="\n' +
    "  if (inputs.age_next) inputs.age_next.value = parseInt(getValue('age'), 10) + 1\n" +
    '">' +
    '<tangy-input name="age" type="number" allowed-pattern="[0-9]" label="Age"></tangy-input>' +
    '<tangy-input name="age_next" type="text" hidden label=""></tangy-input>' +
    '</tangy-form-item>')
  const { survey } = readForm(html)
  assert.equal(survey.find((r) => r.name === 'age_next').calculation, '${age} + 1')
})

test('an on-change block that is not ours is reported, not mangled', () => {
  const html = formHtml(
    '<tangy-form-item id="s1" title="S" on-change="\n' +
    '  if (window.confirm(&quot;go?&quot;)) { doSomethingCustom() }\n' +
    '">' +
    '<tangy-input name="q" type="text" label="Q"></tangy-input></tangy-form-item>')
  const { survey, report } = readForm(html)
  assert.ok(report.some((r) => r.status === 'unconvertible' && /on-change/.test(r.reason)),
    'the custom handler must be reported')
  assert.ok(survey.every((r) => !r.calculation), 'no calculation may be invented')
})

// --- rows back out to a workbook -------------------------------------------

test('the written workbook has the three XLSForm sheets and reads back', async () => {
  const rows = {
    survey: [
      { type: 'text', name: 'pupil', label: { en: 'Pupil', sw: 'Mwanafunzi' }, required: 'yes' },
      { type: 'select_one sex', name: 'sex', label: { en: 'Sex' } }
    ],
    choices: { sex: [{ name: 'f', label: { en: 'Female' } }, { name: 'm', label: { en: 'Male' } }] },
    settings: { form_id: 'f1', form_title: 'Form one' }
  }
  const parsed = await readWorkbook(await buildWorkbook(rows))
  assert.deepEqual(parsed.sheetNames.map((s) => s.toLowerCase()), ['survey', 'choices', 'settings'])
  assert.equal(parsed.survey[0].name, 'pupil')
  assert.deepEqual({ ...parsed.survey[0].label }, { en: 'Pupil', sw: 'Mwanafunzi' })
  assert.equal(parsed.survey[0].required, 'yes')
  assert.equal(parsed.choices.sex.length, 2)
  assert.equal(parsed.settings.form_id, 'f1')
})

test('a language column is written as label::<code>, which the reader folds back', async () => {
  const parsed = await readWorkbook(await buildWorkbook({
    survey: [{ type: 'text', name: 'q', label: { en: 'Name', sw: 'Jina' } }],
    choices: {},
    settings: {}
  }))
  assert.deepEqual({ ...parsed.survey[0].label }, { en: 'Name', sw: 'Jina' })
})

test('a form with no translations writes a bare label column', async () => {
  const parsed = await readWorkbook(await buildWorkbook({
    survey: [{ type: 'text', name: 'q', label: { '': 'Name' } }],
    choices: {},
    settings: {}
  }))
  assert.deepEqual({ ...parsed.survey[0].label }, { '': 'Name' })
})

// --- round trip ------------------------------------------------------------

test('workbook -> form.html -> workbook keeps every question and its rules', async () => {
  const original = await readWorkbook(await fixtureWorkbook())
  const { html } = buildForm(original)
  const back = readForm(html)
  const reparsed = await readWorkbook(await buildWorkbook(back))

  const names = (rows) => rows
    .filter((r) => r.name && !/^(begin|end)_group$/.test(r.type))
    .map((r) => r.name)

  // geoshape is unconvertible, so it does not survive -- that is reported, not
  // a round-trip failure. Everything else must come back.
  const expected = names(original.survey).filter((n) => n !== 'plot')
  assert.deepEqual(names(reparsed.survey), expected)

  const age = reparsed.survey.find((r) => r.name === 'age')
  assert.equal(age.type, 'integer', 'integer must not degrade to decimal')
  assert.equal(age.required, 'yes')
  assert.match(age.constraint, /\$\{age\} >= 4 and \$\{age\} <= 20/)

  const subjects = reparsed.survey.find((r) => r.name === 'subjects')
  assert.match(subjects.type, /^select_multiple /)
  assert.equal(subjects.relevant, '${age} > 6')

  const ageNext = reparsed.survey.find((r) => r.name === 'age_next')
  assert.equal(ageNext.calculation, '${age} + 1')
})

test('the round trip keeps both languages of every label', async () => {
  const original = await readWorkbook(await fixtureWorkbook())
  const reparsed = await readWorkbook(
    await buildWorkbook(readForm(buildForm(original).html)))
  assert.deepEqual({ ...reparsed.survey.find((r) => r.name === 'pupil_name').label },
    { en: 'Pupil name', sw: 'Jina la mwanafunzi' })
})

test('the round trip keeps the choice labels of a select', async () => {
  const original = await readWorkbook(await fixtureWorkbook())
  const back = readForm(buildForm(original).html)
  const sex = back.survey.find((r) => r.name === 'sex')
  const list = back.choices[sex.type.split(/\s+/)[1]]
  assert.deepEqual(list.map((c) => c.name), ['f', 'm'])
  assert.deepEqual(list.map((c) => c.label.en), ['Female', 'Male'])
})

// A settings sheet that names the form with `id_string`, the older spelling of `form_id`.
test('id_string is accepted as the form id, the older spelling some tools write', () => {
  const built = buildForm({
    survey: [{ __row: 2, type: 'text', name: 'q', label: { '': 'Q' } }],
    choices: {},
    settings: { id_string: 'haldo_wlr', default_language: 'Arabic (ar)' }
  })
  assert.equal(built.formsJsonEntry.id, 'haldo_wlr')
  assert.match(built.html, /<tangy-form id="haldo_wlr"/)
})

test('form_id still wins when both spellings are present', () => {
  const built = buildForm({
    survey: [{ __row: 2, type: 'text', name: 'q', label: { '': 'Q' } }],
    choices: {},
    settings: { form_id: 'modern', id_string: 'legacy' }
  })
  assert.equal(built.formsJsonEntry.id, 'modern')
})

// --- bugs found by running the stats4sd corpus, 2026-11-02 -----------------

// The published XLSForm template with conditional formatting converted to NOTHING:
// 12 rows in, 0 questions out, nothing reported. Its rows carry a type and a
// label but no `name`, and a tangy element with name="" cannot store a value --
// it is broken on the tablet, not merely unnamed.
test('a row with no name is reported, not emitted as a nameless element', () => {
  const built = buildForm({
    survey: [
      { __row: 2, type: 'text', name: '', label: { '': 'Unnamed question' } },
      { __row: 3, type: 'note', label: { '': 'Unnamed note' } },
      { __row: 4, type: 'text', name: 'good', label: { '': 'Fine' } }
    ],
    choices: {},
    settings: {}
  })
  assert.ok(!/name=""/.test(built.html), 'no element may be emitted with an empty name')
  assert.match(built.html, /name="good"/, 'the named row still converts')
  const dropped = built.report.filter((r) => r.status === 'unconvertible')
  assert.equal(dropped.length, 2, 'both nameless rows must be reported')
  assert.match(dropped[0].reason, /name/)
  assert.deepEqual(dropped.map((r) => r.row), [2, 3], 'reported by spreadsheet row')
})

// The same file produced <t-lang English>. A bare "label::English" column has
// no parenthesised code, so languageCode() returns the language NAME, and
// Tangerine matches translations on the IANA code.
test('a language NAME in the column header becomes its IANA code', () => {
  const built = buildForm({
    survey: [{ __row: 2, type: 'text', name: 'q', label: { English: 'Name', Swahili: 'Jina' } }],
    choices: {},
    settings: {}
  })
  // The t-lang tags live escaped inside the label attribute, so the attribute
  // is decoded before the codes are read -- the same way translations.test.js
  // checks them.
  const label = parse(built.html).querySelector('tangy-input').getAttribute('label')
  assert.deepEqual(parse(label).querySelectorAll('t-lang').map((l) => l.rawAttrs.trim()),
    ['en', 'sw'])
  assert.ok(!/English/.test(label), 'a language name is not a code')
})

test('an unrecognised language name is reported rather than silently emitted', () => {
  const built = buildForm({
    survey: [{ __row: 2, type: 'text', name: 'q', label: { Klingon: 'nuqneH' } }],
    choices: {},
    settings: {}
  })
  assert.ok(built.report.some((r) => /language/i.test(r.reason) && /Klingon/.test(r.reason)),
    'the unknown language must be named in the report')
})

// --- the rest of the function table, backwards -----------------------------
//
// from-xpath.js emits 20 function shapes; to-xpath.js knew two of them, so a
// form that converted IN could not convert back OUT. Running the stats4sd
// corpus produced "21 x calculation not translated (unexpected character [)"
// on a single file -- the [a, b].join('') that concat() becomes.

const roundTrip = (expr, types = {}) => {
  const fwd = transpile(expr, { types })
  assert.ok(fwd.ok, 'forward failed for ' + expr + ': ' + fwd.reason)
  const rev = untranspile(fwd.js)
  assert.ok(rev.ok, 'reverse failed for ' + expr + ' (JS was ' + fwd.js + '): ' + rev.reason)
  return rev.expr
}

test('concat comes back', () => {
  assert.equal(roundTrip("concat(${a}, ${b})"), "concat(${a}, ${b})")
})

test('count and count-selected come back', () => {
  assert.equal(roundTrip("count(${a})"), 'count(${a})')
  assert.equal(roundTrip("count-selected(${a})"), 'count(${a})')
})

test('string-length, string and substr come back', () => {
  assert.equal(roundTrip("string-length(${a})"), 'string-length(${a})')
  assert.equal(roundTrip("string(${a})"), 'string(${a})')
  assert.equal(roundTrip("substr(${a}, 1, 3)"), 'substr(${a}, 1, 3)')
})

test('if and boolean-from-string come back', () => {
  assert.equal(roundTrip("if(${a} = '1', 'y', 'n')"), "if(${a} = '1', 'y', 'n')")
  assert.equal(roundTrip("boolean-from-string(${a})"), 'boolean-from-string(${a})')
})

// A deliberate, documented limitation rather than a bug: from-xpath.js emits
// coalesce(a, b) as (a || b), which is byte-for-byte what a parenthesised `or`
// emits, so the reverse cannot tell them apart. `or` is far the commoner, so
// that is what comes back. The JavaScript is identical either way, so the
// Tangerine form behaves the same; only the spelling in the sheet changes.
test('coalesce comes back spelled as or, and says so here', () => {
  assert.equal(roundTrip("coalesce(${a}, ${b})"), '(${a} or ${b})')
  assert.equal(roundTrip("(${a} or ${b})"), '(${a} or ${b})')
})

test('regex comes back', () => {
  assert.equal(roundTrip("regex(${a}, '^[0-9]+$')"), "regex(${a}, '^[0-9]+$')")
})

test('join and selected-at come back', () => {
  assert.equal(roundTrip("join(' ', ${a})"), "join(' ', ${a})")
  assert.equal(roundTrip("selected-at(${a}, 1)"), 'selected-at(${a}, 1)')
})

test('round, max and min come back', () => {
  assert.equal(roundTrip("round(${a})"), 'round(${a})')
  assert.equal(roundTrip("max(${a}, ${b})"), 'max(${a}, ${b})')
  assert.equal(roundTrip("min(${a}, ${b})"), 'min(${a}, ${b})')
})

test('today and now come back', () => {
  assert.equal(roundTrip('today()'), 'today()')
  assert.equal(roundTrip('now()'), 'now()')
})

test('an or of two fields is not mistaken for a count', () => {
  // (X || []).length is count(); (a || b) is or. The empty array literal is
  // what tells them apart.
  assert.equal(roundTrip("(${a} or ${b})"), '(${a} or ${b})')
  assert.equal(roundTrip("count(${a})"), 'count(${a})')
})

test('still refused: JavaScript this tool never emits', () => {
  for (const js of ['foo.bar.baz', "getValue('a').toUpperCase()", 'alert(1)']) {
    assert.equal(untranspile(js).ok, false, js + ' must stay refused')
  }
})

// --- real authored Tangerine forms, 2026-11-02 -----------------------------
//
// A real EGRA form.html exported from Tangerine read as "0 questions". Every
// authored form wraps its inputs in a <template> inside the tangy-form-item --
// content-sets/Teach PCE/client/about/form.html does, and so does everything
// the editor writes. The reader walked only the item's DIRECT children, found
// the <template>, and skipped it. Forms this tool generates have no template,
// which is why every test passed while real forms read as empty.
test('inputs inside a <template> are found, which is how authored forms are written', () => {
  const { survey } = readForm(
    '<tangy-form id="egra" title="EGRA">' +
    '<tangy-form-item id="section_letters" title="Letters">' +
    '<template>' +
    '<tangy-box name="instructions">Say the letters</tangy-box>' +
    '<tangy-input name="pupil" type="text" label="Pupil" required></tangy-input>' +
    '</template>' +
    '</tangy-form-item></tangy-form>')
  const names = survey.filter((r) => !/^(begin|end)_group$/.test(r.type)).map((r) => r.name)
  assert.deepEqual(names, ['instructions', 'pupil'])
  assert.equal(survey.find((r) => r.name === 'pupil').required, 'yes')
})

test('an input nested in ordinary markup inside the template is still found', () => {
  // Authored forms wrap things in <div>, <p> and headings freely.
  const { survey } = readForm(
    '<tangy-form id="f" title="T"><tangy-form-item id="s" title="S"><template>' +
    '<div class="row"><h3>A heading</h3>' +
    '<tangy-input name="deep" type="text" label="Deep"></tangy-input></div>' +
    '</template></tangy-form-item></tangy-form>')
  assert.ok(survey.some((r) => r.name === 'deep'), 'a nested input must be found')
})

test('a grid is read from inside a template without swallowing its options', () => {
  const { survey, choices } = readForm(
    '<tangy-form id="f" title="T"><tangy-form-item id="s" title="S"><template>' +
    '<tangy-timed name="orf" label="Read" columns="5">' +
    '<option value="1">cat</option><option value="2">dog</option>' +
    '</tangy-timed></template></tangy-form-item></tangy-form>')
  const row = survey.find((r) => r.name === 'orf')
  assert.ok(row, 'the grid must be found')
  assert.match(row.type, /^select_multiple /)
  assert.deepEqual(choices.orf.map((c) => c.label['']), ['cat', 'dog'])
})

// The EGRA report printed "left out: undefined" as the reason. Whatever the
// handler held, "undefined" is never a useful thing to show a human.
test('a report reason is never the literal string undefined', () => {
  const { report } = readForm(
    '<tangy-form id="f" title="T" on-change="' +
    "if (typeof inputs.orf != 'undefined' &amp;&amp; countItems(inputs.orf) &gt;= 7) " +
    "sectionEnable('next') else sectionDisable('next')" +
    '"><tangy-form-item id="s" title="S"><template>' +
    '<tangy-input name="q" type="text" label="Q"></tangy-input>' +
    '</template></tangy-form-item></tangy-form>')
  for (const entry of report) {
    assert.ok(!/undefined/.test(String(entry.reason)),
      'reason must not contain the word undefined: ' + entry.reason)
    assert.ok(String(entry.reason).trim().length > 10, 'reason must say something')
  }
})

// --- section skips and timed-grid counts, as authored forms write them -----

// Shapes copied from real EGRA / EGMA forms: no braces, a typeof guard, and
// the disable branch first.
const gridForm = (onChange, showIf = '') => `<tangy-form id="g" on-change="${onChange}">
  <tangy-form-item id="item-orf"><template>
    <tangy-timed name="orf" label="Read"><option value="1">a</option><option value="2">b</option></tangy-timed>
  </template></tangy-form-item>
  <tangy-form-item id="item-comp"><template>
    <tangy-input name="q1" label="Q1"${showIf ? ` show-if="${showIf}"` : ''}></tangy-input>
  </template></tangy-form-item>
</tangy-form>`

const groupOf = (result, id) => result.survey.find((r) => r.type === 'begin_group' && r.name === id)

test('a brace-less gate with a typeof guard becomes the section relevant', () => {
  const js = "if (typeof inputs.q1 != 'undefined' && getValue('q1') === 'x')\n\tsectionEnable('item-comp')\nelse \n\tsectionDisable('item-comp')"
  const result = readForm(gridForm(js))
  assert.equal(groupOf(result, 'item-comp').relevant, "${q1} = 'x'")
  assert.deepEqual(result.report.filter((r) => r.name === 'the form'), [])
})

test('a gate that disables first becomes a not() relevant', () => {
  const js = "if (typeof inputs.q1 != 'undefined' && ( getValue('q1') === 'x') ) {\n\tsectionDisable('item-comp')\n} else {\n\tsectionEnable('item-comp')\n}"
  const result = readForm(gridForm(js))
  assert.equal(groupOf(result, 'item-comp').relevant, "not((${q1} = 'x'))")
})

// Owner 2026-11-24: added on its own wherever a rule reads the grid's progress.
test('a grid count adds the last-item question without being asked', () => {
  const js = "if (numberOfItemsAttempted(inputs.orf) >= 7) { sectionEnable('item-comp') } else { sectionDisable('item-comp') }"
  const off = readForm(gridForm(js))
  assert.equal(groupOf(off, 'item-comp').relevant, '${orf_attempted} >= 7')
  assert.ok(off.survey.some((r) => r.name === 'orf_attempted'))
})

test('with the last-item question, grid counts and the skip carry over', () => {
  const js = "if (typeof inputs.orf != 'undefined' && ( numberOfCorrectItems(inputs.orf) < 1) ) { sectionDisable('item-comp') } else { sectionEnable('item-comp') }"
  const on = readForm(gridForm(js, 'numberOfItemsAttempted(inputs.orf) >= 7'), { gridAttempted: true })
  const names = on.survey.map((r) => r.name)
  assert.equal(names[names.indexOf('orf') + 1], 'orf_attempted')
  assert.equal(on.survey.find((r) => r.name === 'orf_attempted').type, 'integer')
  assert.equal(groupOf(on, 'item-comp').relevant, 'not(((${orf_attempted} - count-selected(${orf})) < 1))')
  assert.equal(on.survey.find((r) => r.name === 'q1').relevant, '${orf_attempted} >= 7')
  assert.equal(back('numberOfIncorrectItems(inputs.orf)', { gridAttempted: true }).expr, 'count-selected(${orf})')
})

// --- rules as authored forms write them: skip-if, ==, input.value, regex ----

const oneInput = (attrs) => `<tangy-form id="r"><tangy-form-item id="p1"><template>
  <tangy-input name="age" label="Age"></tangy-input>
  <tangy-input name="x" label="X" ${attrs}></tangy-input>
</template></tangy-form-item><tangy-form-item id="p2"><template>
  <tangy-input name="later" label="Later" show-if="getValue('x') == '4'"></tangy-input>
</template></tangy-form-item></tangy-form>`

const rowOf = (result, name) => result.survey.find((r) => r.name === name)

test('skip-if becomes a negated relevant, and combines with show-if', () => {
  assert.equal(rowOf(readForm(oneInput(`skip-if="getValue('age') !== '5'"`)), 'x').relevant,
    "not(${age} != '5')")
  assert.equal(rowOf(readForm(oneInput(`show-if="getValue('age') > 3" skip-if="getValue('age') > 9"`)), 'x').relevant,
    '(${age} > 3) and not(${age} > 9)')
})

test('disable-if is reported, never dropped silently', () => {
  const result = readForm(oneInput(`disable-if="getValue('age') > 3"`))
  assert.ok(result.report.some((r) => r.name === 'x' && /disable-if/.test(r.reason)))
})

test('loose == and != compare like XLSForm = and !=, on the next page too', () => {
  const result = readForm(oneInput(`valid-if="getValue('x') != getValue('age')"`))
  assert.equal(rowOf(result, 'later').relevant, "${x} = '4'")
  assert.equal(rowOf(result, 'x').constraint, '${x} != ${age}')
})

test('input.value in a validation is the answer itself', () => {
  assert.equal(rowOf(readForm(oneInput('valid-if="input.value.length ==13"')), 'x').constraint,
    'string-length(.) = 13')
  assert.equal(rowOf(readForm(oneInput(`valid-if="parseInt(input.value) < parseInt(getValue('age'))"`)), 'x').constraint,
    '. < ${age}')
})

test('a regex literal test becomes regex()', () => {
  assert.equal(rowOf(readForm(oneInput('valid-if="/^[A-Z]{3}\d{5}$/.test(input.value)"')), 'x').constraint,
    "regex(., '^[A-Z]{3}\d{5}$')")
  assert.equal(back('/a/i.test(input.value)').ok, false)
})

// --- names and labels pyxform would reject ---------------------

test('a name XLSForm cannot hold is renamed, references follow, and it is reported', () => {
  const result = readForm(`<tangy-form id="n"><tangy-form-item id="p1"><template>
    <tangy-input name="first name" label="First"></tangy-input>
    <tangy-input name="2nd" label="Second" show-if="getValue('first name') === 'a'"></tangy-input>
  </template></tangy-form-item></tangy-form>`)
  const names = result.survey.map((r) => r.name)
  assert.ok(names.includes('first_name'))
  assert.ok(names.includes('_2nd'))
  assert.equal(rowOf(result, '_2nd').relevant, "${first_name} = 'a'")
  assert.ok(result.report.some((r) => r.name === 'first name' && /renamed/.test(r.reason)))
})

test('a question with no label gets its name as label, and it is reported', () => {
  const result = readForm(`<tangy-form id="n"><tangy-form-item id="p1"><template>
    <tangy-timed name="orf"><option value="1">a</option></tangy-timed>
  </template></tangy-form-item></tangy-form>`)
  assert.deepEqual(rowOf(result, 'orf').label, { '': 'orf' })
  assert.ok(result.report.some((r) => r.name === 'orf' && /no label/.test(r.reason)))
})

test('a type="hidden" input carrying a formula becomes a calculate', () => {
  const result = readForm(`<tangy-form id="h"><tangy-form-item id="p1" on-change="if (inputs.total) inputs.total.value = parseInt(getValue('a')) + parseInt(getValue('b'))"><template>
    <tangy-input name="a" label="A" type="number"></tangy-input>
    <tangy-input name="b" label="B" type="number"></tangy-input>
    <tangy-input name="total" type="hidden"></tangy-input>
    <tangy-input name="note_only" type="hidden"></tangy-input>
  </template></tangy-form-item></tangy-form>`)
  assert.equal(rowOf(result, 'total').type, 'calculate')
  assert.equal(rowOf(result, 'total').calculation, '${a} + ${b}')
  assert.equal(rowOf(result, 'note_only').type, 'hidden')
  assert.deepEqual(result.report, [])
})

test('a select whose options are filled in at run time is reported, not written empty', () => {
  const result = readForm(`<tangy-form id="s"><tangy-form-item id="p1"><template>
    <tangy-select name="grade" label="Grade"></tangy-select>
  </template></tangy-form-item></tangy-form>`)
  assert.equal(rowOf(result, 'grade'), undefined)
  assert.deepEqual(result.choices, {})
  assert.ok(result.report.some((r) => r.name === 'grade' && /no options/.test(r.reason)))
})

test('a second element with the same name is renamed and reported', () => {
  const result = readForm(`<tangy-form id="d"><tangy-form-item id="p1"><template>
    <tangy-box name="header">One</tangy-box><tangy-box name="header">Two</tangy-box>
  </template></tangy-form-item></tangy-form>`)
  assert.deepEqual(result.survey.filter((r) => r.type === 'note').map((r) => r.name), ['header', 'header_2'])
  assert.ok(result.report.some((r) => r.name === 'header' && /renamed to header_2/.test(r.reason)))
})

test('a rule naming a field that is not a question in the form is dropped and reported', () => {
  const result = readForm(`<tangy-form id="m" on-change="if (getValue('ghost') > 1) { sectionEnable('p2') } else { sectionDisable('p2') }"><tangy-form-item id="p1"><template>
    <tangy-input name="a" label="A" show-if="getValue('ghost') < 20"></tangy-input>
    <tangy-input name="b" label="B" show-if="getValue('a') < 20"></tangy-input>
  </template></tangy-form-item><tangy-form-item id="p2"><template><tangy-input name="c" label="C"></tangy-input></template></tangy-form-item></tangy-form>`)
  assert.equal(rowOf(result, 'a').relevant, undefined)
  assert.equal(rowOf(result, 'b').relevant, '${a} < 20')
  assert.equal(result.survey.find((r) => r.type === 'begin_group' && r.name === 'p2').relevant, undefined)
  assert.equal(result.report.filter((r) => /ghost/.test(r.reason)).length, 2)
})
