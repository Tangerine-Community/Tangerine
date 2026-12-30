/** generate-csv, run as the server runs it: the Spreadsheet Template decides the columns, `_id` included (#3253). */
const fs = require('fs')
const http = require('http')
const os = require('os')
const path = require('path')
const { spawn } = require('child_process')

const COLUMNS = [{ key: '_id', header: '_id' }, { key: 'form-a.s1.name', header: 'name' }, { key: 'form-a.s1.age', header: 'age' }]
const RECORD = { _id: 'k1', formId: 'form-a', 'form-a.s1.name': 'Ana', 'form-a.s1.age': '7' }
let folder, server

beforeEach(async () => {
  folder = fs.mkdtempSync(path.join(os.tmpdir(), 'generate-csv-'))
  server = http.createServer((req, res) => {
    const url = new URL(req.url, 'http://couch')
    const send = (status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)) }
    if (url.pathname.endsWith('/_view/resultsByGroupFormId')) {
      return send(200, { rows: url.searchParams.get('startkey_docid') ? [] : [{ id: 'k1', key: 'form-a', doc: RECORD }] })
    }
    if (/\/g-reporting\/form-a$/.test(url.pathname)) return send(200, { _id: 'form-a', _rev: '1-x', columnHeaders: COLUMNS })
    if (/^\/+[^/]+\/?$/.test(url.pathname)) return send(200, { db_name: 'x' })
    send(404, { error: 'not_found', reason: 'missing' })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
})
afterEach(async () => {
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
  fs.rmSync(folder, { recursive: true, force: true })
})

/** @returns {Promise<string[]>} the lines of the CSV file */
async function exportWith (...template) {
  const file = path.join(folder, 'out.csv')
  const env = { ...process.env, T_COUCHDB_ENDPOINT: `http://127.0.0.1:${server.address().port}/` }
  const child = spawn(process.execPath, [path.join(__dirname, 'bin.js'), 'g-reporting', 'form-a', file, '5', '0', '', '', ...template], { env })
  let errors = ''
  child.stderr.on('data', data => { errors += data })
  const code = await new Promise(resolve => child.on('close', resolve))
  expect({ code, errors }).toEqual({ code: 0, errors: '' })
  expect(JSON.parse(fs.readFileSync(path.join(folder, 'out.state.json'), 'utf8')).complete).toBe(true)
  return fs.readFileSync(file, 'utf8').trim().split(/\r?\n/)
}

it('a template without _id exports no _id column', async () => {
  expect(await exportWith('name,age')).toEqual(['"name","age"', '"Ana","7"'])
}, 30000)

it('a template with _id exports it once', async () => {
  expect(await exportWith('_id,age')).toEqual(['"_id","age"', '"k1","7"'])
}, 30000)

it('without a template, _id is the first column', async () => {
  const [headers, row] = await exportWith()
  expect(headers).toMatch(/^"_id",/)
  expect(row).toMatch(/^"k1",/)
  expect(row.split(',')).toHaveLength(headers.split(',').length)
}, 30000)
