/**
 * client/report-core.js: a pie tooltip shows a choice label as text (the tooltip is HTML), and a field name
 * with a quote or a name that is a prefix of another field never breaks the report or borrows a label.
 * Runs the real file under happy-dom in a child node with ECharts stubbed and form.html served.
 */
const fs = require('fs')
const path = require('path')
const { execFileSync } = require('child_process')

const ROOT = path.join(__dirname, '..', '..', '..')
const COPIES = ['default']
  .map(set => path.join(ROOT, 'content-sets', set, 'client', 'report-core.js'))

const EVIL_LABEL = '<img src=x onerror="window.__ran=1">'

const FORM = `<tangy-form id="f"><tangy-form-item id="i1"><template>
  <tangy-input name="q10" label="Ten"></tangy-input>
  <tangy-input name="q1" label="One"></tangy-input>
  <tangy-input name="o'brien" label="Surname"></tangy-input>
</template></tangy-form-item></tangy-form>`

const rows = [{
  doc: {
    startDatetime: '2026-11-01T10:00:00Z',
    items: [{ inputs: [
      { name: 'q1', tagName: 'TANGY-INPUT', type: 'text', value: 'a' },
      { name: "o'brien", tagName: 'TANGY-INPUT', type: 'text', value: 'b' },
      { name: 'colour', tagName: 'TANGY-RADIO-BUTTONS', value: [{ name: EVIL_LABEL, value: 'on' }] }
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
const form = process.argv[3]
globalThis.XMLHttpRequest = function () {
  let url = ''
  this.open = (_m, u) => { url = u }
  this.send = () => {
    this.readyState = 4
    if (url.endsWith('form.html')) { this.status = 200; this.responseText = form } else { this.status = 404 }
    this.onreadystatechange()
  }
}
const options = []
globalThis.echarts = { init: () => ({ setOption (o) { options.push(o) }, dispose () {}, resize () {} }) }
win.echarts = globalThis.echarts
vm.runInThisContext(fs.readFileSync(process.argv[1], 'utf8'))
const container = win.document.createElement('div')
win.document.body.appendChild(container)
window.TangerineReport.run({ container, loadRows: () => Promise.resolve(JSON.parse(process.argv[2])), assetBase: './', formId: 'f' })
setTimeout(() => {
  const pie = options.find(o => o.series && o.series[0] && o.series[0].type === 'pie')
  const tip = pie && pie.tooltip.formatter
  process.stdout.write(JSON.stringify({
    titles: Array.from(container.querySelectorAll('.tr-card__title')).map(t => t.textContent),
    tipType: typeof tip,
    tip: typeof tip === 'function' ? tip({ name: process.argv[4], value: 3, percent: 50 }) : tip
  }))
}, 50)
`

describe.each(COPIES)('%s pie tooltip and field lookup', (file) => {
  let out
  beforeAll(() => {
    out = JSON.parse(execFileSync(process.execPath, ['-e', script, file, JSON.stringify(rows), FORM, EVIL_LABEL], { cwd: path.join(ROOT, 'server') }))
  })
  it('the pie tooltip shows a choice label as escaped text', () => {
    expect(out.tipType).toBe('function')
    expect(out.tip).not.toContain('<img')
    expect(out.tip).toContain('&lt;img')
  })
  it('admits: the tooltip still shows label, count and percent', () => {
    expect(out.tip).toContain('3')
    expect(out.tip).toContain('50%')
  })
  it('a field name with a quote does not break the report', () => {
    expect(out.titles).not.toContain('Report error')
    expect(out.titles).toContain('Surname')
  })
  it('a field takes its own label, not one of a field whose name contains it', () => {
    expect(out.titles).toContain('One')
    expect(out.titles).not.toContain('Ten')
  })
})
