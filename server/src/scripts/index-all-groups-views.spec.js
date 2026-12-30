/**
 * index-all-groups-views names the indexes it could not build and exits 1, so a run with gaps is not taken for a full one.
 */
const http = require('http')
const path = require('path')
const { spawn } = require('child_process')

const SCRIPT = path.join(__dirname, 'index-all-groups-views.js')

async function runAgainst (answer) {
  const server = http.createServer((req, res) => {
    const [status, body] = answer(req.url)
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  const env = { ...process.env, T_COUCHDB_ENDPOINT: `http://admin:s3cret@127.0.0.1:${server.address().port}/` }
  const child = spawn(process.execPath, [SCRIPT], { env })
  let output = ''
  child.stdout.on('data', data => { output += data })
  child.stderr.on('data', data => { output += data })
  const code = await new Promise(resolve => child.on('close', resolve))
  await new Promise(resolve => server.close(resolve))
  return { code, output }
}

const couch = (view) => (url) => {
  if (url.startsWith('/_all_dbs')) return [200, ['group-a']]
  if (url.startsWith('/_active_tasks')) return [200, []]
  if (url.includes('/_all_docs')) return [200, { rows: [{ id: '_design/one', doc: { views: { one: {} } } }] }]
  return view
}

describe('index-all-groups-views', () => {
  it('exits 0 and says every index is built', async () => {
    const { code, output } = await runAgainst(couch([200, { rows: [] }]))
    expect(output).toMatch(/done: all indexes built/)
    expect(code).toBe(0)
  }, 30000)

  it('exits 1 and names the index it skipped', async () => {
    const { code, output } = await runAgainst(couch([500, { error: 'emfile' }]))
    expect(output).toMatch(/NOT BUILT, 1 skipped/)
    expect(output).toMatch(/^ {2}\/group-a\/_design\/one\/_view\/one\?limit=0$/m)
    expect(output).not.toMatch(/s3cret/)
    expect(code).toBe(1)
  }, 30000)
})
