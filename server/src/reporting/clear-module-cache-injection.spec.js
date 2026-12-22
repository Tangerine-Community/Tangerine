/**
 * The reporting cache teardown: a dangerous database identifier is refused before any command runs,
 * and the password is never passed as an argument.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
// An explicit factory, not the automock: util.promisify() inspects the real execFile's custom
// promisify symbol, and an automocked copy of that symbol never calls back.
jest.mock('child_process', () => ({
  execFile: jest.fn((file, args, opts, cb) => {
    const done = [cb, opts, args].find(a => typeof a === 'function')
    if (done) { done(null, { stdout: '', stderr: '' }) }
  }),
  exec: jest.fn(),
  execSync: jest.fn(),
  spawn: jest.fn(),
  spawnSync: jest.fn(),
  execFileSync: jest.fn()
}))

const childProcess = require('child_process')

const GOOD_DB = 'tangerine_demo'
const EVIL_DBS = [
  'db; DROP DATABASE tangerine_prod',
  'db`whoami`',
  'db$(id)',
  "db' OR '1'='1",
  'db && rm -rf /'
]

// Only what the OS would see in argv — the command name and its arguments. The environment is
// deliberately excluded: MYSQL_PWD is the safe channel, and a process listing does not show it.
function commandArgv () {
  const text = []
  for (const fn of ['exec', 'execSync', 'spawn', 'spawnSync', 'execFile', 'execFileSync']) {
    if (childProcess[fn] && childProcess[fn].mock) {
      for (const call of childProcess[fn].mock.calls) {
        text.push(JSON.stringify(call.slice(0, 2)))
      }
    }
  }
  return text.join(String.fromCharCode(10))
}

function optionsOfLastCall () {
  const calls = (childProcess.execFile && childProcess.execFile.mock ? childProcess.execFile.mock.calls : [])
  const last = calls[calls.length - 1] || []
  return last.find(a => a && typeof a === 'object' && !Array.isArray(a)) || {}
}

// No jest.resetModules() here: a fresh module registry would hand mysql-admin a DIFFERENT
// child_process mock from the one this file holds, and every assertion would see zero calls.
beforeEach(() => {
  jest.clearAllMocks()
  process.env.T_MYSQL_USER = 'root'
  process.env.T_MYSQL_PASSWORD = 'sup3r-s3cret-pw'
  childProcess.execFile.mockImplementation((file, args, opts, cb) => {
    const done = [cb, opts, args].find(a => typeof a === 'function')
    if (done) { done(null, { stdout: '', stderr: '' }) }
  })
})

describe('MySQL admin statements', () => {
  it.each(EVIL_DBS)('refuses the database name %p and runs no command', async (dbName) => {
    const { dropDatabase } = require('./mysql-admin.js')
    await expect(Promise.resolve().then(() => dropDatabase(dbName))).rejects.toThrow(/identifier/i)
    expect(commandArgv()).not.toContain('DROP DATABASE')
  })

  it('never puts the MySQL password in a command argument', async () => {
    const { dropDatabase } = require('./mysql-admin.js')
    await dropDatabase(GOOD_DB)
    expect(commandArgv()).not.toContain('sup3r-s3cret-pw')
    expect(commandArgv()).not.toContain('-p')
  })

  it('passes the password through MYSQL_PWD instead, and still runs the statement', async () => {
    const { dropDatabase } = require('./mysql-admin.js')
    await dropDatabase(GOOD_DB)
    expect(optionsOfLastCall().env.MYSQL_PWD).toBe('sup3r-s3cret-pw')
    expect(commandArgv()).toContain('DROP DATABASE tangerine_demo;')
  })

  it('uses an argument array, never a single shell string', async () => {
    const { dropDatabase } = require('./mysql-admin.js')
    await dropDatabase(GOOD_DB)
    const call = childProcess.execFile.mock.calls[0]
    expect(call[0]).toBe('mysql')
    expect(Array.isArray(call[1])).toBe(true)
    expect(childProcess.exec).not.toHaveBeenCalled()
  })

  it('refuses a dangerous name on createDatabase too', async () => {
    const { createDatabase } = require('./mysql-admin.js')
    await expect(createDatabase('db; DROP DATABASE other')).rejects.toThrow(/identifier/i)
    expect(commandArgv()).not.toContain('CREATE DATABASE')
  })
})
