/**
 * Editor print screens render an inert copy of a form.html (no hooks, show-if/skip-if or scripts run); Form as Table reads hooks as text.
 * jsdom is ESM and cannot load under jest, so the helper runs in a plain node child process and reports JSON.
 */
const { spawnSync } = require('child_process')
const path = require('path')

const HELPER = path.join(__dirname, '..', '..', 'editor', 'src', 'app', 'groups', 'print-form-inert.ts')

const FORM = `<tangy-form id="f" on-open="alert(1)" on-submit="s()" on-resubmit="" title="T">
  <tangy-form-item id="item1" title="One" on-open="o1()" on-change="c1()">
    <template>
      <tangy-input name="a" label="A" show-if="getValue('x')" valid-if="1" onclick="h()"></tangy-input>
      <tangy-untimed-grid name="g" columns="2" skip-if="1"><option value="1">fa</option><option value="2">je</option></tangy-untimed-grid>
      <script>window.ran = true</script>
      <img src="x" onerror="e()">
      <tangy-box name="intro"><p>Read this aloud.</p></tangy-box>
      <tangy-input name="b" label="B" required pattern="[0-9]+" on-change="&lt;img src=x onerror=boom()&gt;"></tangy-input>
    </template>
  </tangy-form-item>
</tangy-form>`

const CHILD = `
const fs = require('fs'), ts = require('typescript'), { JSDOM } = require('jsdom')
const [helperPath, form] = JSON.parse(process.argv[1])
const js = ts.transpileModule(fs.readFileSync(helperPath, 'utf8'), { compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText
const mod = { exports: {} }
new Function('module', 'exports', 'require', js)(mod, mod.exports, require)
const { inertFormHtml, formHooks, paperFormHtml } = mod.exports
const parser = new (new JSDOM('').window.DOMParser)()
const doc = parser.parseFromString(inertFormHtml(form, parser), 'text/html')
const els = []
const walk = root => root.querySelectorAll('*').forEach(el => { els.push(el); if (el.tagName === 'TEMPLATE') walk(el.content) })
walk(doc)
const inner = doc.querySelector('tangy-form-item template').content
process.stdout.write(JSON.stringify({
  attributes: els.flatMap(el => Array.from(el.attributes).map(a => a.name)),
  tags: els.map(el => el.tagName),
  formTitle: doc.querySelector('tangy-form').getAttribute('title'),
  itemTitle: doc.querySelector('tangy-form-item').getAttribute('title'),
  inputLabel: inner.querySelector('tangy-input').getAttribute('label'),
  gridOptions: Array.from(inner.querySelectorAll('tangy-untimed-grid option')).map(o => o.textContent),
  hooks: formHooks(form, parser),
  paper: (() => {
    const html = paperFormHtml(form, parser)
    const pdoc = parser.parseFromString(html, 'text/html')
    const pels = []
    const pwalk = root => root.querySelectorAll('*').forEach(el => { pels.push(el); if (el.tagName === 'TEMPLATE') pwalk(el.content) })
    pwalk(pdoc)
    const notes = pels.filter(el => el.classList.contains('tangy-print-logic'))
    return {
      html,
      attributes: pels.flatMap(el => Array.from(el.attributes).map(a => a.name)),
      tags: pels.map(el => el.tagName),
      notes: notes.map(n => n.textContent.replace(/\\s+/g, ' ').trim()),
      noteChildTags: notes.flatMap(n => Array.from(n.querySelectorAll('*')).map(c => c.tagName)),
      afterInput: (() => { const t = pdoc.querySelector('tangy-form-item template').content.querySelector('tangy-input'); return t.nextElementSibling && t.nextElementSibling.className })(),
    }
  })(),
}))
`

const run = () => {
  const r = spawnSync(process.execPath, ['-e', CHILD, JSON.stringify([HELPER, FORM])], { cwd: path.join(__dirname, '..'), encoding: 'utf8' })
  if (r.status !== 0) throw new Error(r.stderr)
  return JSON.parse(r.stdout)
}

describe('print screens render an inert form', () => {
  const seen = run()

  it('drops every on-* and on* handler attribute, including inside item templates', () => {
    expect(seen.attributes.filter(n => /^on/.test(n))).toEqual([])
  })

  it('drops every *-if expression', () => {
    expect(seen.attributes.filter(n => /-if$/.test(n))).toEqual([])
  })

  it('drops <script> elements', () => {
    expect(seen.tags).not.toContain('SCRIPT')
  })

  it('keeps the form, items, inputs and grid options that the screens print', () => {
    expect(seen.formTitle).toBe('T')
    expect(seen.itemTitle).toBe('One')
    expect(seen.inputLabel).toBe('A')
    expect(seen.gridOptions).toEqual(['fa', 'je'])
  })

  it('reads form and section hooks as text from the original markup', () => {
    expect(seen.hooks).toEqual({
      form: { onSubmit: 's()', onReSubmit: '', onChange: null, onOpen: 'alert(1)' },
      sections: [{ sectionId: 'item1', onSubmit: null, onReSubmit: null, onChange: 'c1()', onOpen: 'o1()' }]
    })
  })
})

describe('Print Content renders a paper copy with the logic written out', () => {
  const { paper } = run()

  it('runs nothing: no handler, no *-if, no script, no editor Insert Here', () => {
    expect(paper.attributes.filter(n => /^on/.test(n) || /-if$/.test(n))).toEqual([])
    expect(paper.tags).not.toContain('SCRIPT')
    expect(paper.html).not.toMatch(/insert here/i)
  })

  it('a question box keeps the metadata the old print listed: variable name, settings, options', () => {
    expect(paper.notes).toEqual(expect.arrayContaining([
      expect.stringMatching(/^Variable name: a\s*label A.*show-if/),
      expect.stringMatching(/^Variable name: g\s*columns 2.*options 1 = fa, 2 = je/),
    ]))
  })

  it('a tangy-box renders its content and still shows its variable name', () => {
    expect(paper.html).toMatch(/Read this aloud\./)
    expect(paper.notes).toContain('Variable name: intro')
  })

  it('an empty hook is left out rather than printed as a blank row', () => {
    expect(paper.notes.join(' ')).not.toMatch(/on-resubmit/)
  })

  it('writes form, section and question logic out as text', () => {
    expect(paper.notes).toEqual(expect.arrayContaining([
      expect.stringMatching(/on-open\s*alert\(1\).*on-submit\s*s\(\)/),
      expect.stringMatching(/on-open\s*o1\(\).*on-change\s*c1\(\)/),
      expect.stringMatching(/show-if\s*getValue\('x'\).*valid-if\s*1/),
      expect.stringMatching(/skip-if\s*1/),
      expect.stringMatching(/required.*pattern\s*\[0-9\]\+.*on-change\s*<img src=x onerror=boom\(\)>/),
    ]))
  })

  it('puts a question note right after its question', () => {
    expect(paper.afterInput).toBe('tangy-print-logic')
  })

  it('logic text stays text: a note never contains an element built from form code', () => {
    expect(paper.noteChildTags).not.toContain('IMG')
  })
})
