const { withAssignedSchools } = require('./coach-scope')

// the coach form's repeating group as the editor stores it: flat, with per-row child inputs carrying config
const child = (i, value) => ({ tagName: 'TANGY-LOCATION', name: `assigned_schools.${i}.school`, value, levels: ['region', 'district', 'ward', 'school'], locationSrc: 'coach-list.json', required: true })
const profile = (rows) => ({
  items: [{ inputs: [
    { name: 'before', value: 'x' },
    { tagName: 'TANGY-INPUT-GROUP', name: 'assigned_schools', value: rows.map((_, i) => `assigned_schools.${i}`) },
    ...rows.flatMap((v, i) => [{ tagName: 'TANGY-INPUT-GROUP', name: `assigned_schools.${i}` }, child(i, v)]),
    { name: 'after', value: 'y' }
  ] }]
})
const path = (id) => [{ level: 'school', value: id, label: id }]

describe('withAssignedSchools', () => {
  it('keeps the form\'s child input config on every new row', () => {
    const doc = withAssignedSchools(profile([[{ old: 1 }]]), [path('A'), path('B')])
    const inputs = doc.items[0].inputs
    const rows = inputs.filter((n) => /^assigned_schools\.\d+\.school$/.test(n.name))
    expect(rows.map((n) => n.name)).toEqual(['assigned_schools.0.school', 'assigned_schools.1.school'])
    rows.forEach((n) => expect(n).toMatchObject({ levels: ['region', 'district', 'ward', 'school'], locationSrc: 'coach-list.json', required: true }))
    expect(rows.map((n) => n.value)).toEqual([path('A'), path('B')])
  })

  it('replaces the old rows, lists the new keys on the group input and leaves other inputs in place', () => {
    const doc = withAssignedSchools(profile([[1], [2], [3]]), [path('A')])
    const names = doc.items[0].inputs.map((n) => n.name)
    expect(names).toEqual(['before', 'assigned_schools', 'assigned_schools.0', 'assigned_schools.0.school', 'after'])
    expect(doc.items[0].inputs[1].value).toEqual(['assigned_schools.0'])
  })

  it('returns null when the form has no assigned_schools input', () => {
    expect(withAssignedSchools({ items: [{ inputs: [{ name: 'x' }] }] }, [path('A')])).toBeNull()
  })
})
