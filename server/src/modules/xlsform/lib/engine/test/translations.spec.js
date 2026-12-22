// How a multilingual workbook is written out is ONE whole-form choice with
// three answers -- a form is either translated by Tangerine or it is not, and a
// mix would leave some screens blank in a language the deployment has no
// translation file for.
//
//   'tlang'   <t-lang xx> elements, Tangerine translates at run time (default)
//   'single'  one chosen language, as plain text
//   'all'     every language the workbook carries, as plain text, one per line
//
// Callers: none -- test file, run by `npm test` (node --test).
// Exercises src/tangerine/write.js.
const assert = require('node:assert/strict')
const { parse } = require('node-html-parser')
const { buildForm, languagesOf } = require('../tangerine/write.js')

const AR_NAME = 'اسم'
const AR_FULL = 'كامل'
const AR_HELLO = 'مرحبا'
const AR_YES = 'نعم'

const parsedForm = () => ({
  survey: [
    {
      __row: 2,
      type: 'text',
      name: 'q1',
      label: { ar: AR_NAME, en: 'Name' },
      hint: { ar: AR_FULL, en: 'Full name' }
    },
    { __row: 3, type: 'note', name: 'n1', label: { ar: AR_HELLO, en: 'Hello' } },
    { __row: 4, type: 'select_one yn', name: 'q2', label: { ar: AR_YES, en: 'Yes?' } }
  ],
  choices: { yn: [{ name: '1', label: { ar: AR_YES, en: 'Yes' } }] },
  settings: { form_id: 'f', form_title: 'T' }
})

const attrOf = (html, sel, name) => parse(html).querySelector(sel).getAttribute(name)
const labelIn = (opts) =>
  attrOf(buildForm(parsedForm(), opts).html, 'tangy-input[name="q1"]', 'label')

// --- tlang -----------------------------------------------------------------

test('tlang emits one t-lang element per language', () => {
  const label = labelIn({ langMode: 'tlang' })
  assert.deepEqual(
    parse(label).querySelectorAll('t-lang').map((l) => l.rawAttrs.trim()), ['ar', 'en'])
})

test('tlang is the default when nothing is asked for', () => {
  assert.match(labelIn({}), /t-lang/)
  assert.match(labelIn(undefined), /t-lang/)
})

// --- single ----------------------------------------------------------------

test('single keeps only the chosen language, as plain text', () => {
  const english = labelIn({ langMode: 'single', language: 'en' })
  assert.ok(!english.includes('t-lang'))
  assert.equal(english, 'Name')

  const arabic = labelIn({ langMode: 'single', language: 'ar' })
  assert.equal(arabic, AR_NAME)
})

test('single falls back to the first language rather than emitting nothing', () => {
  // A language that is not in this workbook must not blank the whole form.
  assert.equal(labelIn({ langMode: 'single', language: 'sw' }), AR_NAME)
  assert.equal(labelIn({ langMode: 'single' }), AR_NAME)
})

test('single applies to hints, choices and note content too', () => {
  const { html } = buildForm(parsedForm(), { langMode: 'single', language: 'en' })
  assert.ok(!html.includes('t-lang'))
  assert.equal(attrOf(html, 'tangy-input[name="q1"]', 'hint-text'), 'Full name')
  assert.equal(parse(html).querySelector('tangy-box[name="n1"]').innerHTML.trim(), 'Hello')
  assert.equal(parse(html).querySelector('tangy-radio-buttons[name="q2"] option').innerHTML, 'Yes')
  assert.ok(!html.includes(AR_NAME), 'the unchosen language is gone')
})

// --- all -------------------------------------------------------------------

test('all keeps EVERY language, as plain text, separated by a line break', () => {
  const label = labelIn({ langMode: 'all' })
  assert.ok(!label.includes('t-lang'))
  assert.equal(label, AR_NAME + '<br>' + 'Name')
})

test('all applies to hints, choices and note content too', () => {
  const { html } = buildForm(parsedForm(), { langMode: 'all' })
  assert.ok(!html.includes('t-lang'), 'the whole form is free of t-lang')
  assert.equal(attrOf(html, 'tangy-input[name="q1"]', 'hint-text'), AR_FULL + '<br>Full name')
  const box = parse(html).querySelector('tangy-box[name="n1"]')
  assert.match(box.innerHTML, new RegExp(AR_HELLO))
  assert.match(box.innerHTML, /Hello/)
})

test('the line break is escaped exactly once, so it renders as a break', () => {
  const { html } = buildForm(parsedForm(), { langMode: 'all' })
  // attr() escapes once, the browser decodes once -- the same path the t-lang
  // tags already take.
  assert.ok(html.includes('&lt;br&gt;'), 'escaped once in the attribute')
  assert.ok(!html.includes('&amp;lt;br'), 'double-escaped: a literal <br> would show')
})

// --- the choice is form-wide ------------------------------------------------

test('one setting changes every question at once', () => {
  for (const mode of ['single', 'all']) {
    const html = buildForm(parsedForm(), { langMode: mode, language: 'en' }).html
    assert.equal((html.match(/t-lang/g) || []).length, 0, mode + ' left a t-lang behind')
  }
  assert.ok((buildForm(parsedForm(), { langMode: 'tlang' }).html.match(/t-lang/g) || []).length >= 8)
})

test('a single-language workbook reads the same in all three modes', () => {
  const one = parsedForm()
  one.survey = [{ __row: 2, type: 'text', name: 'q1', label: { '': 'Name' } }]
  for (const mode of ['tlang', 'single', 'all']) {
    assert.equal(attrOf(buildForm(one, { langMode: mode }).html, 'tangy-input', 'label'),
      'Name', 'mode ' + mode)
  }
})

test('languagesOf reports the languages in column order, aliased', () => {
  assert.deepEqual(languagesOf(parsedForm().survey), ['ar', 'en'])
  assert.deepEqual(languagesOf([{ label: { es: 'Hola' } }]), ['es_gt'])
})

test('all does not print the same text twice when a language is untranslated', () => {
  // Real workbooks carry rows where the second language column was never
  // filled in and just repeats the first. Printing it twice is noise, and it
  // is what "Identification / Identification" looked like on screen.
  const same = parsedForm()
  same.survey = [{ __row: 2, type: 'text', name: 'q1', label: { ar: 'Identification', en: 'Identification' } }]
  assert.equal(attrOf(buildForm(same, { langMode: 'all' }).html, 'tangy-input', 'label'),
    'Identification')
})

test('all keeps both when they differ only in case or spacing', () => {
  // Only an exact repeat is dropped; anything else is a real difference and
  // the operator gets to see it.
  const near = parsedForm()
  near.survey = [{ __row: 2, type: 'text', name: 'q1', label: { ar: 'Name', en: 'name' } }]
  assert.equal(attrOf(buildForm(near, { langMode: 'all' }).html, 'tangy-input', 'label'),
    'Name<br>name')
})
