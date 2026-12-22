// An imported workbook is untrusted, and tangy-form renders label, hint-text,
// error-text and title with innerHTML. These pin the engine's own escaping.
const assert = require('node:assert/strict')
const ExcelJS = require('exceljs')
const cheerio = require('cheerio')
const { buildForm } = require('../tangerine/write.js')
const { readWorkbook } = require('../xlsform/read.js')
const { transpile } = require('../expr/from-xpath.js')
const { untranspile } = require('../expr/to-xpath.js')

const MARKUP = '<img src=x onerror=alert(1)> & <b>'
const form = (survey, extra = {}) => buildForm({ survey, choices: {}, settings: { form_id: 'f' }, ...extra }, extra.opts)
const attrs = (html, sel) => cheerio.load(html, null, false)(sel).attr()

test('label, hint, constraint message and screen title reach innerHTML as text, not markup', () => {
  for (const opts of [{}, { langMode: 'all' }, { langMode: 'single', language: 'en' }]) {
    const { html } = buildForm({
      survey: [
        { __row: 2, type: 'begin_group', name: 'g', label: MARKUP },
        { __row: 3, type: 'integer', name: 'a', label: { en: MARKUP, fr: MARKUP }, hint: MARKUP, constraint: '. > 1', constraint_message: MARKUP },
        { __row: 4, type: 'end_group' }
      ],
      choices: {},
      settings: { form_id: 'f', form_title: MARKUP }
    }, opts)
    const input = attrs(html, 'tangy-input')
    for (const v of [input.label, input['hint-text'], input['error-text'], attrs(html, 'tangy-form-item').title, attrs(html, 'tangy-form').title]) {
      assert.ok(!/<(?!\/?t-lang\b|br>)/.test(v), v)
      assert.ok(v.includes('&lt;img src=x onerror=alert(1)&gt; & &lt;b&gt;'), v)
    }
  }
})

test('a language header cannot become an attribute of t-lang', () => {
  const { html } = form([{ __row: 2, type: 'text', name: 'a', label: { en: 'A', 'en onclick=x': 'B', '"><script>': 'C' } }])
  assert.match(attrs(html, 'tangy-input').label, /<t-lang en>A<\/t-lang><t-lang enonclickx>B<\/t-lang><t-lang script>C<\/t-lang>/)
})

test('a row whose name is not an XLSForm name is dropped and reported; a bad group name gets a generated id', () => {
  const { html, report } = form([
    { __row: 2, type: 'begin_group', name: 'g"><script>', label: 'G' },
    { __row: 3, type: 'text', name: "q');alert(1)//", label: 'Q' },
    { __row: 4, type: 'calculate', name: 'c"', calculation: '1 + 1' },
    { __row: 5, type: 'text', name: 'ok', label: 'OK' },
    { __row: 6, type: 'end_group' }
  ])
  const $ = cheerio.load(html, null, false)
  assert.deepEqual($('[name]').toArray().map((el) => el.attribs.name), ['ok'])
  assert.equal($('tangy-form-item').attr('id'), 'item1')
  assert.equal($('tangy-form-item').attr('on-change'), undefined)
  for (const row of [2, 3, 4]) assert.ok(report.some((r) => r.row === row && r.status === 'unconvertible'), 'row ' + row)
})

test('a string literal holding < or a line break is written as a \\u escape and reads back', () => {
  const r = transpile("${a} = '</script>\n'", { types: {} })
  assert.equal(r.ok, true)
  assert.equal(r.js, "getValue('a') === '\\u003c/script>\\u000a'")
  assert.equal(untranspile(r.js).expr, "${a} = '</script>\n'")
})

// Node hands small Buffers out of a shared 8 KB pool, so buf.buffer can hold
// someone else's bytes after this one -- here, another workbook.
test('readWorkbook reads only the bytes of a Buffer that is a view into a larger one', async () => {
  const book = async (sheet) => {
    const wb = new ExcelJS.Workbook()
    wb.addWorksheet(sheet).addRow(['type', 'name'])
    return Buffer.from(await wb.xlsx.writeBuffer())
  }
  const buf = await book('survey')
  assert.ok(buf.length < 8192)
  const view = Buffer.concat([Buffer.alloc(32), buf, await book('neighbour')]).subarray(32, 32 + buf.length)
  const parsed = await readWorkbook(view)
  assert.deepEqual(parsed.sheetNames, ['survey'])
})

test('a workbook with no survey sheet throws with code NO_SURVEY', async () => {
  const wb = new ExcelJS.Workbook()
  wb.addWorksheet('choices')
  await assert.rejects(readWorkbook(Buffer.from(await wb.xlsx.writeBuffer())), { code: 'NO_SURVEY' })
})

// --- prototype keys from workbook text (review round 1) ----------------------

async function sheets ({ survey, choices, settings }) {
  const wb = new ExcelJS.Workbook()
  const add = (name, rows) => { if (rows) { const s = wb.addWorksheet(name); for (const r of rows) s.addRow(r) } }
  add('survey', survey)
  add('choices', choices)
  add('settings', settings)
  return Buffer.from(await wb.xlsx.writeBuffer())
}

test('a __proto__ or constructor header pollutes nothing and the row still reads', async () => {
  const keys = Object.keys
  try {
    const parsed = await readWorkbook(await sheets({
      survey: [['type', 'name', 'label', '__proto__::Evil (polluted)', 'constructor::keys (x)', 'prototype'],
        ['text', 'a', 'A', 'yes', 'gone', 'p']],
      choices: [['list_name', 'name', 'label', '__proto__::x (polluted2)'], ['l', 'one', 'One', 'yes2']],
      settings: [['form_id', '__proto__::y (polluted3)', 'constructor'], ['f', 'yes3', 'c']]
    }))
    assert.equal(({}).polluted, undefined)
    assert.equal(({}).polluted2, undefined)
    assert.equal(({}).polluted3, undefined)
    assert.equal(Object.keys, keys)
    assert.equal(parsed.survey[0].name, 'a')
    assert.equal(parsed.survey[0].label[''], 'A')
    assert.equal(parsed.choices.l[0].name, 'one')
    assert.equal(parsed.settings.form_id, 'f')
  } finally {
    delete Object.prototype.polluted
    delete Object.prototype.polluted2
    delete Object.prototype.polluted3
    Object.keys = keys
  }
})

test('choice lists named constructor, toString and __proto__ are ordinary list names', async () => {
  const parsed = await readWorkbook(await sheets({
    survey: [['type', 'name', 'label'],
      ['select_one constructor', 'a', 'A'], ['select_one toString', 'b', 'B'], ['select_one __proto__', 'c', 'C']],
    choices: [['list_name', 'name', 'label'], ['constructor', 'x', 'X'], ['__proto__', 'y', 'Y']]
  }))
  const { html } = buildForm(parsed)
  const $ = cheerio.load(html, null, false)
  assert.deepEqual($('[name="a"] option').toArray().map((o) => o.attribs.value), ['x'])
  assert.equal($('[name="b"] option').length, 0)
  assert.deepEqual($('[name="c"] option').toArray().map((o) => o.attribs.value), ['y'])
})

test('a type named like an Object method is reported as unknown, not dropped silently', () => {
  const { html, report } = form([{ __row: 2, type: 'constructor', name: 'a', label: 'A' }, { __row: 3, type: 'text', name: 'b', label: 'B' }])
  assert.ok(report.some((r) => r.row === 2 && r.status === 'unconvertible' && /unknown XLSForm type/.test(r.reason)))
  assert.ok(html.includes('name="b"'))
})

test('a function named like an Object method is refused like any unknown function', () => {
  for (const fn of ['constructor(${a})', "__defineGetter__('x', ${a})", '__proto__(1)', 'toString()']) {
    const r = transpile(fn, { types: {} })
    assert.equal(r.ok, false, fn)
    assert.match(r.reason, /unsupported function/)
  }
})

test('a language header named like an Object method stays a plain code', () => {
  const { html } = form([{ __row: 2, type: 'text', name: 'a', label: { en: 'A', constructor: 'B', __proto__x: 'C' } }])
  assert.match(attrs(html, 'tangy-input').label, /^<t-lang en>A<\/t-lang><t-lang constructor>B<\/t-lang>/)
})

test('an operator review override or grid for a row named constructor reads nothing inherited', () => {
  const { html } = buildForm({ survey: [{ __row: 2, type: 'text', name: 'constructor', label: 'C' }], choices: {}, settings: { form_id: 'f' } })
  assert.match(html, /<tangy-input name="constructor" type="text" label="C"><\/tangy-input>/)
})

// --- choice names (review round 1) -------------------------------------------

test('a choice name that could leave an attribute is dropped and reported; ordinary codes convert', () => {
  const choices = {
    l: [
      { __row: 2, name: 'x" autofocus onfocus="alert(1)', label: 'Bad' },
      { __row: 3, name: 'x"></option></select><form action="https://evil.example">', label: 'Bad' },
      { __row: 4, name: 'two words', label: 'Bad' },
      { __row: 5, name: 'نعم', label: 'Yes' },
      { __row: 6, name: '1', label: 'One' },
      { __row: 7, name: '99', label: 'Refused' },
      { __row: 8, name: 'a.b', label: 'Dotted' },
      { __row: 9, name: 'ns:code-1_x', label: 'Colon' }
    ]
  }
  const { html, report } = buildForm({ survey: [{ __row: 2, type: 'select_one l', name: 'q', label: 'Q', appearance: 'minimal' }], choices, settings: { form_id: 'f' } })
  const $ = cheerio.load(html, null, false)
  assert.deepEqual($('option').toArray().map((o) => o.attribs.value), ['نعم', '1', '99', 'a.b', 'ns:code-1_x'])
  for (const row of [2, 3, 4]) {
    assert.ok(report.some((r) => r.row === row && r.status === 'unconvertible' && /choice/.test(r.reason)), 'choice row ' + row)
  }
  assert.ok(!html.includes('autofocus'))
  assert.ok(!html.includes('evil.example'))
})
