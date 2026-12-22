// Case schedule templates are evaluated through escapeHtmlTag: the template's own markup stays HTML,
// every interpolated value is escaped. This runs the same eval shape the component runs.
const fs = require('fs')
const path = require('path')
const { escapeHtmlTag } = require('../../client/src/app/case-home/components/case-event-schedule/escape-html-tag')

function render (template, caseInstance) {
  const html = escapeHtmlTag
  let out
  // eslint-disable-next-line no-eval
  eval(`out = html\`${template}\``)
  return out
}

test('an interpolated label is escaped', () => {
  expect(render('<span>${caseInstance.label}</span>', { label: '<img src=x onerror=alert(1)>' }))
    .toBe('<span>&lt;img src=x onerror=alert(1)&gt;</span>')
})

test('ADMIT: the template markup stays HTML, and plain values read as before', () => {
  expect(render('<b>${caseInstance.label}</b> & co', { label: "Amina's case" }))
    .toBe('<b>Amina&#39;s case</b> & co')
  expect(render('${caseInstance.n}', { n: 3 })).toBe('3')
  expect(render('[${caseInstance.missing}]', {})).toBe('[undefined]')
})

test('the component evaluates every schedule template through the escaping tag', () => {
  const src = fs.readFileSync(path.join(__dirname, '../../client/src/app/case-home/components/case-event-schedule/case-event-schedule.component.ts'), 'utf8')
  const evals = src.match(/eval\(`caseEventInfo\.\w+ = [^\n]*/g) || []
  expect(evals.length).toBe(3)
  for (const line of evals) {
    const tick = String.fromCharCode(92) + '`'
    expect(line).toContain('? html' + tick + '${caseDefinition.')
    expect(line).toContain(tick + ' : html' + tick + '${default')
  }
})
