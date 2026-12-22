const { sanitiseCatalogue } = require('./catalogue')

describe('sanitiseCatalogue', () => {
  it('passes valid values through unchanged', () => {
    const c = { title: 'EGRA', description: 'Early grade reading', searchSettings: { shouldIndex: true, variablesToIndex: ['q1', '_a2'] } }
    expect(sanitiseCatalogue(c)).toEqual(c)
  })
  it('drops a title that is not a string, is blank or is over 200 characters', () => {
    expect(sanitiseCatalogue({ title: 5 }).title).toBeUndefined()
    expect(sanitiseCatalogue({ title: '   ' }).title).toBeUndefined()
    expect(sanitiseCatalogue({ title: 'x'.repeat(201) }).title).toBeUndefined()
    expect(sanitiseCatalogue({ title: 'x'.repeat(200) }).title).toHaveLength(200)
  })
  it('drops a description over 2000 characters or not a string', () => {
    expect(sanitiseCatalogue({ description: 'x'.repeat(2001) }).description).toBeUndefined()
    expect(sanitiseCatalogue({ description: {} }).description).toBeUndefined()
  })
  it('never keeps the search templates', () => {
    const out = sanitiseCatalogue({ searchSettings: { shouldIndex: true, primaryTemplate: '${alert(1)}', secondaryTemplate: '${x}' } })
    expect(out.searchSettings).toEqual({ shouldIndex: true })
  })
  it('drops prototype keys and unknown keys, and leaves searchSettings out when nothing survives', () => {
    const s = JSON.parse('{"__proto__":{"x":1},"constructor":{"y":1},"prototype":{},"other":1,"primaryTemplate":"a"}')
    const out = sanitiseCatalogue({ searchSettings: s })
    expect(out.searchSettings).toBeUndefined()
    expect(({}).x).toBeUndefined()
  })
  it('drops variablesToIndex with a bad name or too many entries', () => {
    expect(sanitiseCatalogue({ searchSettings: { variablesToIndex: ['ok', 'a b'] } }).searchSettings).toBeUndefined()
    expect(sanitiseCatalogue({ searchSettings: { variablesToIndex: ['1a'] } }).searchSettings).toBeUndefined()
    expect(sanitiseCatalogue({ searchSettings: { variablesToIndex: Array(101).fill('a') } }).searchSettings).toBeUndefined()
  })
})
