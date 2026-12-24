// The CSV export must page the resultsByGroupFormId view by last doc id, never `skip=N` (quadratic).
// The fake view behaves like CouchDB: rows sorted by (key, docid) and every skipped row counted.
jest.mock('axios')
const axios = require('axios')
const fs = require('fs')
const os = require('os')
const path = require('path')

process.env.T_COUCHDB_ENDPOINT = 'http://couch'
const { runBatch, exportColumns } = require('./batch.js')

const KEY = 'form-a'
function makeView(docIds) {
  const rows = docIds.map(id => ({ key: KEY, id, doc: { _id: id, formId: KEY, name: `n-${id}` } }))
  rows.push({ key: 'form-b', id: 'zz', doc: { _id: 'zz', formId: 'form-b', name: 'other' } })
  rows.sort((a, b) => (a.key + a.id).localeCompare(b.key + b.id))
  const view = { rowsRead: 0, calls: [] }
  axios.get.mockImplementation(async (url, options = {}) => {
    const q = Object.assign({}, Object.fromEntries(new URL(url).searchParams), options.params || {})
    view.calls.push(q)
    let matching = q.keys
      ? rows.filter(r => JSON.parse(q.keys).includes(r.key))
      : rows.filter(r => r.key >= JSON.parse(q.startkey) && r.key <= JSON.parse(q.endkey))
    if (q.startkey_docid) matching = matching.filter(r => r.id >= q.startkey_docid)
    const skip = parseInt(q.skip || 0)
    const page = matching.slice(skip, skip + parseInt(q.limit))
    view.rowsRead += skip + page.length
    return { data: { rows: page } }
  })
  return view
}

async function exportAll(docIds, batchSize) {
  const view = makeView(docIds)
  const outputPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'csv-')), 'out.csv')
  fs.writeFileSync(outputPath, '_id,name')
  let state = { dbName: 'g-reporting', formId: KEY, outputPath, batchSize, skip: 0, complete: false, headersKeys: ['name'] }
  for (let i = 0; i < 100 && !state.complete; i++) state = await runBatch(state)
  return { view, state, lines: fs.readFileSync(outputPath, 'utf-8').split('\n') }
}

describe('generate-csv batch', () => {
  beforeEach(() => axios.get.mockReset())

  it('writes a formula-looking answer as text, not a live formula (run-3 #26)', async () => {
    const rows = [{ key: KEY, id: 'f1', doc: { _id: 'f1', formId: KEY, name: '=HYPERLINK("http://x","y")' } }]
    axios.get.mockImplementation(async (url, options = {}) => {
      const q = Object.assign({}, Object.fromEntries(new URL(url).searchParams), options.params || {})
      return { data: { rows: q.startkey_docid ? [] : rows } }
    })
    const outputPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'csv-')), 'out.csv')
    fs.writeFileSync(outputPath, '_id,name')
    let state = { dbName: 'g-reporting', formId: KEY, outputPath, batchSize: 5, skip: 0, complete: false, headersKeys: ['name'] }
    for (let i = 0; i < 5 && !state.complete; i++) state = await runBatch(state)
    expect(fs.readFileSync(outputPath, 'utf-8').split('\n')[1]).toBe(`"f1","'=HYPERLINK(""http://x"",""y"")"`)
  })

  // #3854: a skipped section is marked SKIPPED, unless the group exports disabled fields.
  describe('a skipped section', () => {
    const KEYS = ['form-a.s1.q1', 'form-a.s2.q2']
    const doc = { _id: 'k1', formId: KEY, s1_disabled: '', s2_disabled: 'true', 'form-a.s1.q1': 'yes', 'form-a.s2.q2': 'old answer' }
    let marker
    beforeEach(() => { marker = process.env.T_REPORTING_MARK_SKIPPED_WITH; process.env.T_REPORTING_MARK_SKIPPED_WITH = 'SKIPPED' })
    afterEach(() => { if (marker === undefined) { delete process.env.T_REPORTING_MARK_SKIPPED_WITH } else { process.env.T_REPORTING_MARK_SKIPPED_WITH = marker } })

    async function exportRow (groupConfigurationDoc) {
      axios.get.mockResolvedValueOnce({ data: { rows: [{ key: KEY, id: doc._id, doc }] } })
      const outputPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'csv-')), 'out.csv')
      fs.writeFileSync(outputPath, '')
      await runBatch({ dbName: 'g-reporting', formId: KEY, outputPath, batchSize: 5, skip: 0, complete: false, headersKeys: KEYS, groupConfigurationDoc })
      return fs.readFileSync(outputPath, 'utf-8').split('\n')[1]
    }

    it('marks its answers and leaves the other section alone', async () => {
      expect(await exportRow()).toBe('"k1","yes","SKIPPED"')
    })

    it('keeps its answers when the group exports disabled fields', async () => {
      expect(await exportRow({ outputDisabledFieldsToCSV: true })).toBe('"k1","yes","old answer"')
    })
  })

  it('exports every row exactly once across batches', async () => {
    const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7']
    const { state, lines } = await exportAll(ids, 3)
    expect(state.complete).toBe(true)
    expect(lines.slice(1)).toEqual(ids.map(id => `"${id}","n-${id}"`))
    // The editor treats a falsy skip as "nothing to download".
    expect(state.skip).toBe(ids.length)
  })

  it('reads each view row a bounded number of times, not once per earlier batch', async () => {
    const ids = Array.from({ length: 200 }, (_, i) => `d${String(i).padStart(4, '0')}`)
    const { view } = await exportAll(ids, 10)
    // Keyset paging reads each row about once (plus one overlap row per batch).
    // skip paging reads ~ n^2 / (2 * batchSize) = 2000+ rows here.
    expect(view.rowsRead).toBeLessThanOrEqual(ids.length * 2)
  })

  it('bin.js runs batches in-process instead of spawning a node per batch', () => {
    const bin = fs.readFileSync(path.join(__dirname, 'bin.js'), 'utf-8')
    expect(bin).not.toMatch(/\bexec\(/)
    expect(bin).toMatch(/require\('\.\/batch\.js'\)/)
  })

  it('does not drop a row when the last doc of a batch was deleted before the next batch', async () => {
    const ids = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6']
    const view = makeView(ids)
    const outputPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'csv-')), 'out.csv')
    fs.writeFileSync(outputPath, '_id,name')
    let state = { dbName: 'g-reporting', formId: KEY, outputPath, batchSize: 3, skip: 0, complete: false, headersKeys: ['name'] }
    state = await runBatch(state)
    makeView(ids.filter(id => id !== 'a3'))
    for (let i = 0; i < 10 && !state.complete; i++) state = await runBatch(state)
    const lines = fs.readFileSync(outputPath, 'utf-8').split('\n')
    expect(lines.slice(1).map(l => l.split(',')[0])).toEqual(['"a1"', '"a2"', '"a3"', '"a4"', '"a5"', '"a6"'])
  })

  // #3253: a Spreadsheet Template decides whether _id is exported.
  describe('the _id column', () => {
    const COLUMNS = [{ key: '_id', header: '_id' }, { key: 'form-a.s1.name', header: 'name' }, { key: 'form-a.s1.age', header: 'age' }]
    const doc = { _id: 'k1', formId: KEY, 'form-a.s1.name': 'Ana', 'form-a.s1.age': '7' }

    async function exportWith (template) {
      axios.get.mockResolvedValueOnce({ data: { rows: [{ key: KEY, id: doc._id, doc }] } })
      const outputPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'csv-')), 'out.csv')
      fs.writeFileSync(outputPath, '')
      const columns = exportColumns(COLUMNS, template)
      await runBatch({ dbName: 'g-reporting', formId: KEY, outputPath, batchSize: 5, skip: 0, complete: false, ...columns })
      return { headers: columns.headers, row: fs.readFileSync(outputPath, 'utf-8').split('\n')[1] }
    }

    it('is left out when the template does not have it', async () => {
      expect(await exportWith(['name', 'age'])).toEqual({ headers: ['name', 'age'], row: '"Ana","7"' })
    })

    it('is there once when the template has it', async () => {
      expect(await exportWith(['_id', 'age'])).toEqual({ headers: ['_id', 'age'], row: '"k1","7"' })
    })

    it('stays first when there is no template', async () => {
      const { headers, row } = await exportWith([])
      expect(headers[0]).toBe('_id')
      expect(headers).toEqual(expect.arrayContaining(['name', 'age']))
      expect(row.startsWith('"k1",')).toBe(true)
      expect(row.split(',')).toHaveLength(headers.length)
    })

    it.each(['attendance', 'scores', 'behavior'])('is left out of a legacy %s list too', async (type) => {
      const list = { attendance: 'attendanceList', scores: 'scoreList', behavior: 'studentBehaviorList' }[type]
      axios.get.mockResolvedValueOnce({ data: { rows: [{ key: KEY, id: 'k2', doc: { _id: 'k2', type, [list]: [{ 'form-a.s1.name': 'Ben' }] } }] } })
      const outputPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'csv-')), 'out.csv')
      fs.writeFileSync(outputPath, '')
      await runBatch({ dbName: 'g-reporting', formId: KEY, outputPath, batchSize: 5, skip: 0, complete: false, ...exportColumns(COLUMNS, ['name']) })
      expect(fs.readFileSync(outputPath, 'utf-8').split('\n')[1]).toBe('"Ben"')
    })
  })
})
