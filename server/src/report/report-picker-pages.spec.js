/**
 * The default tablet report and editor dashboard use the card picker in report-picker.js: their year,
 * month and form tangy-selects are hidden and the picker is rendered and fed the form list.
 */
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..', '..')
const PAGES = [
  ['tablet report', 'content-sets/default/client/reports/form.html', './assets/report-picker.js'],
  ['editor dashboard', 'content-sets/default/editor/index.html', "window.location.pathname + 'assets/report-picker.js'"]
]

describe.each(PAGES)('%s', (_, page, scriptSrc) => {
  const src = fs.readFileSync(path.join(ROOT, page), 'utf8')
  const selectTag = name => (src.match(new RegExp(`<tangy-select name="${name}"[^>]*>`)) || [''])[0]

  it.each(['year', 'month', 'form'])('hides the %s select', (name) => {
    expect(selectTag(name)).toMatch(/\shidden=""/)
  })
  it('builds three years', () => {
    expect(src).toContain('currentYear - 2')
    expect(src).not.toContain('currentYear - 4')
  })
  it('loads and renders the card picker', () => {
    expect(src).toContain(scriptSrc)
    expect(src).toContain('TangerineReportPicker.render(')
    expect(src).toContain('.setForms(')
    expect(src).toContain('id="report-picker"')
  })
  it('stops waiting for the picker and shows the selects when it cannot render', () => {
    expect(src).toMatch(/tries\+\+ < 100/)
    expect(src).toContain("removeAttribute('hidden')")
    expect(src).toContain("document.querySelector('#report-picker')")
  })
  it('admits: keeps the single-variable checkbox, var select and report container', () => {
    expect(src).toContain('name="single"')
    expect(selectTag('var')).not.toBe('')
    expect(src).toContain('id="show_feedback"')
  })
  it('has no HTML comment and no dropdown prompt', () => {
    expect(src).not.toContain('<!--')
    expect(src).not.toMatch(/Please select/)
  })
})
