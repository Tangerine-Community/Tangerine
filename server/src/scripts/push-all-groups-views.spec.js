/**
 * push-all-groups-views tries a group with a failed view or index again after the others, then names what is still
 * missing and exits 1. The real script runs against a small CouchDB stand-in, without the waits between tries.
 */
const http = require('http')

const mockInsert = jest.fn()
jest.mock('../groups-list.js', () => async () => ['group-a', 'group-b'])
jest.mock('../insert-group-views.js', () => mockInsert)
jest.mock('./lib/prewarm-views.js', () => {
  const real = jest.requireActual('./lib/prewarm-views.js')
  const fast = options => ({ ...options, sleep: async () => {}, log: () => {} })
  return Object.assign(options => real(fast(options)), {
    createFetch: options => real.createFetch(fast(options)),
    buildView: (options, ...rest) => real.buildView(fast(options), ...rest)
  })
})

const VIEW = group => `/${group}/_design/one/_view/one?limit=0`
const result = (over = {}) => ({ written: 0, unchanged: 1, failed: 0, ...over })
let server

/** Runs the script. `refuse` maps a view path to how many times CouchDB answers it with 500. */
async function run ({ refuse = {}, args = [] } = {}) {
  const left = { ...refuse }
  server = http.createServer((req, res) => {
    const answer = () => {
      if (req.url.startsWith('/_all_dbs')) return [200, ['group-a', 'group-b']]
      if (req.url.startsWith('/_active_tasks')) return [200, []]
      if (req.url.includes('/_all_docs')) return [200, { rows: [{ id: '_design/one', doc: { views: { one: {} } } }] }]
      if (req.url.includes('/_changes')) return [200, { results: [] }]
      if (left[req.url] > 0) { left[req.url]--; return [500, { error: 'emfile' }] }
      return [200, { sizes: { external: 1 }, rows: [] }]
    }
    const [status, body] = answer()
    res.writeHead(status, { 'Content-Type': 'application/json' })
    res.end(JSON.stringify(body))
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  process.env.T_COUCHDB_ENDPOINT = `http://admin:s3cret@127.0.0.1:${server.address().port}/`
  process.argv = ['node', 'push-all-groups-views', ...args]
  process.exitCode = undefined
  const lines = []
  const ended = new Promise(resolve => {
    const keep = text => { lines.push(String(text)); if (/^(done|NOT DONE|--active-days)/.test(text)) resolve() }
    jest.spyOn(console, 'log').mockImplementation(keep)
    jest.spyOn(console, 'error').mockImplementation(keep)
  })
  jest.isolateModules(() => require('./push-all-groups-views.js'))
  await ended
  await new Promise(resolve => setImmediate(resolve))
  return { code: process.exitCode, output: lines.join('\n') }
}

const { argv, exitCode } = process
const endpoint = process.env.T_COUCHDB_ENDPOINT
beforeEach(() => mockInsert.mockReset().mockResolvedValue(result()))
afterEach(async () => {
  jest.restoreAllMocks()
  Object.assign(process, { argv, exitCode })
  if (endpoint === undefined) { delete process.env.T_COUCHDB_ENDPOINT } else { process.env.T_COUCHDB_ENDPOINT = endpoint }
  server.closeAllConnections()
  await new Promise(resolve => server.close(resolve))
})
const groupsDone = () => mockInsert.mock.calls.map(([group]) => group)

it('does each group once and says done when everything is built', async () => {
  const { code, output } = await run()
  expect(groupsDone()).toEqual(['group-a', 'group-b'])
  expect(output).toMatch(/^ok {3}1\/2 group-a: /m)
  expect(output).toMatch(/^done$/m)
  expect(code).toBeUndefined()
})

it('tries a group with a refused index again after the others, and succeeds', async () => {
  const { code, output } = await run({ refuse: { [VIEW('group-a')]: 3 } })
  expect(groupsDone()).toEqual(['group-a', 'group-b', 'group-a'])
  expect(output).toMatch(/^FAIL 1\/2 group-a: .*1 not indexed/m)
  expect(output).toMatch(/^ok {3}1\/1 group-a: /m)
  expect(output).toMatch(/^done$/m)
  expect(code).toBeUndefined()
})

it('names an index CouchDB still refuses and exits 1, without the password', async () => {
  const { code, output } = await run({ refuse: { [VIEW('group-a')]: Infinity } })
  expect(groupsDone()).toEqual(['group-a', 'group-b', 'group-a'])
  expect(output).toContain(`NOT DONE, 1 group(s). Fix the cause, then run this command again:\n  group-a: ${VIEW('group-a')}`)
  expect(output).not.toMatch(/^done$/m)
  expect(output).not.toMatch(/s3cret/)
  expect(code).toBe(1)
})

it('tries a group again when a view could not be written, and names it when it fails twice', async () => {
  mockInsert.mockImplementation(async group => result(group === 'group-b' ? { unchanged: 0, failed: 1 } : {}))
  const { code, output } = await run()
  expect(groupsDone()).toEqual(['group-a', 'group-b', 'group-b'])
  expect(output).toMatch(/^ {2}group-b: 1 view\(s\) not written/m)
  expect(code).toBe(1)
})

it('refuses a wrong option before it touches a group', async () => {
  const { code } = await run({ args: ['--active-days', '0'] })
  expect(mockInsert).not.toHaveBeenCalled()
  expect(code).toBe(1)
})
