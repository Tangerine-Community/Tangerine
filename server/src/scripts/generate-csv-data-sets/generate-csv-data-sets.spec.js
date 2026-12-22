/**
 * `datasetsId` must never reach a shell string: the generator zips through execFile and refuses unsafe names,
 * the route refuses them with 400, and the mount is POST behind `sameOriginOnly`.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const execFileCalls = []
const execCalls = []
jest.mock('child_process', () => ({
  exec: (cmd, cb) => { execCalls.push(cmd); cb(null, { stdout: '', stderr: '' }) },
  execFile: (file, args, options, cb) => {
    if (typeof options === 'function') { cb = options }
    execFileCalls.push({ file, args })
    cb(null, { stdout: '', stderr: '' })
  }
}))
jest.mock('fs-extra', () => ({
  readJson: async () => [{ id: 'form-1' }],
  writeFile: (p, data, cb) => cb(null),
  pathExists: async () => false
}))
jest.mock('axios', () => ({ head: async () => ({ status: 200 }) }))
jest.mock('../../groups-list.js', () => async () => ['group-a', 'group-b'])
// The all-groups export records its files in csv_datasets (audit run-1 #18); not what this suite is about.
jest.mock('../../util/csv-files.js', () => ({ CSV_DATASETS: { post: async () => ({ id: 'all' }) } }))
const generated = []
jest.mock('../generate-csv-data-set/generate-csv-data-set', () => async (groupId) => { generated.push(groupId) })

const generateCsvDataSets = require('./generate-csv-data-sets.js')

beforeEach(() => { execFileCalls.length = 0; execCalls.length = 0; generated.length = 0 })

describe('generateCsvDataSets (#16)', () => {
  it('zips every group export with execFile, never a shell', async () => {
    await generateCsvDataSets('2026-11-10')
    expect(generated).toEqual(['group-a', 'group-b'])
    expect(execCalls).toEqual([])
    expect(execFileCalls).toEqual([{
      file: 'zip',
      args: ['/csv/2026-11-10.zip', '/csv/csv-data-sets-2026-11-10-group-a.zip', '/csv/csv-data-sets-2026-11-10-group-b.zip']
    }])
  })

  it.each([['x;touch /tmp/p;'], ['../../etc/x'], ['a b'], [''], [undefined]])('refuses dataset name %j before anything runs', async (name) => {
    await expect(generateCsvDataSets(name)).rejects.toThrow(/invalid/)
    expect(generated).toEqual([])
    expect(execCalls).toEqual([])
    expect(execFileCalls).toEqual([])
  })

  it('refuses a shared template id that would leave the csv-templates database', async () => {
    await expect(generateCsvDataSets('2026-11-10', '../_users/_all_docs')).rejects.toThrow(/invalid/)
    expect(execFileCalls).toEqual([])
  })
})

describe('generateCSVDataSetsRoute (#16)', () => {
  // group-csv.js pulls in the single-set generator (jsdom); mocked above at the require boundary.
  jest.mock('../../db.js', () => jest.fn().mockImplementation(() => ({})))
  const { generateCSVDataSetsRoute } = require('../../routes/group-csv.js')
  const mkRes = () => {
    const res = { statusCode: 200, body: null }
    res.status = (c) => { res.statusCode = c; return res }
    res.send = (b) => { res.body = b; return res }
    return res
  }

  it('starts a generation for a plain name', async () => {
    const res = mkRes()
    await generateCSVDataSetsRoute({ params: { datasetsId: '2026-11-10' } }, res)
    expect(res.statusCode).toBe(200)
    expect(res.body).toEqual({ stateUrl: '/csv/2026-11-10.json', downloadUrl: '/csv/2026-11-10.zip' })
  })

  it.each([[{ datasetsId: 'x;id;' }], [{ datasetsId: '../x' }], [{ datasetsId: '2026', sharedCsvTemplateId: '_design' }]])('refuses %j with 400', async (params) => {
    const res = mkRes()
    await generateCSVDataSetsRoute({ params }, res)
    expect(res.statusCode).toBe(400)
    await new Promise(r => setImmediate(r))
    expect(generated).toEqual([])
  })
})

describe('mount (#16)', () => {
  const src = require('fs').readFileSync(require('path').join(__dirname, '../../express-app.js'), 'utf8')
  const lines = src.split(/\r?\n/).filter(l => l.includes('/api/create/csvDataSets/'))
  it('is a POST behind sameOriginOnly and user1 only', () => {
    expect(lines).toEqual([expect.stringMatching(/^app\.post\('\/api\/create\/csvDataSets\/[^']*', sameOriginOnly, allowIfUser1, generateCSVDataSetsRoute\)$/)])
  })
})
