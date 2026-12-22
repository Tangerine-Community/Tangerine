const { buildPeriods, periodKeyOf, UNIDENTIFIED } = require('./periods')

/**
 * Periods listing: counts are distinct children and teachers, classes with no year are surfaced,
 * and an enrolment naming a missing class is counted but never attributed to a period.
 */

/** Pass `year: null` / `term: null` to OMIT the field — `undefined` would take the default instead. */
const klass = ({ id, year = '2026', term = '1', teachers = ['t1'], school = 'S1' }) => {
  const doc = {
    _id: id,
    rosterClass: true,
    location: { School: school },
    schoolCode: school,
    teacherProfileIds: teachers
  }
  if (year !== null) doc.schoolYear = year
  if (term !== null) doc.term = term
  return doc
}

const core = ({ id, classId }) => ({
  _id: id,
  rosterStudentCore: true,
  items: [{ id: 'student-registration', inputs: [{ name: 'classId', value: classId === undefined ? '' : classId }] }]
})

/** A core whose form does not express enrolment at all — distinct from an empty enrolment. */
const coreWithoutEnrolmentField = id => ({
  _id: id,
  rosterStudentCore: true,
  items: [{ id: 'student-registration', inputs: [{ name: 'name', value: 'No enrolment field' }] }]
})

const fakeDb = docs => ({
  async find ({ selector }) {
    const key = Object.keys(selector)[0]
    return { docs: docs.filter(d => d[key] === true) }
  }
})

const run = docs => buildPeriods(fakeDb(docs))

describe('periodKeyOf', () => {
  it('keys a class by year and term', () => {
    expect(periodKeyOf({ schoolYear: '2026', term: '2' })).toBe('2026-2')
  })
  it('trims so a padded value does not become its own period', () => {
    expect(periodKeyOf({ schoolYear: ' 2026 ', term: ' 1 ' })).toBe('2026-1')
  })
  it('returns null only when BOTH year and term are absent', () => {
    expect(periodKeyOf({})).toBeNull()
    expect(periodKeyOf({ schoolYear: '2026' })).toBe('2026-')
    expect(periodKeyOf({ term: '1' })).toBe('-1')
  })
})

describe('buildPeriods', () => {
  it('lists one entry per year+term with its class, teacher and school counts', async () => {
    const result = await run([
      klass({ id: 'c1', year: '2026', term: '1', teachers: ['t1', 't2'], school: 'S1' }),
      klass({ id: 'c2', year: '2026', term: '1', teachers: ['t2'], school: 'S2' }),
      klass({ id: 'c3', year: '2026', term: '2', teachers: ['t3'], school: 'S1' })
    ])

    expect(result.periods.map(p => p.period)).toEqual(['2026-2', '2026-1'])
    const term1 = result.periods.find(p => p.period === '2026-1')
    expect(term1.classes).toBe(2)
    expect(term1.schools).toBe(2)
    // t2 teaches both classes and is ONE teacher in this period, not two.
    expect(term1.teachers).toBe(2)
    expect(term1.year).toBe('2026')
    expect(term1.term).toBe('1')
  })

  it('counts a child enrolled in several classes of one period ONCE', async () => {
    const result = await run([
      klass({ id: 'c1', term: '1' }),
      klass({ id: 'c2', term: '1' }),
      core({ id: 's1', classId: ['c1', 'c2'] })
    ])
    expect(result.periods.find(p => p.period === '2026-1').students).toBe(1)
  })

  it('counts a child in every period she is enrolled in', async () => {
    const result = await run([
      klass({ id: 'c1', term: '1' }),
      klass({ id: 'c2', term: '2' }),
      core({ id: 's1', classId: ['c1', 'c2'] })
    ])
    expect(result.periods.find(p => p.period === '2026-1').students).toBe(1)
    expect(result.periods.find(p => p.period === '2026-2').students).toBe(1)
    // ...but she is one child in the group, so the totals are NOT the sum of the periods.
    expect(result.counts.students).toBe(1)
  })

  it('surfaces classes that name neither year nor term instead of dropping them', async () => {
    const result = await run([
      klass({ id: 'c1', term: '1' }),
      klass({ id: 'c2', year: null, term: null }),
      core({ id: 's1', classId: 'c2' })
    ])
    const unidentified = result.periods.find(p => p.period === UNIDENTIFIED)
    expect(unidentified).toBeDefined()
    expect(unidentified.unidentified).toBe(true)
    expect(unidentified.classes).toBe(1)
    expect(unidentified.students).toBe(1)
    expect(unidentified.year).toBeUndefined()
    // Pinned last, so a real period is never buried beneath the mess.
    expect(result.periods[result.periods.length - 1].period).toBe(UNIDENTIFIED)
  })

  it('counts an enrolment naming a missing class without attributing it to any period', async () => {
    const result = await run([
      klass({ id: 'c1', term: '1' }),
      core({ id: 's1', classId: ['c1', 'gone'] })
    ])
    expect(result.counts.orphanEnrolments).toBe(1)
    expect(result.periods.find(p => p.period === '2026-1').students).toBe(1)
    expect(result.periods).toHaveLength(1)
  })

  it('counts a child enrolled in nothing, and does not confuse her with a form that has no enrolment field', async () => {
    const result = await run([
      klass({ id: 'c1', term: '1' }),
      core({ id: 's1', classId: '' }),
      coreWithoutEnrolmentField('s2')
    ])
    expect(result.counts.childrenInNoClass).toBe(1)
    expect(result.counts.students).toBe(0)
  })

  it('sorts terms numerically, so term 10 is newer than term 9', async () => {
    const result = await run([
      klass({ id: 'c1', term: '9' }),
      klass({ id: 'c2', term: '10' })
    ])
    expect(result.periods.map(p => p.period)).toEqual(['2026-10', '2026-9'])
  })

  it('sorts years newest first', async () => {
    const result = await run([
      klass({ id: 'c1', year: '2025', term: '1' }),
      klass({ id: 'c2', year: '2026', term: '1' })
    ])
    expect(result.periods.map(p => p.year)).toEqual(['2026', '2025'])
  })

  it('reports an empty group without inventing a period', async () => {
    const result = await run([])
    expect(result.periods).toEqual([])
    expect(result.counts).toMatchObject({ periods: 0, classes: 0, students: 0, teachers: 0 })
  })

  it('ignores a blank teacher id rather than counting it as a teacher', async () => {
    const result = await run([klass({ id: 'c1', teachers: ['t1', '', null] })])
    expect(result.periods[0].teachers).toBe(1)
  })
})
