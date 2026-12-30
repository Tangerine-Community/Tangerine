/**
 * start.sh, run under bash with `docker` replaced by a recorder: what it starts, in which order and with which options.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { spawnSync } = require('child_process')

const REPO = path.join(__dirname, '../..')
const GIT_BASH = 'C:\\Program Files\\Git\\bin\\bash.exe'
const BASH = process.platform === 'win32' ? (fs.existsSync(GIT_BASH) ? GIT_BASH : null) : 'bash'
const describeIfBash = BASH ? describe : describe.skip
const WORKER = 'server/src/modules/integration/container'
const posix = p => p.replace(/\\/g, '/')
let root

const write = (file, text) => {
  const target = path.join(root, file)
  fs.mkdirSync(path.dirname(target), { recursive: true })
  fs.writeFileSync(target, text.replace(/\r/g, ''), { mode: 0o755 })
}
const copy = file => write(file, fs.readFileSync(path.join(REPO, file), 'utf8'))

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'start-sh-'))
  for (const file of ['start.sh', 'config.defaults.sh', `${WORKER}/start-container.sh`, `${WORKER}/config.defaults.sh`]) copy(file)
  // One line per call, arguments separated by `|`. DOCKER_FAIL names a subcommand that fails.
  write('stubs/docker', '#!/bin/bash\n(IFS="|"; echo "$*" | tr "\\n" " "; echo) >> "$DOCKER_LOG"\n[ "$1" != "$DOCKER_FAIL" ]\n')
  write('stubs/sleep', '#!/bin/bash\n')
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

function start ({ config = '', fail = '' } = {}) {
  write('config.sh', `T_COUCHDB_USER_ADMIN_NAME="admin"\nT_COUCHDB_USER_ADMIN_PASS="s3cret"\n${config}\n`)
  const log = path.join(root, 'docker.log')
  const ran = spawnSync(BASH, ['-c', 'export PATH="$(cygpath -u "$STUBS" 2>/dev/null || echo "$STUBS"):$PATH"; exec bash ./start.sh v9.9.9'], {
    cwd: root, encoding: 'utf8', timeout: 60000,
    env: { ...process.env, STUBS: posix(path.join(root, 'stubs')), DOCKER_LOG: posix(log), DOCKER_FAIL: fail }
  })
  const calls = fs.readFileSync(log, 'utf8').trim().split('\n').map(line => line.split('|'))
  const runs = calls.filter(([command]) => command === 'run')
  return { code: ran.status, output: ran.stdout + ran.stderr, runs, names: runs.map(run => run[run.indexOf('--name') + 1]) }
}

describeIfBash('start.sh', () => {
  it('starts CouchDB, which may open 65536 files, then Tangerine at the given version', () => {
    const { code, runs, names } = start()
    expect(code).toBe(0)
    expect(names).toEqual(['couchdb', 'tangerine'])
    expect(runs[0].slice(runs[0].indexOf('--ulimit')).slice(0, 2)).toEqual(['--ulimit', 'nofile=65536:65536'])
    expect(runs[0].at(-1).trim()).toBe('couchdb:3.3.3')
    expect(runs[1]).toEqual(expect.arrayContaining(['--link', 'couchdb:couchdb', 'T_VERSION=v9.9.9']))
    expect(runs[1].at(-1).trim()).toBe('tangerine/tangerine:v9.9.9')
  }, 60000)

  it('starts the integration worker last, linked to the CouchDB container', () => {
    const { code, runs, names } = start({ config: 'T_INTEGRATION_CONTAINER="true"\nT_COUCHDB_CONTAINER_NAME="hub-couchdb"' })
    expect(code).toBe(0)
    expect(names.slice(0, 2)).toEqual(['hub-couchdb', 'tangerine'])
    expect(names).toHaveLength(3)
    expect(runs[2]).toEqual(expect.arrayContaining(['--link', 'hub-couchdb:couchdb']))
  }, 60000)

  it('stops before Tangerine when CouchDB does not see its data folder', () => {
    const { code, output, names } = start({ fail: 'exec' })
    expect(code).toBe(1)
    expect(names).toEqual(['couchdb'])
    expect(output).toMatch(/Tangerine not started/)
  }, 60000)
})
