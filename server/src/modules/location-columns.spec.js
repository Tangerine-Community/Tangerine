/**
 * Location label columns in CSV and MySQL: the label comes from the location list the question is linked to,
 * then from the response, then 'orphaned'. Other list fields come from the list.
 */
process.env.T_MODULES = "[]"

jest.mock('../db.js', () => jest.fn())
jest.mock('../create-group-database.js', () => jest.fn())
jest.mock('../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  clog: jest.fn()
}))

const LIST = {
  path: 'location-list.json',
  locations: {
    d1: {
      id: 'd1', label: 'District now', level: 'district', region: 'North', children: {
        s1: { id: 's1', label: 'School now', level: 'school', parent: 'd1', emis: '77', children: {} }
      }
    }
  }
}

const exporters = [
  ['csv', (doc) => require('./csv/index.js').generateFlatResponse(doc, false, 'group-x'), 'f1.sec1.place.'],
  ['mysql-js', (doc) => require('./mysql-js/index.js').generateFlatResponse(doc, false, 'group-x'), 'place.']
]

const response = (value, locationSrc) => ({
  _id: 'r1', type: 'response', groupId: 'group-x', form: { id: 'f1' },
  items: [{ id: 'sec1', inputs: [{ name: 'place', tagName: 'TANGY-LOCATION', locationSrc, value }] }]
})
const place = (district, school) => [{ level: 'district', ...district }, { level: 'school', ...school }]

describe.each(exporters)('%s location columns', (name, flatten, prefix) => {
  const run = async (value, list = LIST, locationSrc) => {
    const modules = Object.getPrototypeOf(require('./index.js')())
    jest.spyOn(modules, 'getLocationLists').mockResolvedValue([].concat(list || []))
    const flat = await flatten(response(value, locationSrc))
    return (column) => flat[`${prefix}${column}`]
  }

  it('uses the current name of a renamed location', async () => {
    const column = await run(place({ value: 'd1', label: 'District then' }, { value: 's1', label: 'School then' }))
    expect(column('district')).toBe('d1')
    expect(column('district_label')).toBe('District now')
    expect(column('school')).toBe('s1')
    expect(column('school_label')).toBe('School now')
  })

  it('reads the list the question is linked to when a group has several', async () => {
    const clinics = { path: 'locations/clinics.json', locations: { d1: { id: 'd1', label: 'Clinic area', level: 'district', children: {} } } }
    const value = place({ value: 'd1', label: 'Area then' }, { value: 'c1', label: 'Clinic then' })
    const linked = await run(value, [LIST, clinics], './assets/locations/clinics.json')
    expect(linked('district_label')).toBe('Clinic area')
    expect(linked('school_label')).toBe('Clinic then')
    const main = await run(value, [LIST, clinics], './assets/location-list.json')
    expect(main('district_label')).toBe('District now')
    const deleted = await run(value, [LIST], './assets/locations/clinics.json')
    expect(deleted('district_label')).toBe('Area then')
  })

  it('uses the list label when the response has none', async () => {
    const column = await run(place({ value: 'd1' }, { value: 's1' }))
    expect(column('district_label')).toBe('District now')
    expect(column('school_label')).toBe('School now')
  })

  it('keeps the other list fields', async () => {
    const column = await run(place({ value: 'd1', label: 'District then' }, { value: 's1', label: 'School then' }))
    expect(column('district_region')).toBe('North')
    expect(column('school_emis')).toBe('77')
    expect(column('school_level')).toBe('school')
    expect(column('school_parent')).toBeUndefined()
  })

  it('keeps the saved label of a removed school', async () => {
    const column = await run(place({ value: 'd1', label: 'District then' }, { value: 'gone', label: 'Old school' }))
    expect(column('school')).toBe('gone')
    expect(column('school_label')).toBe('Old school')
  })

  it('keeps both saved labels of a removed district', async () => {
    const column = await run(place({ value: 'gone', label: 'Old district' }, { value: 's9', label: 'Old school' }))
    expect(column('district_label')).toBe('Old district')
    expect(column('school_label')).toBe('Old school')
  })

  it('keeps the saved label of a school that moved to another district', async () => {
    const moved = { path: LIST.path, locations: {
      d1: { ...LIST.locations.d1, children: {} },
      d2: { id: 'd2', label: 'District two', level: 'district', children: { s1: LIST.locations.d1.children.s1 } }
    } }
    const before = await run(place({ value: 'd1', label: 'District then' }, { value: 's1', label: 'School then' }), moved)
    expect(before('district')).toBe('d1')
    expect(before('school')).toBe('s1')
    expect(before('school_label')).toBe('School then')
    const after = await run(place({ value: 'd2', label: 'District two' }, { value: 's1', label: 'School now' }), moved)
    expect(after('school_label')).toBe('School now')
    expect(after('school_emis')).toBe('77')
  })

  it('writes "orphaned" for a removed location with no saved label', async () => {
    const column = await run(place({ value: 'd1' }, { value: 'gone' }))
    expect(column('school_label')).toBe('orphaned')
  })

  it('keeps the saved labels when the list itself is gone', async () => {
    const column = await run(place({ value: 'd1', label: 'District then' }, { value: 's1', label: 'School then' }), null)
    expect(column('school_label')).toBe('School then')
  })

  it('writes no label for a level with no answer', async () => {
    const column = await run(place({ value: 'd1', label: 'District then' }, { value: '', label: '' }))
    expect(column('school_label')).toBeUndefined()
  })
})
