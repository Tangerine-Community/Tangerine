// Four corrections for the converted HALDO WLR Arabic 2020 workbook.
//
// Callers: none -- this is a test file, run by `npm test` (node --test).
// It exercises src/tangerine/write.js, src/map.js and src/suggest.js.
const assert = require('node:assert/strict')
const { parse } = require('node-html-parser')
const { buildForm } = require('../tangerine/write.js')
const { readWorkbook } = require('../xlsform/read.js')
const { suggestions } = require('../suggest.js')
const { buildWorkbook } = require('./fixture.js')

let cached
async function build () {
  cached = cached || buildForm(await readWorkbook(await buildWorkbook()))
  return cached
}

async function parsed () {
  return readWorkbook(await buildWorkbook())
}

// 1. required. The real file writes a boolean true and the string 'TRUE';
// only 'yes' was accepted, so every question came out optional.
test('required is honoured whether the cell says yes, TRUE or a boolean', async () => {
  const doc = parse((await build()).html)
  for (const name of ['pupil_name', 'guardian', 'village']) {
    assert.ok(doc.querySelector('tangy-input[name="' + name + '"]').hasAttribute('required'),
      name + ' should be required')
  }
})

test('a blank required cell still leaves the question optional', async () => {
  const doc = parse((await build()).html)
  assert.ok(!doc.querySelector('tangy-checkboxes[name="subjects"]').hasAttribute('required'))
})

// 2. note. tangy-prompt-box extends TangyRadioBlocks -- it is a set of
// selectable blocks, not a read-only note. tangy-box is the plain slot.
test('a note becomes a tangy-box carrying its text as content, not a prompt box', async () => {
  const { html } = await build()
  assert.ok(!html.includes('tangy-prompt-box'), 'a note is not a prompt box')
  const box = parse(html).querySelector('tangy-box[name="thanks"]')
  assert.ok(box, 'no tangy-box for the note')
  // tangy-box renders <slot>, so the text has to be inside the element.
  assert.ok(!box.hasAttribute('label'), 'tangy-box has no label property')
  assert.match(box.innerHTML, /Thank you/)
  assert.match(box.innerHTML, /Asante/)
})

// 3. constraint. valid-if is evaluated by tangy-form-item on next/back and
// sets input.invalid directly, so the on-change block was doing by hand what
// one attribute does.
test('a constraint becomes valid-if plus error-text, not an on-change block', async () => {
  const { html } = await build()
  const age = parse(html).querySelector('tangy-input[name="age"]')
  const validIf = age.getAttribute('valid-if')
  assert.ok(validIf, 'no valid-if on the constrained input')
  assert.match(validIf, /parseInt\(getValue\('age'\), 10\) >= 4/)
  // An unanswered question is not a failed constraint; that is what `required`
  // is for. XLSForm agrees: a constraint on a blank value does not fire.
  assert.match(validIf, /getValue\('age'\) === ''/)
  assert.ok(age.hasAttribute('error-text'))

  const onChange = parse(html).querySelector('tangy-form-item').getAttribute('on-change')
  assert.ok(!/invalid/.test(onChange), 'validity no longer belongs in on-change')
})

test('valid-if is real JavaScript that admits a valid answer and refuses an invalid one', async () => {
  const { html } = await build()
  const validIf = parse(html).querySelector('tangy-input[name="age"]').getAttribute('valid-if')
  const run = (value) => new Function('getValue', 'return (' + validIf + ')')(() => value)
  assert.equal(run('9'), true, '9 is inside 4..20')
  assert.equal(run('2'), false, '2 is below 4')
  assert.equal(run('99'), false, '99 is above 20')
  assert.equal(run(''), true, 'a blank answer is not a constraint failure')
})

test('a calculation still uses on-change, which has no attribute equivalent', async () => {
  const { html } = await build()
  const onChange = parse(html).querySelector('tangy-form-item').getAttribute('on-change')
  assert.match(onChange, /inputs\.age_next\.value = parseInt\(getValue\('age'\), 10\) \+ 1/)
})

// 4 and 5. Consent and the literacy grid. Neither is stated by the workbook in
// a way that can be trusted, so both are SUGGESTED and the operator confirms.
// Converting either automatically would change answers the file does not
// authorise changing.
test('a yes/no question named consent is suggested as tangy-consent, never forced', async () => {
  const { survey, choices } = await parsed()
  const hint = suggestions(survey, choices).find((s) => s.name === 'consent')
  assert.ok(hint, 'no suggestion for the consent question')
  assert.equal(hint.suggest, 'tangy-consent')
  // The converted form must still be radio buttons until someone says otherwise.
  assert.ok((await build()).html.includes('tangy-radio-buttons name="consent"'))
})

test('the consent suggestion warns that tangy-consent stores yes/no, not the choice value', async () => {
  const { survey, choices } = await parsed()
  const hint = suggestions(survey, choices).find((s) => s.name === 'consent')
  assert.match(hint.warning, /'yes'/)
  assert.match(hint.warning, /\$\{consent\}/)
})

test('a select_multiple over a long word list is suggested as a grid', async () => {
  const { survey, choices } = await parsed()
  const hint = suggestions(survey, choices).find((s) => s.name === 'reading_test')
  assert.ok(hint, 'no suggestion for the word-reading question')
  assert.deepEqual(hint.options, ['tangy-timed', 'tangy-untimed-grid'])
  assert.match(hint.reason, /literacy/)
})

test('an ordinary short select_multiple is not suggested as a grid', async () => {
  const { survey, choices } = await parsed()
  assert.equal(suggestions(survey, choices).find((s) => s.name === 'subjects'), undefined)
})

// An override can land on an element whose prompt property is not `label`.
// tangy-consent.js declares `prompt` (with observer onPromptChange) and has no
// label property at all -- emitting label= would silently leave the tablet
// showing tangy-consent's built-in default wording.
test('an override to tangy-consent writes prompt, not label', async () => {
  const parsed = await readWorkbook(await buildWorkbook())
  const { html } = buildForm(parsed, { overrides: { consent: 'tangy-consent' } })
  const el = parse(html).querySelector('tangy-consent[name="consent"]')
  assert.ok(el, 'no tangy-consent emitted')
  assert.ok(!el.hasAttribute('label'), 'tangy-consent has no label property')
  assert.match(el.getAttribute('prompt'), /Do you agree\?/)
})

test('every other element still uses label', async () => {
  const parsed = await readWorkbook(await buildWorkbook())
  const { html } = buildForm(parsed, { overrides: { consent: 'tangy-select' } })
  const el = parse(html).querySelector('tangy-select[name="consent"]')
  assert.match(el.getAttribute('label'), /Do you agree\?/)
  assert.ok(!el.hasAttribute('prompt'))
})

// A grid is not a select. tangy-timed/tangy-untimed-grid build one
// tangy-toggle-button per <option>, taking the button's NAME from option.value
// (tangy-timed.js:452, tangy-untimed-grid.js:387), and Tangerine composes the
// stored variable from the grid's own name plus that index. Authored content
// agrees: content-sets/attendance/client/russian/form.html:282 numbers its
// options 1..n. Carrying the choice-list codes across would break the naming.
test('a grid numbers its options 1..n instead of carrying the choice codes', async () => {
  const parsed = await readWorkbook(await buildWorkbook())
  for (const element of ['tangy-timed', 'tangy-untimed-grid']) {
    const { html } = buildForm(parsed, { overrides: { reading_test: element } })
    const values = parse(html)
      .querySelector(element + '[name="reading_test"]')
      .querySelectorAll('option').map((o) => o.getAttribute('value'))
    assert.equal(values.length, 24)
    assert.deepEqual(values.slice(0, 4), ['1', '2', '3', '4'])
    assert.equal(values[23], '24')
  }
})

test('a grid keeps the choice LABELS as the button text', async () => {
  const parsed = await readWorkbook(await buildWorkbook())
  // Renumbering the VALUE must not disturb the text: that is the word the
  // assessor reads off the tablet (tangy-timed.js:454 uses option.innerHTML).
  const { html } = buildForm(parsed,
    { overrides: { reading_test: 'tangy-timed' }, langMode: 'single', language: 'en' })
  const options = parse(html).querySelector('tangy-timed').querySelectorAll('option')
  assert.equal(options[0].innerHTML, 'word1')
  assert.equal(options[23].innerHTML, 'word24')
})

test('a grid option still translates -- only its value is renumbered', async () => {
  const parsed = await readWorkbook(await buildWorkbook())
  const { html } = buildForm(parsed, { overrides: { reading_test: 'tangy-timed' } })
  const first = parse(html).querySelector('tangy-timed option')
  assert.equal(first.getAttribute('value'), '1')
  assert.equal(parse(first.innerHTML).querySelector('t-lang').text, 'word1')
})

test('a select still records the choice code -- only grids are renumbered', async () => {
  const parsed = await readWorkbook(await buildWorkbook())
  const { html } = buildForm(parsed)
  const values = parse(html).querySelector('tangy-radio-buttons[name="sex"]')
    .querySelectorAll('option').map((o) => o.getAttribute('value'))
  assert.deepEqual(values, ['f', 'm'], 'the answer stored must stay the XLSForm code')
})
