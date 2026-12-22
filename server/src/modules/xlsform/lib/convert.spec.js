const fs = require('fs')
const os = require('os')
const path = require('path')
const ExcelJS = require('exceljs')
const JSZip = require('jszip')
const cheerio = require('cheerio')
const { importWorkbook, exportForm, groupLanguages, ConvertError } = require('./convert.js')
const { GuardError } = require('./workbook-guard.js')
const { inspect } = require('../../../forms/group-form-writer.js')
const { buildWorkbook: fixtureWorkbook } = require('./engine/test/fixture.js')
const { LIBRARY_VISIT } = require('./engine/test/invented-forms.js')

// An invented workbook from row arrays: { survey: [[header...], [row...]], choices, settings }.
async function book ({ survey, choices, settings }) {
  const wb = new ExcelJS.Workbook()
  const add = (name, rows) => { if (rows) { const s = wb.addWorksheet(name); for (const r of rows) s.addRow(r) } }
  add('survey', survey)
  add('choices', choices)
  add('settings', settings)
  return Buffer.from(await wb.xlsx.writeBuffer())
}

const ctx = (extra = {}) => ({ takenIds: new Set(), groupLanguages: ['en', 'fr'], ...extra })

const CLINIC = {
  survey: [
    ['type', 'name', 'label::English (en)', 'label::French (fr)', 'calculation'],
    ['integer', 'weight', 'Weight', 'Poids', ''],
    ['select_one yn', 'fever', 'Fever?', 'Fièvre ?', ''],
    ['calculate', 'double', '', '', '${weight} * 2']
  ],
  choices: [['list_name', 'name', 'label::English (en)', 'label::French (fr)'],
    ['yn', 'yes', 'Yes', 'Oui'], ['yn', 'no', 'No', 'Non']],
  settings: [['form_id', 'form_title'], ['clinic_visit', 'Clinic visit']]
}

const rootId = (html) => cheerio.load(html, null, false)('tangy-form').attr('id')

async function refusal (promise) {
  try { await promise } catch (e) { return e }
  throw new Error('expected a refusal')
}

describe('importWorkbook', () => {
  test('same buffer and same choices twice give byte-identical formHtml', async () => {
    const buf = await fixtureWorkbook()
    const choices = { consent: ['consent'], langMode: 'single', language: 'sw' }
    const a = await importWorkbook(Buffer.from(buf), choices, ctx())
    const b = await importWorkbook(Buffer.from(buf), choices, ctx())
    expect(a.formHtml).toBe(b.formHtml)
  })

  test('consent: suggested, applied only when chosen, and its rules rewritten', async () => {
    const buf = Buffer.from(await fixtureWorkbook())
    const without = await importWorkbook(buf, undefined, ctx())
    expect(without.suggestions).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'consent', suggest: 'tangy-consent' })]))
    expect(without.formHtml).not.toContain('tangy-consent')

    const withIt = await importWorkbook(buf, { consent: ['consent'] }, ctx())
    expect(withIt.formHtml).toContain('<tangy-consent name="consent"')
    expect(withIt.choicesApplied.consent).toEqual(['consent'])
    expect(withIt.choicesApplied.overrides).toEqual({ consent: 'tangy-consent' })
  })

  test('consent rewrites a rule reading the question to compare against yes', async () => {
    const buf = await book({
      survey: [['type', 'name', 'label', 'relevant'],
        ['select_one yn', 'consent', 'Agree?', ''],
        ['text', 'why', 'Why?', '${consent} = 1']],
      choices: [['list_name', 'name', 'label'], ['yn', '1', 'Yes'], ['yn', '0', 'No']],
      settings: [['form_id'], ['c']]
    })
    const out = await importWorkbook(buf, { consent: ['consent'] }, ctx())
    expect(out.formHtml).toContain("show-if=\"getValue('consent') === 'yes'\"")
  })

  test('a consent choice applyConsent cannot resolve is a per-file BAD_CHOICES, not a crash', async () => {
    const buf = Buffer.from(await fixtureWorkbook())
    const e = await refusal(importWorkbook(buf, { consent: ['sex'] }, ctx()))
    expect(e).toBeInstanceOf(ConvertError)
    expect(e.code).toBe('BAD_CHOICES')
    expect(e.message).toMatch(/yes/)
  })

  test('langMode and language change the label markup and are echoed', async () => {
    const buf = await book(CLINIC)
    const tlang = await importWorkbook(buf, undefined, ctx())
    expect(tlang.formHtml).toContain('label="&lt;t-lang en&gt;Weight&lt;/t-lang&gt;&lt;t-lang fr&gt;Poids&lt;/t-lang&gt;"')
    expect(tlang.choicesApplied).toEqual({ consent: [], overrides: {}, grids: {}, langMode: 'tlang', language: null, title: null })

    const single = await importWorkbook(buf, { langMode: 'single', language: 'fr' }, ctx())
    expect(single.formHtml).toContain('label="Poids"')
    expect(single.formHtml).not.toContain('t-lang')
    expect(single.choicesApplied).toMatchObject({ langMode: 'single', language: 'fr' })
  })

  test('a language the group has no translation file for is reported missing (tlang only)', async () => {
    const buf = await book(CLINIC)
    expect((await importWorkbook(buf, undefined, ctx({ groupLanguages: ['en'] }))).missingLanguages).toEqual(['fr'])
    expect((await importWorkbook(buf, undefined, ctx({ groupLanguages: ['en', 'fr'] }))).missingLanguages).toEqual([])
    // Plain-text modes need no translation file.
    expect((await importWorkbook(buf, { langMode: 'all' }, ctx({ groupLanguages: ['en'] }))).missingLanguages).toEqual([])
  })

  test('a taken id gets a new planned id, and the root id is the planned id', async () => {
    const buf = await book(CLINIC)
    const free = await importWorkbook(buf, undefined, ctx())
    expect(free.wantedId).toBe('clinic_visit')
    expect(free.plannedId).toBe('clinic_visit')
    expect(rootId(free.formHtml)).toBe('clinic_visit')
    expect(free.title).toBe('Clinic visit')

    const taken = await importWorkbook(buf, undefined, ctx({ takenIds: new Set(['clinic_visit']) }))
    expect(taken.wantedId).toBe('clinic_visit')
    expect(taken.plannedId).not.toBe('clinic_visit')
    expect(taken.plannedId).toMatch(/^clinic_visit-[0-9a-z]{6}$/)
    expect(rootId(taken.formHtml)).toBe(taken.plannedId)
  })

  test.each([
    ['../x', 'x'],
    ['_users', 'users'],
    ['My form', 'my-form'],
    ['..', 'form'],
    ['%2F..%2F_all_docs', '2f-2f_all_docs'],
    ['!!!', 'form']
  ])('settings.form_id %j is normalised to %j', async (raw, want) => {
    const buf = await book({ ...CLINIC, settings: [['form_id'], [raw]] })
    const out = await importWorkbook(buf, undefined, ctx())
    expect(out.wantedId).toBe(want)
    expect(out.plannedId).toBe(want)
    expect(rootId(out.formHtml)).toBe(want)
  })

  test('id_string is read when form_id is absent', async () => {
    const buf = await book({ ...CLINIC, settings: [['id_string'], ['Survey Form']] })
    expect((await importWorkbook(buf, undefined, ctx())).wantedId).toBe('survey-form')
  })

  test('Review Focus 2: no survey sheet is NO_SURVEY; an .xls buffer is NOT_XLSX; a zip with a broken workbook part is UNREADABLE', async () => {
    const noSurvey = await book({ choices: [['list_name', 'name'], ['a', 'b']] })
    const e1 = await refusal(importWorkbook(noSurvey, undefined, ctx()))
    expect(e1).toBeInstanceOf(ConvertError)
    expect(e1.code).toBe('NO_SURVEY')

    const xls = Buffer.concat([Buffer.from('D0CF11E0A1B11AE1', 'hex'), Buffer.alloc(2048)])
    const e2 = await refusal(importWorkbook(xls, undefined, ctx()))
    expect(e2).toBeInstanceOf(GuardError)
    expect(e2.code).toBe('NOT_XLSX')

    const zip = new JSZip()
    zip.file('xl/workbook.xml', '<<<not xml')
    const e3 = await refusal(importWorkbook(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }), undefined, ctx()))
    expect(e3).toBeInstanceOf(ConvertError)
    expect(e3.code).toBe('UNREADABLE')
  })

  test('Review Focus 3: a formula label with a cached string and a rich-text label convert to their text', async () => {
    const wb = new ExcelJS.Workbook()
    const s = wb.addWorksheet('survey')
    s.addRow(['type', 'name', 'label'])
    s.addRow(['text', 'a', { formula: 'CONCAT("Cached ","label")', result: 'Cached label' }])
    s.addRow(['text', 'b', { richText: [{ text: 'Rich ' }, { font: { bold: true }, text: 'label' }] }])
    s.addRow(['text', 'c', { sharedFormula: 'C2' }])
    const out = await importWorkbook(Buffer.from(await wb.xlsx.writeBuffer()), undefined, ctx())
    expect(out.formHtml).toContain('name="a" type="text" label="Cached label"')
    expect(out.formHtml).toContain('name="b" type="text" label="Rich label"')
    expect(out.formHtml).not.toContain('[object Object]')
  })

  test('a small workbook handed over as a view into a larger buffer reads only its own bytes', async () => {
    // Node hands small Buffers out of a shared pool; buf.buffer is then the whole pool, here
    // with another workbook after this one.
    const buf = await book(CLINIC)
    expect(buf.length).toBeLessThan(8192)
    const neighbour = await book({ ...CLINIC, settings: [['form_id'], ['neighbour']] })
    const padded = Buffer.concat([Buffer.alloc(64, 7), buf, neighbour])
    const view = padded.subarray(64, 64 + buf.length)
    expect(view.buffer.byteLength).toBeGreaterThan(view.length)
    const out = await importWorkbook(view, undefined, ctx())
    expect(out.plannedId).toBe('clinic_visit')
  })

  test('an override whitelisted element is applied; the default element is offered in options', async () => {
    const buf = await book(CLINIC)
    const plain = await importWorkbook(buf, undefined, ctx())
    expect(plain.options.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({ name: 'fever', element: 'tangy-radio-buttons' })]))
    expect(plain.options.elements).toContain('tangy-select')

    const out = await importWorkbook(buf, { overrides: { fever: 'tangy-select' } }, ctx())
    expect(out.formHtml).toContain('<tangy-select name="fever"')
    expect(out.choicesApplied.overrides).toEqual({ fever: 'tangy-select' })
  })

  test('grid choices reach the grid element', async () => {
    const buf = Buffer.from(await fixtureWorkbook())
    const out = await importWorkbook(buf, {
      overrides: { reading_test: 'tangy-timed' },
      grids: { reading_test: { columns: 4, duration: 60, autoStop: 3, autoStopMode: 'first' } }
    }, ctx())
    expect(out.formHtml).toMatch(/<tangy-timed name="reading_test"[^>]* columns="4" auto-stop="3" auto-stop-mode="first" duration="60"/)
  })

  describe('choices are validated strictly (BAD_CHOICES)', () => {
    let buf
    beforeAll(async () => { buf = Buffer.from(await fixtureWorkbook()) })

    test.each([
      ['an override carrying an attribute', { overrides: { age: 'tangy-input on-change="x"' } }],
      ['an override that is not an editor element', { overrides: { age: 'script' } }],
      // tangy-form evaluates tangy-template content as a JS template literal; text() leaves ${ } and backticks.
      ['a tangy-template override', { overrides: { age: 'tangy-template' } }],
      ['an override for a row that does not exist', { overrides: { nobody: 'tangy-input' } }],
      ['a __proto__ override', JSON.parse('{"overrides":{"__proto__":"tangy-input"}}')],
      ['an unknown top-level key', { consent: [], extra: 1 }],
      ['choices that are an array', []],
      ['choices that are a string', 'consent'],
      ['consent that is not a list', { consent: 'consent' }],
      ['consent naming no survey row', { consent: ['nobody'] }],
      ['consent holding a non-string', { consent: [{}] }],
      ['an unknown langMode', { langMode: 'evil' }],
      ['a language that is not a code', { language: '<x>' }],
      ['a grid column count as a string', { grids: { reading_test: { columns: '4' } } }],
      ['a grid column count out of range', { grids: { reading_test: { columns: 13 } } }],
      ['a fractional duration', { grids: { reading_test: { duration: 1.5 } } }],
      ['an auto-stop over 99', { grids: { reading_test: { autoStop: 100 } } }],
      ['an unknown auto-stop mode', { grids: { reading_test: { autoStopMode: 'x" onclick="y' } } }],
      ['an unknown grid field', { grids: { reading_test: { colour: 'red' } } }],
      ['a grid that is not an object', { grids: { reading_test: 4 } }]
    ])('%s is refused', async (_, choices) => {
      const e = await refusal(importWorkbook(buf, choices, ctx()))
      expect(e).toBeInstanceOf(ConvertError)
      expect(e.code).toBe('BAD_CHOICES')
    })

    test('the admit case: every field at a legal value converts', async () => {
      const out = await importWorkbook(buf, {
        consent: ['consent'],
        overrides: { age: 'tangy-keyboard-input' },
        grids: { reading_test: { columns: 12, duration: 1, autoStop: 0, autoStopMode: 'consecutive' } },
        langMode: 'all',
        language: 'es_gt'
      }, ctx())
      expect(out.formHtml).toContain('<tangy-keyboard-input name="age"')
      expect(out.choicesApplied.langMode).toBe('all')
    })
  })

  test('a hostile workbook produces a form that passes inspect and carries no extra script', async () => {
    const P = `"'); alert(1); ('<script>alert(2)</script><img src=x onerror=alert(3)> on-change="evil()" \\'`
    const buf = await book({
      survey: [
        ['type', 'name', 'label::English (en)', 'label::Bad (en onclick=x)', 'hint', 'relevant', 'constraint', 'calculation', 'constraint_message'],
        ['begin_group', 'screen', P, P, '', '${a} > 1', '', '', ''],
        ['integer', 'a', P, P, P, '', '. != \'"); alert(4); //\'', '', P],
        ['text', `q"1');alert(5)//<script>`, P, P, P, '', '', '', ''],
        ['text', 'b', 'B', 'B', '', "${a} = '</script><script>alert(6)</script>'", '', '', ''],
        ['text', 'd', 'D', 'D', '', "${a} = 'x'); alert(7); ('", '', '', ''],
        ['calculate', 'c_ok', '', '', '', '', '', '${a} + 1', ''],
        ['calculate', 'c_bad', '', '', '', '', '', "concat('a'); alert(8); //', ${a})", ''],
        ['select_one l', 'sel', P, P, '', '', '', '', ''],
        ['end_group', '', '', '', '', '', '', '', '']
      ],
      choices: [['list_name', 'name', 'label'], ['l', 'one', P]],
      settings: [['form_id', 'form_title'], [P, P]]
    })
    const out = await importWorkbook(buf, undefined, ctx())
    const html = out.formHtml
    expect(() => inspect(html)).not.toThrow()
    expect(html).not.toMatch(/<script/i)
    expect(html).not.toMatch(/<img/i)

    const $ = cheerio.load(html, null, false)
    const LEGIT = new Set(['id', 'title', 'on-change', 'name', 'type', 'allowed-pattern', 'label', 'hint-text',
      'show-if', 'valid-if', 'error-text', 'hidden', 'value'])
    const attrs = []
    $('*').each((_, el) => { for (const [k, v] of Object.entries(el.attribs)) attrs.push([el.name, k, v]) })
    for (const [, name] of attrs) expect(LEGIT.has(name)).toBe(true)
    // No attribute value carries markup that a label's innerHTML would turn into elements.
    for (const [, , value] of attrs) expect(value).not.toMatch(/<(?!\/?t-lang\b)/)
    // Exactly the engine's own on-change: the form's screen gate and the one item with c_ok.
    const onChange = attrs.filter(([, k]) => k === 'on-change')
    expect(onChange.map(([el]) => el).sort()).toEqual(['tangy-form', 'tangy-form-item'])
    for (const [, , js] of onChange) expect(js).not.toMatch(/alert|evil/)
    expect($('tangy-form-item').attr('on-change')).toContain("if (inputs.c_ok) inputs.c_ok.value = parseInt(getValue('a'), 10) + 1")
    // Every script-bearing attribute holds only the payloads as quoted JS strings, never as code.
    for (const [, k, v] of attrs.filter(([, k]) => /-if$/.test(k))) {
      expect(v.replace(/'(?:[^'\\]|\\.)*'/g, "''")).not.toMatch(/alert|evil|<|;/)
      expect(k).toMatch(/^(show-if|valid-if)$/)
    }
    // The hostile name is dropped and named; the language code cannot become an attribute.
    expect($('[name^="q"]').length).toBe(0)
    expect(out.report).toEqual(expect.arrayContaining([expect.objectContaining({ row: 4, status: 'unconvertible' })]))
    for (const [, , value] of attrs) {
      for (const tag of value.match(/<t-lang[^>]*>/g) || []) expect(tag).toMatch(/^<t-lang [A-Za-z0-9_-]+>$/)
    }
    expect($('tangy-input[name="a"]').attr('label')).toContain('<t-lang enonclickx>')
    // The label text survives, as text.
    expect($('tangy-input[name="a"]').attr('hint-text')).toContain('&lt;script&gt;alert(2)&lt;/script&gt;')
    expect(out.plannedId).toMatch(/^[a-z0-9_-]+$/)
  })

  test('a __proto__ / constructor header pollutes nothing server-wide and the import is sane', async () => {
    const keys = Object.keys
    try {
      const out = await importWorkbook(await book({
        survey: [['type', 'name', 'label', '__proto__::Evil (polluted)', 'constructor::keys (x)'], ['select_one constructor', 'a', 'A', 'yes', 'gone']],
        choices: [['list_name', 'name', 'label', '__proto__::x (polluted2)'], ['constructor', 'one', 'One', 'yes2']],
        settings: [['form_id'], ['f']]
      }), undefined, ctx())
      expect(({}).polluted).toBeUndefined()
      expect(({}).polluted2).toBeUndefined()
      expect(Object.keys).toBe(keys)
      expect(out.plannedId).toBe('f')
      expect(out.formHtml).toContain('<option value="one">One</option>')
    } finally {
      delete Object.prototype.polluted
      delete Object.prototype.polluted2
      Object.keys = keys
    }
  })

  test.each([
    ['x" autofocus onfocus="alert(1)'],
    ['x"></option></select><form action="https://evil.example"><input name="pw"><button>Sign in</button></form><select><option value="']
  ])('a choice name %j that would leave the attribute in tangy-select is dropped and reported', async (name) => {
    const out = await importWorkbook(await book({
      survey: [['type', 'name', 'label', 'appearance'], ['select_one l', 'a', 'A', 'minimal']],
      choices: [['list_name', 'name', 'label'], ['l', name, 'Pick me'], ['l', 'نعم', 'Yes'], ['l', '1', 'One'], ['l', '99', 'R'], ['l', 'a.b', 'D']],
      settings: [['form_id'], ['f']]
    }), undefined, ctx())
    const $ = cheerio.load(out.formHtml, null, false)
    expect($('option').toArray().map((o) => o.attribs.value)).toEqual(['نعم', '1', '99', 'a.b'])
    expect(out.report).toEqual(expect.arrayContaining([expect.objectContaining({ row: 2, sheet: 'choices', status: 'unconvertible' })]))
    expect(out.formHtml).not.toMatch(/autofocus|evil\.example/)
  })

  test('unknownElements lists custom elements the group does not register', async () => {
    const out = await importWorkbook(await book(CLINIC), undefined, ctx())
    expect(out.unknownElements).toEqual([])
  })
})

describe('exportForm', () => {
  test('every produced cell is a string value, never a formula', async () => {
    const html = '<tangy-form id="f" title="=SUM(1)"><tangy-form-item id="i" title="+cmd">' +
      '<tangy-input name="a" label="=SUM(1)" hint-text="@x"></tangy-input>' +
      '<tangy-radio-buttons name="b" label="-1+1"><option value="=1">=HYPERLINK(&quot;x&quot;)</option></tangy-radio-buttons>' +
      '</tangy-form-item></tangy-form>'
    const { buffer, report } = await exportForm(html)
    expect(Array.isArray(report)).toBe(true)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buffer)
    let cells = 0
    let sawSum = false
    wb.eachSheet((sheet) => sheet.eachRow((row) => row.eachCell((cell) => {
      cells++
      expect(typeof cell.value).toBe('string')
      expect(cell.formula).toBeUndefined()
      expect(cell.type).toBe(ExcelJS.ValueType.String)
      if (cell.value === '=SUM(1)') sawSum = true
    })))
    expect(cells).toBeGreaterThan(5)
    expect(sawSum).toBe(true)
  })

  test('an invented authored form exports to a readable workbook', async () => {
    const { buffer } = await exportForm(LIBRARY_VISIT)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(buffer)
    expect(wb.worksheets.map((s) => s.name)).toEqual(['survey', 'choices', 'settings'])
  })

  test('html that is not a Tangerine form is UNREADABLE', async () => {
    const e = await refusal(exportForm('<div></div>'))
    expect(e).toBeInstanceOf(ConvertError)
    expect(e.code).toBe('UNREADABLE')
  })
})

describe('groupLanguages', () => {
  let dir
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'xlsform-langs-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  test('reads languageCode from the group client folder translations.json', () => {
    fs.writeFileSync(path.join(dir, 'translations.json'), JSON.stringify([
      { label: 'English', languageCode: 'en', languageDirection: 'ltr' },
      { label: 'Español (GT)', languageCode: 'es_gt', languageDirection: 'ltr' },
      { label: 'broken' }
    ]))
    expect(groupLanguages(dir)).toEqual(['en', 'es_gt'])
  })

  test('a missing or unreadable file means English only, the client default', () => {
    expect(groupLanguages(dir)).toEqual(['en'])
    fs.writeFileSync(path.join(dir, 'translations.json'), '{not json')
    expect(groupLanguages(dir)).toEqual(['en'])
    fs.writeFileSync(path.join(dir, 'translations.json'), '{"a":1}')
    expect(groupLanguages(dir)).toEqual(['en'])
  })
})

// importWorkbook names the form with the title the person sets.
describe('importWorkbook: the form title', () => {
  const NO_TITLE = { ...CLINIC, settings: [['version'], ['1']] }

  it('a chosen title names the form, in forms.json and in form.html', async () => {
    const out = await importWorkbook(await book(NO_TITLE), { title: 'Example EGMA' }, ctx({ fileName: 'aJWt.xlsx' }))
    expect(out.title).toBe('Example EGMA')
    expect(out.formTitle).toBe('Example EGMA')
    expect(cheerio.load(out.formHtml, null, false)('tangy-form').attr('title')).toBe('Example EGMA')
    expect(out.wantedId).toBe('example-egma')
    expect(out.choicesApplied.title).toBe('Example EGMA')
  })

  it('without one, a workbook with no title takes the file name, not converted_form', async () => {
    const out = await importWorkbook(await book(NO_TITLE), undefined, ctx({ fileName: 'EGMA grade 2.xlsx' }))
    expect(out.formTitle).toBe('EGMA grade 2')
    expect(out.wantedId).toBe('egma-grade-2')
  })

  it('the workbook title still wins over the file name', async () => {
    const out = await importWorkbook(await book(CLINIC), undefined, ctx({ fileName: 'x.xlsx' }))
    expect(out.formTitle).toBe('Clinic visit')
    expect(out.wantedId).toBe('clinic_visit')
  })

  it('a chosen title is markup-free in forms.json', async () => {
    const out = await importWorkbook(await book(NO_TITLE), { title: '<b>Hi</b>' }, ctx())
    expect(out.title).toBe('&lt;b&gt;Hi&lt;/b&gt;')
  })

  it('refuses a title that is not text, is blank, or is over 200 characters', async () => {
    for (const title of [7, '   ', 'x'.repeat(201)]) {
      const e = await refusal(importWorkbook(await book(NO_TITLE), { title }, ctx()))
      expect(e).toBeInstanceOf(ConvertError)
      expect(e.code).toBe('BAD_CHOICES')
    }
  })
})
