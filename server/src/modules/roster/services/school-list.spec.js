const { SCHOOL_LIST_GROUP, hasSchoolList, withSchoolList, schoolListOf } = require('./school-list')

// The profile's repeating school group as the editor stores it: flat rows, the child carrying form config.
const child = (i, value) => ({ tagName: 'TANGY-LOCATION', name: `assigned_schools.${i}.school`, value, locationSrc: 'coach-list.json' })
const profile = (rows) => ({
  items: [{ inputs: [
    { name: 'first_name', value: 'x' },
    { tagName: 'TANGY-INPUT-GROUP', name: 'assigned_schools', value: rows.map((_, i) => `assigned_schools.${i}`) },
    ...rows.flatMap((v, i) => [{ tagName: 'TANGY-INPUT-GROUP', name: `assigned_schools.${i}` }, child(i, v)])
  ] }]
})
const path = (id) => [{ level: 'Region', value: 'R1', label: 'R1' }, { level: 'School', value: id, label: id }]

describe('the school list on a profile', () => {
  it('is the assigned_schools group', () => {
    expect(SCHOOL_LIST_GROUP).toBe('assigned_schools')
  })

  it('writes assigned_schools.0.school with a root-first path that includes the School level', () => {
    const doc = withSchoolList(profile([]), [path('A')])
    const row = doc.items[0].inputs.find(input => input.name === 'assigned_schools.0.school')
    expect(row.value).toEqual(path('A'))
    expect(row.value.some(node => node.level === 'School')).toBe(true)
  })

  it('rewrites a list of three to a list of one', () => {
    const doc = withSchoolList(profile([path('A'), path('B'), path('C')]), [path('D')])
    expect(schoolListOf(doc)).toEqual([path('D')])
    expect(doc.items[0].inputs.find(input => input.name === 'assigned_schools').value).toEqual(['assigned_schools.0'])
  })

  it('reads back what it wrote, in order', () => {
    expect(schoolListOf(withSchoolList(profile([]), [path('B'), path('A')]))).toEqual([path('B'), path('A')])
  })

  it('reads an empty list from a profile without the group', () => {
    expect(schoolListOf({ items: [{ inputs: [{ name: 'x' }] }] })).toEqual([])
  })

  it('knows when a form has the group, from its input names (array or Set)', () => {
    expect(hasSchoolList(['first_name', 'assigned_schools', 'assigned_schools.0.school'])).toBe(true)
    expect(hasSchoolList(new Set(['assigned_schools']))).toBe(true)
    expect(hasSchoolList(['first_name', 'location'])).toBe(false)
  })

  it('returns null when the form has no group to write into', () => {
    expect(withSchoolList({ items: [{ inputs: [{ name: 'x' }] }] }, [path('A')])).toBeNull()
  })
})

describe('a profile saved before the form had the school list (review 2026-11-09, I-2)', () => {
  const template = { items: [{ id: 'item-1', inputs: [
    { name: 'first_name' },
    { tagName: 'TANGY-INPUT-GROUP', name: 'assigned_schools', value: ['assigned_schools.0'] },
    { tagName: 'TANGY-INPUT-GROUP', name: 'assigned_schools.0', value: [] },
    { tagName: 'TANGY-LOCATION', name: 'assigned_schools.0.school', value: [], locationSrc: 'coach-list.json' }
  ] }] }
  const oldProfile = () => ({ items: [{ id: 'item-1', inputs: [{ name: 'first_name', value: 'x' }] }] })

  it('gets the group from the template, so the list is written instead of silently dropped', () => {
    const doc = withSchoolList(oldProfile(), [path('A')], template)
    expect(schoolListOf(doc)).toEqual([path('A')])
    expect(doc.items[0].inputs.find(input => input.name === 'assigned_schools.0.school').locationSrc).toBe('coach-list.json')
  })

  it('ADMIT: without a template it still refuses to invent the group (null)', () => {
    expect(withSchoolList(oldProfile(), [path('A')])).toBeNull()
  })
})
