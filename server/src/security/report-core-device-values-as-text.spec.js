/**
 * client/report-core.js must build its cards with DOM nodes and `textContent`, never `innerHTML`, since
 * uploaded field names and answers are untrusted. Runs the real file under happy-dom in a child node
 * (ESM-only under jest) with ECharts and the fetches stubbed, and checks what reached the DOM.
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.join(__dirname, '..', '..', '..')
const COPIES = ['default']
  .map(set => path.join(ROOT, 'content-sets', set, 'client', 'report-core.js'))

const EVIL_NAME = '<img src=x onerror="window.__ran=1">'
const EVIL_TYPE = 'x<svg onload="window.__ran=2">'
const EVIL_ANSWER = '<img src=y onerror="window.__ran=3">'

const rows = [{
  doc: {
    startDatetime: '2026-11-01T10:00:00Z',
    items: [{ inputs: [
      { name: EVIL_NAME, tagName: 'TANGY-INPUT', type: 'text', value: EVIL_ANSWER },
      { name: 'plain_answer', tagName: 'TANGY-INPUT', type: 'text', value: 'Amina' },
      { name: 'odd_type', tagName: 'TANGY-INPUT', type: EVIL_TYPE, value: 'a' }
    ] }]
  }
}]

const script = `
const { Window } = require('happy-dom')
const vm = require('vm')
const fs = require('fs')
const win = new Window()
globalThis.window = win
globalThis.document = win.document
globalThis.DOMParser = win.DOMParser
globalThis.XMLHttpRequest = function () {
  this.open = () => {}
  this.send = () => { this.readyState = 4; this.status = 404; this.onreadystatechange() }
}
const chart = { setOption () {}, dispose () {}, resize () {} }
globalThis.echarts = { init: () => chart }
win.echarts = globalThis.echarts
vm.runInThisContext(fs.readFileSync(process.argv[1], 'utf8'))
const container = win.document.createElement('div')
win.document.body.appendChild(container)
window.TangerineReport.run({ container, loadRows: () => Promise.resolve(JSON.parse(process.argv[2])), assetBase: './', formId: 'f' })
setTimeout(() => {
  process.stdout.write(JSON.stringify({
    elements: Array.from(container.querySelectorAll('img, svg, script')).map(e => e.tagName),
    text: container.textContent,
    cells: Array.from(container.querySelectorAll('td')).map(td => td.textContent),
    titles: Array.from(container.querySelectorAll('.tr-card__title')).map(t => t.textContent),
    stat: (container.querySelector('.tr-stat__num') || {}).textContent
  }))
}, 50)
`

describe.each(COPIES)('%s renders device values as text (audit run-3 #37)', (file) => {
  let out
  beforeAll(() => {
    out = JSON.parse(execFileSync(process.execPath, ['-e', script, file, JSON.stringify(rows)], { cwd: path.join(ROOT, 'server') }))
  })
  it('creates no element from a field name, input type or answer', () => {
    expect(out.elements).toEqual([])
  })
  it('shows the markup as text', () => {
    expect(out.titles).toContain(EVIL_NAME)
    expect(out.cells).toContain(EVIL_ANSWER)
    expect(out.text).toContain(EVIL_TYPE)
  })
  it('admits: plain answers, the total and the headers still render', () => {
    expect(out.titles).toContain('plain_answer')
    expect(out.cells).toContain('Amina')
    expect(out.stat).toBe('1')
    expect(out.titles).toContain('Submissions by date')
  })
})

describe('v3.50.3 gives each existing group the text-only report-core.js', () => {
  const { reportValuesAsText, reportPieAndLookup, fixReportFile } = require('../upgrade/v3.50.3.js')
  const saved = (name) => fs.readFileSync(path.join(__dirname, '..', 'upgrade', '__fixtures__', name), 'utf8')
  const BEFORE_TEXT_ONLY = saved('report-core.before-text-only.js.txt')

  it.each(COPIES)('turns the pre-fix %s into the shipped one', (file) => {
    const lf = (s) => s.replace(/\r\n/g, '\n') // git stores LF; a Windows checkout may be CRLF
    expect(lf(reportPieAndLookup(reportValuesAsText(BEFORE_TEXT_ONLY)))).toBe(lf(fs.readFileSync(file, 'utf8')))
  })
  it.each(COPIES)('gives a group copy of %s from before the pie and lookup fix the shipped one', (file) => {
    const before = saved('report-core.before-pie-lookup.js.txt')
    expect(fixReportFile(before).replace(/\r\n/g, '\n')).toBe(fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n'))
  })
  it('the pie and lookup fix is safe to re-run and keeps CRLF', () => {
    expect(reportPieAndLookup(fs.readFileSync(COPIES[0], 'utf8'))).toBeNull()
    const crlf = reportValuesAsText(BEFORE_TEXT_ONLY).replace(/\r?\n/g, '\r\n')
    expect(reportPieAndLookup(crlf).replace(/\r\n/g, '')).not.toMatch(/\n/)
  })
  it('keeps CRLF line endings', () => {
    const crlf = BEFORE_TEXT_ONLY.replace(/\r?\n/g, '\r\n')
    const out = reportValuesAsText(crlf)
    expect(out).toContain('el(\'b\', null, type)')
    expect(out.replace(/\r\n/g, '')).not.toMatch(/\n/)
  })
  it('is safe to re-run: an already-fixed file is not rewritten', () => {
    expect(reportValuesAsText(fs.readFileSync(COPIES[0], 'utf8'))).toBeNull()
  })
  it('leaves a file it does not recognise alone', () => {
    expect(reportValuesAsText('console.log(1)')).toBeNull()
  })
  it('runs as part of the report-file fix', () => {
    expect(fixReportFile(BEFORE_TEXT_ONLY)).toContain("el('b', null, type)")
  })
})

describe.each(COPIES)('%s builds no markup from values', (file) => {
  it('every innerHTML assignment is a constant string', () => {
    const src = fs.readFileSync(file, 'utf8')
    const assignments = src.match(/innerHTML\s*=[^;]*;/g) || []
    for (const a of assignments) {
      expect(a.replace(/\s+/g, ' ')).toMatch(/^innerHTML = ('[^']*'( \+ '[^']*')*|"");$/)
    }
  })
})
