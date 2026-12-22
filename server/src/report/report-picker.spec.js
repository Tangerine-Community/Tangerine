/**
 * The default group's report card picker (content-sets/default/client/report-picker.js): year, month and
 * form cards that write the hidden tangy-selects the report reads. Runs the real file under happy-dom in a
 * child node (ESM-only under jest) and reports what reached the DOM and the inputs.
 */
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.join(__dirname, '..', '..', '..')
const FILE = path.join(ROOT, 'content-sets', 'default', 'client', 'report-picker.js')

const script = `
const { Window } = require('happy-dom')
const vm = require('vm')
const fs = require('fs')
const opts = JSON.parse(process.argv[2])
const win = new Window()
globalThis.window = win
globalThis.document = win.document
globalThis.Event = win.Event
const width = opts.width || (opts.wide ? 1280 : 390)
win.matchMedia = q => ({
  matches: (q.match(/min-width: *([0-9]+)/g) || []).every(m => width >= +m.match(/[0-9]+/)[0]) &&
    (q.match(/max-width: *([0-9]+)/g) || []).every(m => width <= +m.match(/[0-9]+/)[0]),
  addListener () {}, removeListener () {}
})
globalThis.matchMedia = win.matchMedia
vm.runInThisContext(fs.readFileSync(process.argv[1], 'utf8'))
const doc = win.document
const mount = doc.createElement('div')
const dashboard = doc.createElement('div')
doc.body.appendChild(mount)
doc.body.appendChild(dashboard)
const changes = { year: 0, month: 0, form: 0 }
const inputs = {}
for (const name of ['year', 'month', 'form']) {
  inputs[name] = doc.createElement('tangy-select')
  inputs[name].addEventListener('change', () => { changes[name]++ })
}
const picker = window.TangerineReportPicker.render({ mount, dashboard, inputs, now: new Date(...opts.now) })
const tap = (sel, text) => Array.from(mount.querySelectorAll(sel + ' button')).find(b => b.textContent.indexOf(text) === 0).click()
for (const [kind, value] of opts.actions || []) {
  if (kind === 'forms') picker.setForms(value)
  if (kind === 'year') tap('.trp-years', value)
  if (kind === 'month') tap('.trp-months', value)
  if (kind === 'open') mount.querySelector('details.trp-forms').setAttribute('open', '')
  if (kind === 'pick') tap('.trp-forms', value)
}
const buttons = sel => Array.from(mount.querySelectorAll(sel + ' button'))
const details = mount.querySelector('details.trp-forms')
process.stdout.write(JSON.stringify({
  years: buttons('.trp-years').map(b => b.textContent),
  pressedYears: buttons('.trp-years').map(b => b.getAttribute('aria-pressed')),
  disabledMonths: buttons('.trp-months').filter(b => b.disabled).map(b => b.textContent),
  pressedMonth: buttons('.trp-months').filter(b => b.getAttribute('aria-pressed') === 'true').map(b => b.textContent),
  forms: buttons('.trp-forms').map(b => b.textContent),
  boldInForms: mount.querySelectorAll('.trp-forms b').length,
  values: { year: inputs.year.value, month: inputs.month.value, form: inputs.form.value },
  changes,
  holdsDashboard: mount.contains(dashboard),
  detailsOpen: details ? details.hasAttribute('open') : null,
  formsInTop: !!mount.querySelector('.trp-top > details.trp-forms'),
  css: doc.getElementById('trp-styles').textContent
}))
`

const run = (opts) => JSON.parse(execFileSync(process.execPath, ['-e', script, FILE, JSON.stringify(opts)], { cwd: path.join(ROOT, 'server') }))
const DEC_21 = [2026, 11, 21]
const MAY_3 = [2026, 4, 3]

describe('report-picker.js', () => {
  it('renders 3 year cards, newest last, current year pressed', () => {
    const out = run({ now: DEC_21, wide: true })
    expect(out.years.map(t => t.slice(0, 4))).toEqual(['2024', '2025', '2026'])
    expect(out.pressedYears).toEqual(['false', 'false', 'true'])
    expect(out.years[2]).toContain('Current year')
  })

  it('preselects the current month and writes the hidden selects', () => {
    const out = run({ now: DEC_21, wide: true })
    expect(out.values.year).toBe('2026')
    expect(out.values.month).toBe('Dec')
    expect(out.pressedMonth).toEqual(['Dec'])
    expect(out.changes.year).toBeGreaterThan(0)
    expect(out.changes.month).toBeGreaterThan(0)
  })

  it('disables future months in the current year', () => {
    const out = run({ now: MAY_3, wide: true })
    expect(out.disabledMonths).toEqual(['Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'])
    expect(out.pressedMonth).toEqual(['May'])
  })

  it('admits every month in a past year', () => {
    const out = run({ now: MAY_3, wide: true, actions: [['year', '2025'], ['month', 'Dec']] })
    expect(out.disabledMonths).toEqual([])
    expect(out.values).toMatchObject({ year: '2025', month: 'Dec' })
  })

  it('clamps the month when switching back to the current year', () => {
    const out = run({ now: MAY_3, wide: true, actions: [['year', '2025'], ['month', 'Dec'], ['year', '2026']] })
    expect(out.values).toMatchObject({ year: '2026', month: 'May' })
    expect(out.pressedMonth).toEqual(['May'])
  })

  it('setForms fills the list, preselects the first and shows titles as text', () => {
    const out = run({ now: DEC_21, wide: true, actions: [['forms', [{ id: 'a', title: 'A' }, { id: 'b', title: '<b>B</b>' }]]] })
    expect(out.forms).toEqual(['A', '<b>B</b>'])
    expect(out.boldInForms).toBe(0)
    expect(out.values.form).toBe('a')
    expect(out.changes.form).toBe(1)
  })

  it('leaves out unlisted, archived and platform forms', () => {
    const out = run({ now: DEC_21, wide: true, actions: [['forms', [
      { id: 'about', title: 'About' }, { id: 'user-profile', title: 'Profile' }, { id: 'reports', title: 'Reports' },
      { id: 'u', title: 'Unlisted', listed: false }, { id: 'old', title: 'Old', archived: true },
      { id: 'a', title: 'A' }, { id: 'b', title: 'B', listed: true }
    ]]] })
    expect(out.forms).toEqual(['A', 'B'])
    expect(out.values.form).toBe('a')
  })

  it('on a wide screen puts the years beside Jan-Jun and the form card beside Jul-Dec, and wraps long titles', () => {
    const { css, formsInTop } = run({ now: DEC_21, wide: true })
    expect(formsInTop).toBe(true)
    expect(css).toContain('.trp-top{display:grid;grid-template-columns:var(--trp-side) repeat(6,minmax(0,1fr));')
    expect(css).toContain('.trp-month:nth-child(-n+6){grid-row:2;}')
    expect(css).toContain('.trp-month:nth-child(n+7){grid-row:3;}')
    expect(css).toContain('.trp-forms{grid-column:1;grid-row:3;')
    expect(css).toMatch(/\.trp-form\{[^}]*overflow-wrap:anywhere/)
  })

  it('makes the form list a scrolling overlay only while it is open', () => {
    const { css } = run({ now: DEC_21, wide: true })
    expect(css).toContain('.trp-forms[open]>.trp-list{position:absolute;')
    expect(css).not.toMatch(/\.trp-forms>\.trp-list\{[^}]*overflow/)
  })

  it('moves the dashboard into its layout', () => {
    expect(run({ now: DEC_21, wide: true }).holdsDashboard).toBe(true)
  })

  it('folds the form list on a phone and a wide screen, and keeps it open in portrait', () => {
    expect(run({ now: DEC_21, width: 390 }).detailsOpen).toBe(false)
    expect(run({ now: DEC_21, width: 800 }).detailsOpen).toBe(true)
    expect(run({ now: DEC_21, width: 1280 }).detailsOpen).toBe(false)
  })

  it('folds the form list again after a form is picked, except in portrait', () => {
    const forms = [['forms', [{ id: 'a', title: 'A' }, { id: 'b', title: 'B' }]], ['open'], ['pick', 'B']]
    const wide = run({ now: DEC_21, width: 1280, actions: forms })
    expect(wide).toMatchObject({ detailsOpen: false, values: { form: 'b' } })
    expect(run({ now: DEC_21, width: 800, actions: forms }).detailsOpen).toBe(true)
  })
})
