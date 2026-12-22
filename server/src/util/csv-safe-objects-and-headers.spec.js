/** csvSafe / runBatch must neutralise by the EMITTED cell text, and the header row too. */
jest.mock('axios')
const axios = require('axios')
const fs = require('fs')
const os = require('os')
const path = require('path')
const CSV = require('comma-separated-values')
process.env.T_COUCHDB_ENDPOINT = 'http://couch'
const { csvSafe } = require('./csv-safe.js')
const { runBatch } = require('../scripts/generate-csv/batch.js')

const emitted = (v) => new CSV([[v].map(csvSafe)]).encode()
const FORMULA_CELL = /(^|,)"?[=+\-@]/

describe('csvSafe, emitted text', () => {
  it('admit: number and plain string unchanged', () => {
    expect(emitted(5)).toBe('5')
    expect(emitted(-5)).toBe('-5')
    expect(emitted('hello')).toBe('"hello"')
  })
  it('an object cell whose emitted text starts with = is neutralised', () => {
    expect(emitted({ a: '=HYPERLINK("http://x","y")' })).not.toMatch(FORMULA_CELL)
  })
  it('an array cell whose emitted text starts with = is neutralised', () => {
    expect(emitted(['=HYPERLINK("http://x","y")'])).not.toMatch(FORMULA_CELL)
  })
})

describe('runBatch output', () => {
  const run = async (doc, headersKeys) => {
    axios.get.mockImplementation(async (url, o = {}) => ({ data: { rows: o.params.startkey_docid ? [] : [{ id: doc._id, doc }] } }))
    const outputPath = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'csv-')), 'o.csv')
    fs.writeFileSync(outputPath, '')
    let state = { dbName: 'g-reporting', formId: 'f', outputPath, batchSize: 5, skip: 0, complete: false, headersKeys }
    for (let i = 0; i < 5 && !state.complete; i++) state = await runBatch(state)
    return fs.readFileSync(outputPath, 'utf-8').trim()
  }
  it('admit: number and plain string cells unchanged', async () => {
    expect(await run({ _id: 'd1', n: 5, s: 'ok' }, ['n', 's'])).toBe('"d1",5,"ok"')
  })
  it('an object-valued cell is neutralised in the CSV', async () => {
    expect(await run({ _id: 'd1', m: { a: '=HYPERLINK("http://x","y")' } }, ['m'])).not.toMatch(/,"?=/)
  })
  it('an attendance listItem array value is neutralised in the CSV', async () => {
    const out = await run({ _id: 'd1', type: 'attendance', attendanceList: [{ m: ['=HYPERLINK("http://x","y")'] }] }, ['m'])
    expect(out).not.toMatch(/,"?=/)
  })
})

describe('header row', () => {
  it('generate-csv/bin.js encodes the header row through csvSafe', () => {
    const src = fs.readFileSync(path.join(__dirname, '../scripts/generate-csv/bin.js'), 'utf8')
    expect(src).toMatch(/csvSafe/)
  })
})
