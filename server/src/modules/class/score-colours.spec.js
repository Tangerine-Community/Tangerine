// The Teach score band colours: core class reports and the generic custom Teach example.
//
// Bands run concerning -> great, red to green in order. Every copy of the scale must carry the same
// colours so a report and the class home screen never disagree.
const fs = require('fs')
const path = require('path')

const ROOT = path.join(__dirname, '..', '..', '..', '..')
const OLD = ['#de9c75', '#e5d095', '#dc921f', '#c9dc88', '#87db90']
const NEW = { concerning: '#F25A5A', poor: '#D48011', mediocre: '#F5E089', good: '#BDEE2B', great: '#4DCB97' }

const FILES = [
  'client/src/app/class/reports/task-report/task-report.component.css',
  'client/src/app/class/reports/student-subtest-report/student-subtest-report.component.css',
  'client/src/app/class/reports/student-grouping-report/student-grouping-report.component.css',
  'client/src/app/class/reports/attendance/attendance.component.css',
  'examples/custom-teach-app/custom-styles.css'
]

describe.each(FILES)('%s', file => {
  const css = fs.readFileSync(path.join(ROOT, file), 'utf8')

  test('carries none of the old band colours', () => {
    OLD.forEach(hex => expect(css.toLowerCase()).not.toContain(hex))
  })

  test('gives every band its new colour', () => {
    Object.entries(NEW).forEach(([band, hex]) => {
      const rule = new RegExp('\\.(?:rc-bar--|rc-avg--)?' + band + '\\s*\\{[^}]*' + hex, 'i')
      expect(css).toMatch(rule)
    })
  })
})

// Three-band score sets take the same-named scale colour with dark text; attendance status (present/late/absent)
// keeps its own colours, except on the behaviour screen whose dots reuse those class names.
const CLASS = 'client/src/app/class/'
const BANDED = [
  // [file, selector prefix, { band: class suffix }, base rule carrying the text colour or null]
  ['attendance/attendance-dashboard/attendance-dashboard.component.css', '.ch-badge--',
    { great: 'great', good: 'good', mediocre: 'mediocre' }, '.ch-badge'],
  ['attendance/attendance-check/attendance-check.component.css', '.ch-circle--',
    { great: 'great', good: 'good', mediocre: 'mediocre' }, '.ch-overall-circle'],
  ['attendance/behavior-check/behavior-check.component.css', '.ch-circle--',
    { great: 'great', good: 'good', mediocre: 'mediocre' }, '.ch-overall-circle'],
  ['attendance/behavior-check/behavior-check.component.css', '.ch-score--',
    { great: 'great', good: 'good', mediocre: 'mediocre' }, '.ch-behavior-score'],
  ['attendance/behavior-check/behavior-check.component.css', '.ch-dot--',
    { great: 'present', good: 'late', mediocre: 'absent' }, null],
  ['dashboard/dashboard.component.css', '.ch-dot--',
    { great: 'great', good: 'good', concerning: 'concerning' }, null]
]

describe.each(BANDED)('%s %s', (file, prefix, bands, textRule) => {
  const css = fs.readFileSync(path.join(ROOT, CLASS + file), 'utf8')
  const esc = s => s.replace(/[.]/g, '\\.')

  test('gives each band its colour from the scale', () => {
    Object.entries(bands).forEach(([band, suffix]) => {
      expect(css).toMatch(new RegExp(esc(prefix + suffix) + '\\s*\\{[^}]*' + NEW[band], 'i'))
    })
  })

  if (textRule) {
    test('writes the text on it in dark ink, not white', () => {
      expect(css).toMatch(new RegExp(esc(textRule) + '\\s*\\{[^}]*color:\\s*#1B1B1B', 'i'))
    })
  }
})
