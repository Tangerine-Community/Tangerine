/**
 * Writer side of the /csv download gate: every export must record its files in the `csv_datasets`
 * doc before it starts the generator (the editor polls from the first second).
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))

const events = []
const posted = []
const finds = []
jest.mock('../db.js', () => jest.fn().mockImplementation(() => ({
  async post (doc) { events.push('post'); posted.push(doc); return { id: 'new-doc' } },
  async find (query) { finds.push(query); return { docs: [] } },
  async createIndex () { return {} }
})))
jest.mock('child_process', () => ({
  execFile: (file, args, opts, cb) => { events.push('execFile'); (cb || opts)(null, '', '') }
}))
jest.mock('fs-extra', () => ({
  readJson: async () => [{ id: 'reading', title: 'Reading' }],
  pathExists: async () => true
}))
jest.mock('axios', () => ({
  post: async () => ({ data: { data: { token: 't' } } }),
  create: () => ({ get: async () => ({ data: { label: 'Sunrise' } }) })
}))
jest.mock('../scripts/generate-csv-data-sets/generate-csv-data-sets.js', () => async () => {})

const { generateCSV, generateCSVDataSet, listCSVDataSets } = require('./group-csv.js')

const response = () => {
  const res = { body: undefined, statusCode: 200 }
  res.send = (body) => { res.body = body; return res }
  res.status = (code) => { res.statusCode = code; return res }
  return res
}
const name = (url) => url.replace(/^\/csv\//, '')

beforeEach(() => { events.length = 0; posted.length = 0; finds.length = 0 })

describe('single-form export (generateCSV)', () => {
  it('records a type csv doc with the group and both files, before the generator starts', async () => {
    const res = response()
    await generateCSV({ params: { groupId: 'group-sunrise', formId: 'reading' }, originalUrl: '/api/csv/group-sunrise/reading' }, res)
    expect(events).toEqual(['post', 'execFile'])
    const doc = posted[0]
    expect(doc).toMatchObject({ type: 'csv', groupId: 'group-sunrise' })
    expect(doc.files).toEqual([name(res.body.downloadUrl), name(res.body.stateUrl)])
    expect(typeof doc.dateCreated).toBe('number')
  })
})

describe('group dataset (generateCSVDataSet)', () => {
  it('records the zip and its state file, before the generator starts', async () => {
    const res = response()
    await generateCSVDataSet({ params: { groupId: 'group-sunrise' }, body: { formIds: 'reading', selectedYear: '*', selectedMonth: '*' }, originalUrl: '/api/create/csvDataSet/group-sunrise' }, res)
    expect(events).toEqual(['post', 'execFile'])
    expect(posted[0].type).toBeUndefined()
    expect(posted[0].groupId).toBe('group-sunrise')
    expect(posted[0].files).toEqual([name(res.body.downloadUrl), name(res.body.stateUrl)])
    expect(res.body.id).toBe('new-doc')
  })
})

describe('dataset list (listCSVDataSets)', () => {
  it('keeps single-form and all-groups docs out of the group dataset list', async () => {
    await listCSVDataSets({ params: { groupId: 'group-sunrise', pageIndex: '0', pageSize: '5' } }, response())
    expect(finds.length).toBeGreaterThan(0)
    for (const query of finds) {
      expect(query.selector).toEqual({ groupId: 'group-sunrise', type: { $exists: false } })
    }
  })
})
