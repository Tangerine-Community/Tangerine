/**
 * `ui/app.js`, the XLSForm editor screen: every renderer escapes workbook/server text (dry-run formHtml is the
 * exception; none emits it). Same harness as form-sharing/ui-app.spec.js: no jsdom, a `vm` context with stubbed globals.
 */
const fs = require('fs')
const path = require('path')
const vm = require('vm')

const SOURCE = fs.readFileSync(path.join(__dirname, 'ui', 'app.js'), 'utf8')
const HELPERS = fs.readFileSync(path.join(__dirname, '..', '..', 'util', 'module-ui-helpers.js'), 'utf8')
function load () {
  const sandbox = { customElements: { define () {} }, HTMLElement: class {} }
  vm.runInNewContext(HELPERS, sandbox)
  sandbox.module = { exports: {} }
  vm.runInNewContext(SOURCE, sandbox)
  return sandbox.module.exports
}
const ui = load()

const EVIL = '<img src=x onerror="alert(1)">'
const noRawTag = (html) => expect(html).not.toMatch(/<img|onerror="/)

const OPTIONS = {
  elements: ['tangy-input', 'tangy-radio-buttons', 'tangy-consent', 'tangy-timed', 'tangy-untimed-grid'],
  gridElements: ['tangy-timed', 'tangy-untimed-grid'],
  gridFields: ['columns', 'duration', 'autoStop', 'autoStopMode'],
  langModes: [{ id: 'tlang', label: 'Tangerine translation elements', hint: 'One &lt;t-lang&gt; per language' }, { id: 'single', label: 'One language', hint: EVIL }],
  languages: ['en', EVIL],
  rows: [
    { row: 2, name: 'pet_name', type: 'text', element: 'tangy-input' },
    { row: 3, name: 'letters', type: 'select_multiple abc', element: 'tangy-checkboxes' }
  ]
}

const DRY_RUN_OK = {
  file: `Village ${EVIL}.xlsx`,
  ok: true,
  wantedId: 'pet-survey',
  plannedId: 'pet-survey-x1',
  title: `Pets ${EVIL}`,
  formHtml: '<tangy-form id="pet-survey-x1"><tangy-form-item id="i1"></tangy-form-item></tangy-form>' + EVIL,
  report: [
    { row: 4, name: `q_${EVIL}`, type: 'note', status: 'approximated', reason: `label ${EVIL}` },
    { row: 5, name: 'skip', status: 'logic-dropped', reason: EVIL }
  ],
  suggestions: [
    { row: 6, name: 'consent', current: 'tangy-radio-buttons', suggest: 'tangy-consent', reason: EVIL, warning: EVIL },
    { row: 3, name: 'letters', current: 'tangy-checkboxes', options: ['tangy-timed', 'tangy-untimed-grid'], reason: EVIL }
  ],
  options: OPTIONS,
  missingLanguages: [EVIL],
  unknownElements: [EVIL],
  choicesApplied: { consent: [], overrides: {}, grids: {}, langMode: 'tlang', language: null }
}

describe('xlsform ui: permissions hide what the caller cannot do', () => {
  it('export only: an Export tab and no Import button', () => {
    const html = ui.renderTabs({ importExport: true, manageForms: false })
    expect(html).toMatch(/data-tab="export"/)
    expect(html).not.toMatch(/data-tab="import"/)
  })

  it('import and export: both tabs (the admit case)', () => {
    const html = ui.renderTabs({ importExport: true, manageForms: true })
    expect(html).toMatch(/data-tab="export"/)
    expect(html).toMatch(/data-tab="import"/)
  })

  it('manage forms alone is not import: neither tab', () => {
    const html = ui.renderTabs({ importExport: false, manageForms: true })
    expect(html).not.toMatch(/data-tab=/)
  })
})

describe('xlsform ui: every server and workbook string is escaped', () => {
  it('a label in a report row renders as text', () => {
    const html = ui.renderReport(DRY_RUN_OK.report)
    noRawTag(html)
    expect(html).toContain('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;')
    expect(html).toContain('approximated')
  })

  it('a dry-run file result escapes file name, title, ids, suggestions, languages, elements and options', () => {
    const html = ui.renderFileResult(DRY_RUN_OK, 0, {}, OPTIONS)
    noRawTag(html)
    expect(html).toContain('pet-survey-x1')
    expect(html).toContain('Village &lt;img')
  })

  it('the renderer never emits the formHtml: only the preview container receives it', () => {
    const html = ui.renderFileResult(DRY_RUN_OK, 0, {}, OPTIONS)
    expect(html).not.toContain('<tangy-form id="pet-survey-x1">')
    expect(html).toMatch(/data-preview="0"/)
  })

  it('a refused file shows its message as text', () => {
    const html = ui.renderFileResult({ file: EVIL, ok: false, code: 'NOT_XLSX', message: EVIL }, 0, {}, null)
    noRawTag(html)
  })

  it('the export check and the export list escape titles and ids', () => {
    noRawTag(ui.renderExportReport({ forms: [{ id: 'f1', title: EVIL, report: DRY_RUN_OK.report }] }))
    const list = ui.renderFormList([{ id: `a"${EVIL}`, title: EVIL, platform: true }], [])
    noRawTag(list)
    expect(list).toContain('platform form')
  })

  it('import results escape the written id and refusals', () => {
    const html = ui.renderImportResults({ results: [{ file: EVIL, ok: true, writtenId: EVIL }, { file: 'b.xlsx', ok: false, message: EVIL }] })
    noRawTag(html)
    expect(html).toContain('unlisted. Open it in the form editor to review and list it.')
  })
})

describe('xlsform ui: Download and Import wait for a check of the current selection', () => {
  it('Download is disabled with no check, enabled once the check matches, disabled after the selection changes', () => {
    const can = { importExport: true, manageForms: false }
    const key = ui.exportKey(['b', 'a'])
    expect(ui.renderActions('export', can, ui.isReady(null, key))).toMatch(/data-download[^>]*disabled/)
    const checked = { key, forms: [] }
    expect(ui.isReady(checked, key)).toBe(true)
    expect(ui.renderActions('export', can, true)).not.toMatch(/data-download[^>]*disabled/)
    expect(ui.isReady(checked, ui.exportKey(['a']))).toBe(false)
  })

  it('export selection order does not make a new key', () => {
    expect(ui.exportKey(['b', 'a'])).toBe(ui.exportKey(['a', 'b']))
  })

  it('changing a choice marks the import result stale', () => {
    const files = [{ name: 'a.xlsx', size: 10, lastModified: 1 }]
    const choices = [{}]
    const checked = { key: ui.importKey(files, choices) }
    expect(ui.isReady(checked, ui.importKey(files, choices))).toBe(true)
    const changed = ui.applyChoice(choices, 0, { choice: 'langMode' }, 'single', OPTIONS)
    expect(ui.isReady(checked, ui.importKey(files, changed))).toBe(false)
    expect(ui.renderActions('import', { importExport: true, manageForms: true }, false)).toMatch(/data-import[^>]*disabled/)
  })

  it('a check of other files is not a check of these', () => {
    const choices = [{}]
    const checked = { key: ui.importKey([{ name: 'a.xlsx', size: 10, lastModified: 1 }], choices) }
    expect(ui.isReady(checked, ui.importKey([{ name: 'a.xlsx', size: 11, lastModified: 1 }], choices))).toBe(false)
  })
})

describe('xlsform ui: choices build the server schema', () => {
  const at = (choices) => choices[0]
  it('consent is a list of names, toggled', () => {
    let c = ui.applyChoice([{}], 0, { choice: 'consent', name: 'consent' }, true, OPTIONS)
    expect(at(c).consent).toEqual(['consent'])
    c = ui.applyChoice(c, 0, { choice: 'consent', name: 'consent' }, false, OPTIONS)
    expect(at(c).consent).toBeUndefined()
  })

  it('an override back to the default element is removed', () => {
    let c = ui.applyChoice([{}], 0, { choice: 'override', name: 'letters' }, 'tangy-timed', OPTIONS)
    expect(at(c).overrides).toEqual({ letters: 'tangy-timed' })
    c = ui.applyChoice(c, 0, { choice: 'override', name: 'letters' }, 'tangy-checkboxes', OPTIONS)
    expect(at(c).overrides).toBeUndefined()
  })

  it('grid numbers are integers; a blank field is removed', () => {
    let c = ui.applyChoice([{}], 0, { choice: 'grid', name: 'letters', field: 'columns' }, '4', OPTIONS)
    expect(at(c).grids).toEqual({ letters: { columns: 4 } })
    c = ui.applyChoice(c, 0, { choice: 'grid', name: 'letters', field: 'columns' }, '', OPTIONS)
    expect(at(c).grids).toBeUndefined()
  })

  it('does not change the choices it was given', () => {
    const before = [{ langMode: 'tlang' }]
    ui.applyChoice(before, 0, { choice: 'langMode' }, 'all', OPTIONS)
    expect(before).toEqual([{ langMode: 'tlang' }])
  })
})

describe('xlsform ui: a check answering after an import does not re-enable Import', () => {
  // The element itself, with the DOM and fetch stubbed: each json() call waits until the test answers it.
  function element () {
    const sandbox = { HTMLElement: class {}, confirm: () => true, FormData: class { append () {} } }
    sandbox.customElements = { define (name, cls) { sandbox.App = cls } }
    vm.runInNewContext(HELPERS, sandbox)
    vm.runInNewContext(SOURCE, sandbox)
    const app = new sandbox.App()
    const box = () => ({ innerHTML: '', textContent: '', querySelector: () => null })
    const slots = {}
    app.slot = (name) => (slots[name] = slots[name] || box())
    app.can = { importExport: true, manageForms: true }
    app.files = [{ name: 'a.xlsx', size: 10, lastModified: 1 }]
    app.choices = [{}]
    app.lastGood = []
    app.importChecked = null
    const pending = []
    app.json = (method, url) => new Promise(resolve => pending.push({ method, url, resolve }))
    return { app, pending, ready: () => ui.isReady(app.importChecked, app.importKey()) }
  }
  const CHECKED = { results: [{ file: 'a.xlsx', ok: false, code: 'NO_SURVEY', message: 'no survey' }] }
  const settle = () => new Promise(resolve => setImmediate(resolve))

  it('two overlapping checks, Import pressed between their answers: Import stays disabled', async () => {
    const { app, pending, ready } = element()
    const first = app.checkImport()
    const second = app.checkImport()
    pending[0].resolve(CHECKED)
    await first
    expect(ready()).toBe(true)
    const imported = app.doImport()
    expect(pending[2]).toMatchObject({ method: 'POST', url: '/import' })
    pending[1].resolve(CHECKED)
    await second
    expect(ready()).toBe(false)
    pending[2].resolve({ results: [] })
    await imported
    await settle()
    expect(ready()).toBe(false)
  })

  it('the admit case: a check started after an import answers and enables Import again', async () => {
    const { app, pending, ready } = element()
    const first = app.checkImport()
    pending[0].resolve(CHECKED)
    await first
    const imported = app.doImport()
    pending[1].resolve({ results: [] })
    await imported
    const again = app.checkImport()
    pending[2].resolve(CHECKED)
    await again
    expect(ready()).toBe(true)
  })
})

describe('xlsform ui: the form title can be set before import', () => {
  it('a checked file shows a Title box holding the title the form will get, escaped', () => {
    const html = ui.renderFileResult({ ...DRY_RUN_OK, formTitle: 'EGMA <b>2</b>' }, 0, {}, OPTIONS)
    expect(html).toMatch(/<input type="text"[^>]*data-file="0" data-choice="title"[^>]*value="EGMA &lt;b&gt;2&lt;\/b&gt;"/)
  })

  it('the box shows the title the person typed over the one the workbook gave', () => {
    const html = ui.renderFileResult({ ...DRY_RUN_OK, formTitle: 'converted' }, 0, { title: 'Mine' }, OPTIONS)
    expect(html).toMatch(/data-choice="title"[^>]*value="Mine"/)
  })

  it('a typed title is trimmed into the choices; a blank one is removed', () => {
    let c = ui.applyChoice([{}], 0, { choice: 'title' }, '  Example EGMA ', OPTIONS)
    expect(c[0].title).toBe('Example EGMA')
    c = ui.applyChoice(c, 0, { choice: 'title' }, '   ', OPTIONS)
    expect(c[0].title).toBeUndefined()
  })
})
