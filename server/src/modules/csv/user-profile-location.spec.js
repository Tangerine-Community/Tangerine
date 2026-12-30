/**
 * A location in the user profile becomes one value and one label column per level, in the profile's own
 * CSV and in the profile columns joined to other forms (#3175).
 */
process.env.T_MODULES = '[]'

jest.mock('../../db.js', () => jest.fn())
jest.mock('../../create-group-database.js', () => jest.fn())
jest.mock('../../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  clog: jest.fn()
}))

const DB = require('../../db.js')
const csv = require('./index.js')

const memoryDb = (name, docs = {}) => {
  const store = { ...docs }
  return {
    name,
    store,
    get: async (id) => {
      if (!store[id]) { throw Object.assign(new Error('missing'), { status: 404 }) }
      return { ...store[id] }
    },
    put: async (doc) => { store[doc._id] = { ...doc, _rev: '1' }; return { ok: true } },
    query: async () => ({ rows: [] })
  }
}

const profile = {
  _id: 'up1', type: 'response', form: { id: 'user-profile' },
  items: [{ id: 'item1', inputs: [{
    name: 'location',
    tagName: 'TANGY-LOCATION',
    value: [{ level: 'district', value: 'd1', label: 'North' }, { level: 'school', value: 's1', label: 'Hill School' }]
  }] }]
}
const observation = {
  _id: 'o1', type: 'response', form: { id: 'f1' }, tangerineModifiedByUserId: 'up1',
  items: [{ id: 'i1', inputs: [{ name: 'score', value: '7', tagName: 'TANGY-INPUT' }] }]
}
const COLUMNS = {
  'user-profile.item1.location.district': 'd1',
  'user-profile.item1.location.district_label': 'North',
  'user-profile.item1.location.school': 's1',
  'user-profile.item1.location.school_label': 'Hill School'
}
const locationColumns = (row) => Object.fromEntries(Object.entries(row).filter(([key]) => key.includes('.location')))

describe('a location in the user profile', () => {
  const run = async (doc) => {
    const dbs = { 'group-l-reporting': memoryDb('group-l-reporting'), 'group-l-reporting-sanitized': memoryDb('group-l-reporting-sanitized') }
    DB.mockImplementation(name => dbs[name])
    await csv.hooks.reportingOutputs({ doc, sourceDb: memoryDb('group-l', { up1: profile }) })
    return dbs['group-l-reporting'].store[doc._id]
  }

  it('has one value and one label column per level in its own CSV', async () => {
    expect(locationColumns(await run(profile))).toEqual(COLUMNS)
  })

  it('has the same columns when joined to another form', async () => {
    const row = await run(observation)
    expect(locationColumns(row)).toEqual(COLUMNS)
    expect(row['f1.i1.score']).toBe('7')
  })
})
