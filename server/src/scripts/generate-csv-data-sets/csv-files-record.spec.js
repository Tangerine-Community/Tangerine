/**
 * The /csv gate admits only files listed in a `csv_datasets` doc; the generators must record each
 * per-form CSV (and state file), and generate-csv-data-sets one `allGroups` doc.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))

const events = []
const added = []
const posted = []
jest.mock('../../util/csv-files.js', () => ({
  addCsvFiles: async (owner, names) => { events.push(`add ${owner}`); added.push([owner, names]); return true },
  CSV_DATASETS: { post: async (doc) => { events.push('post'); posted.push(doc); return { id: 'all' } } }
}))
jest.mock('child_process', () => {
  const { EventEmitter } = require('events')
  return {
    execFile: (file, args, opts, cb) => { events.push(`execFile ${args[2] || args[0]}`); (cb || opts)(null, '', '') },
    spawn: () => { const child = new EventEmitter(); setImmediate(() => child.emit('close', 0)); return child }
  }
})
const written = {}
jest.mock('fs-extra', () => ({
  writeFile: (p, data, cb) => { written[p] = data; cb(null) },
  readJson: async () => [{ id: 'reading', title: 'Reading' }],
  readJSON: async (p) => ({ complete: true, outputPath: p.replace('.state.json', '.csv') }),
  pathExists: async () => true
}))
jest.mock('axios', () => ({
  post: async () => ({ data: { data: { token: 't' } } }),
  create: () => ({ get: async () => ({ data: { label: 'Sunrise' } }) })
}))
jest.mock('../../groups-list.js', () => async () => ['group-sunrise', 'group-harbour'])

beforeEach(() => { events.length = 0; added.length = 0; posted.length = 0 })

describe('generate-csv-data-set', () => {
  const generateCsvDataSet = require('../generate-csv-data-set/generate-csv-data-set.js')

  it('adds each per-form CSV and its state file to the doc that lists the zip, before generating it', async () => {
    await generateCsvDataSet('group-sunrise', ['reading'], '/csv/Sunrise-1.zip')
    expect(added.length).toBe(1)
    const [owner, names] = added[0]
    expect(owner).toBe('Sunrise-1.zip')
    expect(names).toHaveLength(2)
    expect(names[0]).toMatch(/^Sunrise-Reading-\d+\.csv$/)
    expect(names[1]).toBe(names[0].replace('.csv', '.state.json'))
    const csvRun = events.findIndex(e => e.startsWith('execFile /csv/Sunrise-Reading-'))
    expect(csvRun).toBeGreaterThan(events.indexOf('add Sunrise-1.zip'))
  })
})

describe('generate-csv-data-sets (all groups)', () => {
  const generateCsvDataSets = require('./generate-csv-data-sets.js')

  it('records one allGroups doc listing the zip, its state, and each group zip and state, before generating', async () => {
    await generateCsvDataSets('monthly')
    expect(posted).toHaveLength(1)
    expect(posted[0]).toMatchObject({ type: 'csv-all-groups', allGroups: true })
    expect(posted[0].groupId).toBeUndefined()
    expect(posted[0].files).toEqual([
      'monthly.zip', 'monthly.json',
      'csv-data-sets-monthly-group-sunrise.zip', 'csv-data-sets-monthly-group-sunrise.state.json',
      'csv-data-sets-monthly-group-harbour.zip', 'csv-data-sets-monthly-group-harbour.state.json'
    ])
    expect(events[0]).toBe('post')
    // Each group's per-form CSVs are then added to the same doc, found by the group zip's name.
    expect(added.map(a => a[0])).toEqual(['csv-data-sets-monthly-group-sunrise.zip', 'csv-data-sets-monthly-group-harbour.zip'])
  })
})
