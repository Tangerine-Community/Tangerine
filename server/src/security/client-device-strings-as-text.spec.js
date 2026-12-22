/**
 * Strings a device writes reach other tablets through sync, so case-management screens must not bind them with `unsanitizeHtml`.
 * Titles go through the `cleanTitleHtml` pipe (`shared/html/clean-title-html.js` allow-list: t-lang and inline tags kept, the rest text).
 * The sanitizer runs here under happy-dom; template checks read source text (Karma cannot).
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const APP = path.join(__dirname, '..', '..', '..', 'client', 'src', 'app')
const MODULE = path.join(__dirname, '..', '..', '..', 'shared', 'html', 'clean-title-html.js')

const KEEPS = [
    ['plain text', 'Classroom observation', 'Classroom observation'],
    ['t-lang per language', '<t-lang en>Hello</t-lang><t-lang fr>Bonjour</t-lang>', '<t-lang en="">Hello</t-lang><t-lang fr="">Bonjour</t-lang>'],
    ['a regional language code', '<t-lang es_gt>Hola</t-lang>', '<t-lang es_gt="">Hola</t-lang>'],
    ['basic formatting', '<b>Bold</b> <i>it</i><br><em>e</em> <strong>s</strong>', '<b>Bold</b> <i>it</i><br><em>e</em> <strong>s</strong>'],
    ['a span, without its attributes', '<span class="x" style="color:red">a</span>', '<span>a</span>'],
    ['formatting inside t-lang', '<t-lang en><b>Hi</b></t-lang>', '<t-lang en=""><b>Hi</b></t-lang>'],
    ['null as empty', null, ''],
    ['undefined as empty', undefined, '']
]
const DROPS = [
  ['<img src=x onerror=alert(1)>'],
    ['<script>alert(1)</script>'],
    ['<svg onload=alert(1)><circle/></svg>'],
    ['<iframe src="javascript:alert(1)"></iframe>'],
    ['<b onclick="alert(1)">x</b>'],
    ['<t-lang en onmouseover="alert(1)">x</t-lang>'],
    ['<a href="javascript:alert(1)">x</a>'],
    ['<span style="background:url(javascript:alert(1))">x</span>'],
    ['<math><mtext><img src=x onerror=alert(1)></mtext></math>'],
    ['<div><object data="x"></object><embed src="x"></div>'],
    ['<a href="javascript:alert(1)">Visit</a>']
]

// happy-dom and jsdom are ESM-only under jest's transform, but load fine in plain node: run every
// input through the real module in one child process.
let cleaned
beforeAll(() => {
  const inputs = [...KEEPS.map(k => k[1]), ...DROPS.map(d => d[0])]
  const script = `const { Window } = require('happy-dom')
    const { cleanTitleHtml } = require(process.argv[1])
    const doc = new Window().document
    const inputs = JSON.parse(process.argv[2])
    process.stdout.write(JSON.stringify(inputs.map(i => cleanTitleHtml(i === null ? undefined : i, doc))))`
  const out = JSON.parse(execFileSync(process.execPath, ['-e', script, MODULE, JSON.stringify(inputs)], { cwd: path.join(__dirname, '..', '..') }))
  cleaned = new Map(inputs.map((input, i) => [input, out[i]]))
})
const clean = (html) => cleaned.get(html === undefined ? null : html)

describe('cleanTitleHtml keeps what titles legitimately carry', () => {
  it.each(KEEPS)('keeps %s', (_label, input, expected) => {
    expect(clean(input)).toBe(expected)
  })
})

describe('cleanTitleHtml drops anything that can run', () => {
  it.each(DROPS)('%s', (input) => {
    const out = clean(input)
    expect(out).not.toMatch(/<(script|img|svg|iframe|object|embed|math|a)\b/i)
    expect(out).not.toMatch(/\son\w+=|javascript:|style=/i)
  })
  it('keeps the text of an unknown wrapper', () => {
    expect(clean('<a href="javascript:alert(1)">Visit</a>')).toBe('Visit')
  })
})

describe.each([
  ['case-management/form-list/form-list.component.html', 'form.title'],
  ['case-management/form-records/form-records.component.html', 'item.title'],
  ['case-management/observations-by-location/observations-by-location.component.html', 'observation.formTitle'],
  ['case-management/schools-visited/schools-visited.component.html', 'location.location']
])('%s renders %s through cleanTitleHtml (audit run-3 #34)', (file, expr) => {
  const src = () => fs.readFileSync(path.join(APP, file), 'utf8')
  const e = expr.replace('.', '\\.')
  it('never through unsanitizeHtml', () => {
    expect(src()).not.toMatch(new RegExp(`${e}\\s*\\|\\s*unsanitizeHtml`))
  })
  it('through cleanTitleHtml', () => {
    expect(src()).toMatch(new RegExp(`innerHTML\\]="\\s*${e}\\s*\\|\\s*cleanTitleHtml\\s*"`))
  })
})

describe('the pipe is available to those screens', () => {
  it('is declared and exported by SharedModule', () => {
    const shared = fs.readFileSync(path.join(APP, 'shared', 'shared.module.ts'), 'utf8')
    expect(shared.match(/CleanTitleHtmlPipe/g) || []).toHaveLength(3)
  })
})
