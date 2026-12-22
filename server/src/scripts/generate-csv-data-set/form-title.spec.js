/**
 * The CSV export names each file after the form's title. A form with no title (the platform `about`
 * form has none) crashed the whole export: the fallback to the form id was set, and then the next
 * line read `formInfo.title.includes` anyway. Case Type / Event CSVs have no forms.json entry at all.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} } }))
const { formTitleOf } = require('./generate-csv-data-set.js')

describe('formTitleOf', () => {
  it('falls back to the form id when the form has no title', () => {
    expect(formTitleOf({ id: 'about' }, 'about')).toBe('about')
  })
  it('falls back to the form id when the form has no forms.json entry', () => {
    expect(formTitleOf(undefined, 'case-type-1')).toBe('case-type-1')
  })
  it('uses the title, spaces to underscores', () => {
    expect(formTitleOf({ id: 'f1', title: 'Reading Test' }, 'f1')).toBe('Reading_Test')
  })
  // Titles can carry markup: t-lang per language, or any other tag. The file name gets plain text.
  it('uses the English t-lang text', () => {
    expect(formTitleOf({ title: '<t-lang sw>Mtihani</t-lang><t-lang en>Reading Test</t-lang>' }, 'f1')).toBe('Reading_Test')
  })
  it('uses the first t-lang text when there is no English one', () => {
    expect(formTitleOf({ title: '<t-lang sw>Mtihani wa Kusoma</t-lang><t-lang fr>Test</t-lang>' }, 'f1')).toBe('Mtihani_wa_Kusoma')
  })
  it('strips other HTML tags inside or around the title', () => {
    expect(formTitleOf({ title: '<b>Reading</b> <span class="x">Test</span>' }, 'f1')).toBe('Reading_Test')
    expect(formTitleOf({ title: '<t-lang en><b>Reading</b>  Test </t-lang>' }, 'f1')).toBe('Reading_Test')
  })
  it('falls back to the form id when nothing but markup is left', () => {
    expect(formTitleOf({ title: '<t-lang en></t-lang><br>' }, 'f1')).toBe('f1')
  })
})
