// A `relevant` on a begin_group row gates a whole screen. It was being dropped
// silently -- six sections of the HALDO form showed unconditionally.
//
// Callers: none -- test file, run by `npm test` (node --test).
// Exercises src/tangerine/write.js.
//
// tangy-form-item has NO item-level show-if (tangy-form-item.js:533,540 read
// skip-if only on inputs). A whole screen is gated from the FORM-level
// on-change by sectionEnable/sectionDisable, which are aliases of
// itemEnable/itemDisable (tangy-form.js:730-735). content-sets/teach's
// skip-section/form.html uses exactly this shape.
const assert = require('node:assert/strict')
const { parse } = require('node-html-parser')
const { buildForm } = require('../tangerine/write.js')

const parsedForm = () => ({
  survey: [
    { __row: 2, type: 'select_one yesno', name: 'consent', label: { en: 'Agree?' } },
    {
      __row: 3,
      type: 'begin_group',
      name: 'section2',
      label: { en: 'Demographics' },
      relevant: "${consent}='yes'"
    },
    { __row: 4, type: 'integer', name: 'age', label: { en: 'Age' } },
    { __row: 5, type: 'end_group' },
    { __row: 6, type: 'begin_group', name: 'always', label: { en: 'End' } },
    { __row: 7, type: 'note', name: 'bye', label: { en: 'Thanks' } },
    { __row: 8, type: 'end_group' }
  ],
  choices: {
    yesno: [{ name: '0', label: { en: 'No' } }, { name: '1', label: { en: 'Yes' } }]
  },
  settings: { form_id: 'f', form_title: 'T' }
})

const formOnChange = (parsedInput) =>
  parse(buildForm(parsedInput).html).querySelector('tangy-form').getAttribute('on-change')

test('a relevant on begin_group gates the whole screen from the form on-change', () => {
  const onChange = formOnChange(parsedForm())
  assert.ok(onChange, 'no form-level on-change')
  assert.match(onChange, /sectionEnable\('section2'\)/)
  assert.match(onChange, /sectionDisable\('section2'\)/)
  assert.match(onChange, /getValue\('consent'\) === 'yes'/)
})

test('an ungated screen is never enabled or disabled', () => {
  const onChange = formOnChange(parsedForm())
  assert.ok(!onChange.includes("'always'"), 'a screen with no relevant must be left alone')
})

test('the gate is real JavaScript that enables on yes and disables otherwise', () => {
  const onChange = formOnChange(parsedForm())
  const run = (value) => {
    const calls = []
    new Function('getValue', 'sectionEnable', 'sectionDisable', onChange)(
      () => value,
      (id) => calls.push(['enable', id]),
      (id) => calls.push(['disable', id]))
    return calls
  }
  assert.deepEqual(run('yes'), [['enable', 'section2']])
  assert.deepEqual(run('no'), [['disable', 'section2']])
  assert.deepEqual(run(''), [['disable', 'section2']])
})

test('a form with no gated screen carries no on-change at all', () => {
  const plain = parsedForm()
  delete plain.survey[1].relevant
  const { html } = buildForm(plain)
  assert.ok(!parse(html).querySelector('tangy-form').hasAttribute('on-change'))
})

test('an untranslatable group relevant is reported, never silently dropped', () => {
  const bad = parsedForm()
  bad.survey[1].relevant = 'pulldata("x", "y", "z", ${consent})'
  const { html, report } = buildForm(bad)
  assert.ok(!parse(html).querySelector('tangy-form').hasAttribute('on-change'))
  const entry = report.find((r) => r.row === 3)
  assert.ok(entry, 'the dropped screen gate must appear in the report')
  assert.equal(entry.status, 'logic-dropped')
  assert.match(entry.reason, /screen/)
})

test('an and/or gate is escaped exactly once so the browser decodes real JavaScript', () => {
  const two = parsedForm()
  two.survey[1].relevant = "${consent}='yes' and ${age}>6"
  const { html } = buildForm(two)
  // attr() escapes once; the browser decodes once on parse. A second pass would
  // put a literal &amp;&amp; in front of the tablet, and the gate would throw.
  assert.ok(html.includes('&amp;&amp;'), 'the and operator must be escaped once')
  assert.ok(!html.includes('&amp;amp;'), 'double-escaped: the gate would not parse')
  assert.ok(!html.includes(' && '), 'a raw & in an attribute is not valid markup')
})
