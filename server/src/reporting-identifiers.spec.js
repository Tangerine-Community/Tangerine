/**
 * The PII rule shared by the CSV sanitized pass and every mysql-js output: what counts as an
 * `identifier` input, read from the group's form definitions.
 */
const {
  identifierNamesInHtml, isIdentifierColumn, isIdentifierInput,
  dropIdentifierColumnsAddedByHooks, dropIdentifierColumnsFromRow
} = require('./reporting-identifiers.js')

describe('identifierNamesInHtml', () => {
  it('finds identifier inputs in any attribute order, quoting, and past a `>` inside show-if', () => {
    const html = `
      <tangy-input name="a" identifier="" show-if="getValue('x') > 2"></tangy-input>
      <tangy-input identifier name="b"></tangy-input>
      <tangy-select show-if="n > 1" name='c' identifier='true'></tangy-select>
      <tangy-input name="not_pii" label="an identifier in the label"></tangy-input>
      <tangy-input name="also_not" required></tangy-input>`
    expect([...identifierNamesInHtml(html)].sort()).toEqual(['a', 'b', 'c'])
  })

  it('reads inputs inside a tangy-form-item <template>', () => {
    const html = '<tangy-form-item id="i"><template><tangy-input name="n" identifier></tangy-input></template></tangy-form-item>'
    expect([...identifierNamesInHtml(html)]).toEqual(['n'])
  })
})

describe('isIdentifierColumn', () => {
  const names = ['student_name', 'student_surname']
  it.each([
    ['student_name', true], ['sr_student_name', true], ['sr_student_name_0', true],
    ['f1.item1.student_name', true], ['sr_student_surname', true],
    ['sr_student_id', false], ['sr_classId', false], ['sr_phone', false], ['student_named', false]
  ])('%s -> %s', (key, expected) => {
    expect(isIdentifierColumn(key, names)).toBe(expected)
  })
})

describe('isIdentifierInput', () => {
  it('honours the stored flag, and the form definition when the flag is missing', () => {
    expect(isIdentifierInput({ name: 'x', identifier: true }, [])).toBe(true)
    expect(isIdentifierInput({ name: 'student_name' }, ['student_name'])).toBe(true)
    expect(isIdentifierInput({ name: 'score' }, ['student_name'])).toBe(false)
  })
  it('falls back to the stored flag alone when the definitions are unreadable', () => {
    expect(isIdentifierInput({ name: 'student_name' }, null)).toBe(false)
    expect(isIdentifierInput({ name: 'student_name', identifier: true }, null)).toBe(true)
  })
})

describe('dropIdentifierColumnsAddedByHooks', () => {
  it('drops only identifier columns the hook added, never a column the form itself produced', () => {
    const flat = { 'f.i.score': 7, student_name: 'own column', sr_student_name: 'A', sr_phone: '1', sr_student_id: 's' }
    dropIdentifierColumnsAddedByHooks(flat, new Set(['f.i.score', 'student_name']), ['student_name'])
    expect(flat).toEqual({ 'f.i.score': 7, student_name: 'own column', sr_phone: '1', sr_student_id: 's' })
  })
  it('fails closed: unreadable definitions drop every hook column', () => {
    const flat = { 'f.i.score': 7, sr_student_name: 'A', sr_student_id: 's' }
    dropIdentifierColumnsAddedByHooks(flat, new Set(['f.i.score']), null)
    expect(flat).toEqual({ 'f.i.score': 7 })
  })
})

describe('dropIdentifierColumnsFromRow', () => {
  it('drops the name the register item carries and its sr_ copy, keeps measurements and keys', () => {
    const row = { student_name: 'A', sr_student_name: 'A', absent: false, sr_student_id: 's', sr_classId: 'c' }
    dropIdentifierColumnsFromRow(row, ['student_name'], new Set())
    expect(row).toEqual({ absent: false, sr_student_id: 's', sr_classId: 'c' })
  })
  it('fails closed: unreadable definitions keep only the listed keys', () => {
    const row = { student_name: 'A', absent: false, sr_student_id: 's', reportDate: 'd' }
    dropIdentifierColumnsFromRow(row, null, new Set(['sr_student_id', 'reportDate']))
    expect(row).toEqual({ sr_student_id: 's', reportDate: 'd' })
  })
})
