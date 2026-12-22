const assert = require('node:assert/strict')
const { parse } = require('node-html-parser')
const { buildForm } = require('../tangerine/write.js')
const { readWorkbook } = require('../xlsform/read.js')
const { buildWorkbook } = require('./fixture.js')

async function build () {
  return buildForm(await readWorkbook(await buildWorkbook()))
}

test('emits one tangy-form carrying the form id and title', async () => {
  const { html } = await build()
  const form = parse(html).querySelector('tangy-form')
  assert.ok(form, 'no tangy-form element')
  assert.equal(form.getAttribute('id'), 'baseline_survey')
  assert.equal(form.getAttribute('title'), 'Baseline survey')
})

test('a begin_group becomes one tangy-form-item, which is one screen', async () => {
  const { html } = await build()
  const items = parse(html).querySelectorAll('tangy-form-item')
  assert.equal(items.length, 1)
  assert.equal(items[0].getAttribute('id'), 'intro')
})

test('a text question becomes a tangy-input with its name, label and required', async () => {
  const { html } = await build()
  const input = parse(html).querySelector('tangy-input[name="pupil_name"]')
  assert.ok(input, 'no tangy-input for pupil_name')
  assert.equal(input.getAttribute('type'), 'text')
  assert.ok(input.hasAttribute('required'))
  assert.match(input.getAttribute('label'), /Pupil name/)
})

test('multilingual labels become t-lang elements, one per language', async () => {
  const { html } = await build()
  const label = parse(html).querySelector('tangy-input[name="pupil_name"]').getAttribute('label')
  const langs = parse(label).querySelectorAll('t-lang')
  assert.deepEqual(langs.map((l) => l.rawAttrs.trim()), ['en', 'sw'])
  assert.equal(langs[0].text.trim(), 'Pupil name')
  assert.equal(langs[1].text.trim(), 'Jina la mwanafunzi')
})

test('a select_one becomes radio buttons carrying one option per choice', async () => {
  const { html } = await build()
  const radios = parse(html).querySelector('tangy-radio-buttons[name="sex"]')
  assert.ok(radios, 'no tangy-radio-buttons for sex')
  const options = radios.querySelectorAll('option')
  assert.deepEqual(options.map((o) => o.getAttribute('value')), ['f', 'm'])
})

test('a select_multiple becomes checkboxes', async () => {
  const { html } = await build()
  const boxes = parse(html).querySelector('tangy-checkboxes[name="subjects"]')
  assert.ok(boxes, 'no tangy-checkboxes for subjects')
  assert.equal(boxes.querySelectorAll('option').length, 2)
})

test('relevant becomes show-if with the transpiled expression', async () => {
  const { html } = await build()
  const boxes = parse(html).querySelector('tangy-checkboxes[name="subjects"]')
  assert.equal(boxes.getAttribute('show-if'), "parseInt(getValue('age'), 10) > 6")
})

test('a calculate row becomes a hidden input assigned from on-change', async () => {
  const { html } = await build()
  const doc = parse(html)
  const hidden = doc.querySelector('tangy-input[name="age_next"]')
  assert.ok(hidden, 'no hidden input for age_next')
  assert.ok(hidden.hasAttribute('hidden'))
  const onChange = doc.querySelector('tangy-form-item').getAttribute('on-change')
  assert.match(onChange, /inputs\.age_next\.value = parseInt\(getValue\('age'\), 10\) \+ 1/)
})

test('a constraint becomes a valid-if attribute, not a dropped rule', async () => {
  const { html } = await build()
  // tangy-form-item evaluates valid-if on next and back and sets input.invalid
  // itself, so the hand-rolled on-change check this test used to assert is gone.
  // test/real-form-corrections.test.js proves the emitted expression behaves.
  const validIf = parse(html).querySelector('tangy-input[name="age"]').getAttribute('valid-if')
  assert.match(validIf, /parseInt\(getValue\('age'\), 10\) >= 4/)
})

test('an unconvertible row is dropped and named in the report, never guessed at', async () => {
  const { html, report } = await build()
  assert.ok(!html.includes('name="plot"'), 'geoshape must not be emitted')
  const entry = report.find((r) => r.name === 'plot')
  assert.equal(entry.status, 'unconvertible')
  assert.equal(entry.row, 9)
  assert.match(entry.reason, /single point/)
})

test('the forms.json entry points at the generated file', async () => {
  const { formsJsonEntry } = await build()
  assert.equal(formsJsonEntry.id, 'baseline_survey')
  assert.equal(formsJsonEntry.src, './baseline_survey/form.html')
  assert.equal(formsJsonEntry.title, 'Baseline survey')
})

test('the emitted HTML has no unclosed tangy elements', async () => {
  const { html } = await build()
  const doc = parse(html)
  // Every emitted element must be closed, or tangy-form-item swallows the rest
  // of the form into one element's innerHTML.
  const opens = (html.match(/<tangy-[a-z-]+/g) || []).length
  const closes = (html.match(/<\/tangy-[a-z-]+>/g) || []).length
  assert.equal(opens, closes)
  assert.ok(doc.querySelectorAll('tangy-input').length >= 3)
})

test('attribute values are escaped so a quote in a label cannot break the markup', () => {
  const rows = {
    survey: [{ __row: 2, type: 'text', name: 'q', label: { en: 'She said "hi" & left' } }],
    choices: {},
    settings: { form_id: 'f', form_title: 'T' }
  }
  const { html } = buildForm(rows)
  assert.ok(!html.includes('said "hi"'), 'a raw quote would end the attribute early')
  assert.match(html, /She said &quot;hi&quot; &amp; left/)

  // The real proof is that the tag still parses: a broken attribute would
  // truncate the element or swallow the ones after it.
  const input = parse(html).querySelector('tangy-input')
  assert.equal(input.getAttribute('name'), 'q')
  assert.equal(parse(html).querySelectorAll('tangy-input').length, 1)
})
