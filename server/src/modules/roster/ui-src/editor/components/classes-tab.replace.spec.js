/**
 * "replace": the Classes tab offers it, and the preview lists every child the file removes from a class before Apply.
 * Runs against the real `classes-tab.js` read as text; `html` is stubbed because server jest has no lit-element.
 */
const fs = require('fs')
const path = require('path')

const raw = fs.readFileSync(path.join(__dirname, 'classes-tab.js'), 'utf8').replace(/\r\n/g, '\n')

const flatten = value => Array.isArray(value) ? value.map(flatten).join('') : (value === undefined || value === null ? '' : String(value))
global.html = (strings, ...values) => strings.reduce((out, s, i) => out + s + (i < values.length ? flatten(values[i]) : ''), '')

function method (name) {
  const m = raw.match(new RegExp(`\\n  ${name} \\(([\\w, ]*)\\) \\{\\n([\\s\\S]*?)\\n  \\}\\n`))
  if (!m) throw new Error(`classes-tab.js no longer has ${name}() as this harness expects`)
  // eslint-disable-next-line no-new-func
  return new Function(...m[1].split(',').map(a => a.trim()).filter(Boolean), m[2])
}

afterAll(() => { delete global.html })

describe('classes-tab: "replace" placed policy', () => {
  it('offers "replace" as a choice, with its own hint', () => {
    const out = method('renderPlacedPolicy').call({ placedPolicy: 'replace', renderNewYearChoice: () => 'NEWYEAR' })
    expect(out).toMatch(/Replace with this file/)
    expect(out).toMatch(/aria-pressed="true"[^>]*title="[^"]*not in this file/i)
    // Replace is not New Year: no archive choice.
    expect(out).not.toMatch(/NEWYEAR/)
  })

  it('labels "move" as adding the class while keeping the others', () => {
    const out = method('renderPlacedPolicy').call({ placedPolicy: 'move', renderNewYearChoice: () => '' })
    expect(out).toMatch(/aria-pressed="true"[^<]*Add them to this class \(keep their other classes\)<\/button>/)
    expect(out).not.toMatch(/Move them into this class/)
  })

  const renderMoves = method('renderMoves')
  const moves = [
    { studentId: 's1', sisId: 'ZZ90003', name: 'Zz Moved', leaves: [{ classId: 'c-old', className: 'Grade 2 A', schoolCode: 'SKZZ902' }], joins: [{ classId: 'c-new', className: 'Grade 2 A', schoolCode: 'SKZZ901' }] },
    { studentId: 's2', sisId: 'ZZ90009', name: 'Zz Added', leaves: [], joins: [{ classId: 'c-new', className: 'Grade 2 A' }] }
  ]

  it('lists each child who LEAVES a class, with the class left and the class joined', () => {
    const out = renderMoves.call({}, moves)
    expect(out).toMatch(/Zz Moved/)
    expect(out).toMatch(/ZZ90003/)
    expect(out).toMatch(/Grade 2 A/)
  })

  it('names the SCHOOL on each side, so two classes sharing a name are told apart', () => {
    const out = renderMoves.call({}, moves)
    expect(out).toMatch(/Grade 2 A \(SKZZ902\)/)
    expect(out).toMatch(/Grade 2 A \(SKZZ901\)/)
  })

  it('does not list a child who only gains a class (nothing is taken from her)', () => {
    expect(renderMoves.call({}, moves)).not.toMatch(/Zz Added/)
  })

  it('ADMIT CASE: renders nothing when nobody leaves a class', () => {
    expect(renderMoves.call({}, [moves[1]])).toBe('')
    expect(renderMoves.call({}, undefined)).toBe('')
  })
})
