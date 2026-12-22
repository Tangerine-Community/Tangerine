const { buildCatalog } = require('./catalog')

/** The flat Year/Grade/Subject/Section picker. Distinct values with counts, blanks ignored. */

const klass = ({ id, year = '2026', grade = 'grade2', stream = 'A', curriculum = ['form-1'] }) => ({
  _id: id,
  rosterClass: true,
  schoolYear: year,
  gradeNodeId: grade,
  stream,
  items: [{ id: 'class-registration', inputs: [{ name: 'curriculum', value: curriculum }] }]
})

const fakeDb = (docs) => ({
  async find ({ selector }) {
    const key = Object.keys(selector)[0]
    return { docs: docs.filter(d => d[key] === true) }
  }
})

describe('buildCatalog', () => {
  it('lists distinct dimensions with counts, most-populated first', async () => {
    const result = await buildCatalog(fakeDb([
      klass({ id: 'c1', grade: 'grade2', stream: 'A', curriculum: ['math'] }),
      klass({ id: 'c2', grade: 'grade2', stream: 'B', curriculum: ['math', 'kiswahili'] }),
      klass({ id: 'c3', grade: 'grade3', stream: 'A', curriculum: ['math'] })
    ]))
    expect(result.years).toEqual([{ value: '2026', count: 3 }])
    expect(result.grades).toEqual([{ value: 'grade2', count: 2 }, { value: 'grade3', count: 1 }])
    expect(result.subjects[0]).toEqual({ value: 'math', count: 3, label: 'math' })   // math wins on count; label falls back to id
    expect(result.subjects.find(s => s.value === 'kiswahili').count).toBe(1)
    expect(result.sections.map(s => s.value).sort()).toEqual(['A', 'B'])
    expect(result.classCount).toBe(3)
  })

  it('labels subjects from the form-title map, falling back to the id', async () => {
    const result = await buildCatalog(
      fakeDb([klass({ id: 'c1', curriculum: ['form-5dec4a81'] }), klass({ id: 'c2', curriculum: ['form-unknown'] })]),
      { formTitles: new Map([['form-5dec4a81', '4 Kusimbua']]) })
    expect(result.subjects.find(s => s.value === 'form-5dec4a81').label).toBe('4 Kusimbua')
    expect(result.subjects.find(s => s.value === 'form-unknown').label).toBe('form-unknown')
  })

  it('ignores blank dimension values', async () => {
    const result = await buildCatalog(fakeDb([klass({ id: 'c1', stream: '', curriculum: [] })]))
    expect(result.sections).toEqual([])
    expect(result.subjects).toEqual([])
  })
})
