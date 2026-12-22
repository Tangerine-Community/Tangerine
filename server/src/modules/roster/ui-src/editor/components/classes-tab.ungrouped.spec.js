/**
 * The Classes tab does not require a group column for a Grade -> Subject curriculum list.
 * Runs against the real `classes-tab.js` read as text.
 */
const fs = require('fs')
const path = require('path')

const raw = fs.readFileSync(path.join(__dirname, 'classes-tab.js'), 'utf8').replace(/\r\n/g, '\n')

function method (name) {
  const m = raw.match(new RegExp(`\\n  ${name} \\(([\\w, ]*)\\) \\{\\n([\\s\\S]*?)\\n  \\}\\n`))
  if (!m) throw new Error(`classes-tab.js no longer has ${name}() as this harness expects`)
  // eslint-disable-next-line no-new-func
  return new Function(...m[1].split(',').map(a => a.trim()).filter(Boolean), m[2])
}

const FIELDS = [
  { key: 'school', required: true },
  { key: 'grade', required: true },
  { key: 'group', required: true },
  { key: 'status' }
]

beforeAll(() => { global.CLASS_FIELDS = FIELDS })
afterAll(() => { delete global.CLASS_FIELDS })

const ungroupedGrade = { id: 'grade1', label: 'Grade 1', groups: [{ id: 'grade1', label: '', ungrouped: true }] }
const groupedGrade = { id: 'grade2', label: 'Grade 2', groups: [{ id: 'g2-a', label: 'Awali' }, { id: 'g2-b', label: 'Herufi' }] }

describe('classes-tab: required columns', () => {
  const requiredFields = method('requiredFields')

  it('does not require a group column for a Grade -> Subject list', () => {
    const keys = requiredFields.call({ grades: [ungroupedGrade] }).map(field => field.key)
    expect(keys).toEqual(['school', 'grade'])
  })

  it('ADMIT CASE: still requires the group column for a grouped list', () => {
    const keys = requiredFields.call({ grades: [groupedGrade] }).map(field => field.key)
    expect(keys).toEqual(['school', 'grade', 'group'])
  })
})
