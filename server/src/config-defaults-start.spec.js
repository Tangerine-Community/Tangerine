// A T_ setting in config.defaults.sh / config.sh reaches the server only if start.sh passes it with
// `--env "T_X=$T_X"`. Setting it in config.sh alone does nothing inside the container.
const fs = require('fs')
const path = require('path')

const ROOT = path.resolve(__dirname, '..', '..')
const read = rel => fs.readFileSync(path.join(ROOT, rel), 'utf8')

// Read by the server, but passing it changes what the server does today; waits for the owner.
const PENDING_OWNER_DECISION = ['T_RECOVERY_ESCROW']

// Settings start.sh does not pass: the MySQL port and the integration worker's own settings.
const NOT_FOR_THIS_CONTAINER = v => v === 'T_MYSQL_PORT' || (v.startsWith('T_INTEGRATION_') && v !== 'T_INTEGRATION_CONTAINER')

// Setting: the default written in config.defaults.sh, the same value the server uses when it is empty.
const LIMITS = {
  T_UPGRADE_TIMEOUT_MINUTES: '15',
  T_SURVEY_MEDIA_RATE: '60',
  T_SURVEY_MEDIA_PENDING_MAX_MB: '2048',
  T_XLSFORM_MAX_ENTRIES: '1000',
  T_XLSFORM_MAX_UNCOMPRESSED: '52428800',
  T_XLSFORM_MAX_RATIO: '100',
  T_XLSFORM_MAX_ROWS: '5000',
  T_XLSFORM_MAX_CELL: '10000'
}

const REMOVED = [
  'T_LANG_DIRECTION', 'T_SYNC_USERNAME', 'T_SYNC_PASSWORD', 'T_COUCHDB_SYNC_4_ALL',
  'T_REGISTRATION_EXPIRY', 'T_SP1_COMPAT_MODE', 'T_REGISTRATION_REQUIRES_LOCATION',
  'T_REGISTRATION_CLAIM_FIELD', 'T_UNIFY_DEVICE_USER_AND_PROFILE', 'T_REPLICATE'
]

function serverSources (dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules') continue
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) serverSources(full, out)
    else if (/\.(js|ts)$/.test(entry.name) && !/\.spec\.(js|ts)$/.test(entry.name)) out.push(full)
  }
  return out
}

const serverText = serverSources(path.join(ROOT, 'server', 'src')).map(f => fs.readFileSync(f, 'utf8')).join('\n')
const readByServer = new Set([...serverText.matchAll(/process\.env(?:\.|\[['"`])(T_[A-Z0-9_]+)/g)].map(m => m[1]))
// Also settings read through a helper: env.T_X, capFromEnv('T_X', fallback). Comment lines do not count.
const code = serverText.split('\n').filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line)).join('\n')
const readAnyWay = new Set([...code.matchAll(/\benv(?:\.|\[['"`])(T_[A-Z0-9_]+)|\w*Env\(\s*['"`](T_[A-Z0-9_]+)/g)].map(m => m[1] || m[2]))
const defaults = read('config.defaults.sh')
const setInDefaults = new Set([...defaults.matchAll(/^(T_[A-Z0-9_]+)=/gm)].map(m => m[1]))
const startSh = read('start.sh')
const passed = new Set([...startSh.matchAll(/--env \\"(T_[A-Z0-9_]+)=\$\1\\"/g)].map(m => m[1]))

describe('config.defaults.sh and start.sh', () => {
  it('start.sh lets CouchDB open 65536 files', () => {
    const couchdbRun = startSh.split('CMD="docker run').find(part => part.includes('couchdb:3'))
    expect(couchdbRun).toMatch(/^\s+--ulimit nofile=65536:65536 \\$/m)
  })

  it('start.sh passes every setting the server reads and config.defaults.sh sets', () => {
    const missing = [...setInDefaults]
      .filter(v => readByServer.has(v) && !passed.has(v) && !PENDING_OWNER_DECISION.includes(v))
      .sort()
    expect(missing).toEqual([])
  })

  it('start.sh passes every setting the server reads, also one missing from config.defaults.sh', () => {
    const missing = [...readAnyWay]
      .filter(v => !startSh.includes(`--env \\"${v}=`) && !PENDING_OWNER_DECISION.includes(v) && !NOT_FOR_THIS_CONTAINER(v))
      .sort()
    expect(missing).toEqual([])
  })

  it.each(Object.entries(LIMITS))('config.defaults.sh sets %s to the server default %s', (name, value) => {
    expect(readAnyWay.has(name)).toBe(true)
    expect(defaults).toMatch(new RegExp(`^${name}="${value}"$`, 'm'))
  })

  it('an empty value, as start.sh passes for a setting that is not set, gives the server default', () => {
    const saved = {}
    for (const v of Object.keys(LIMITS)) { saved[v] = process.env[v]; process.env[v] = '' }
    try {
      jest.isolateModules(() => {
        const { upgradeTimeoutMs } = require('./upgrade/run-pending-upgrades.js')
        const { CAPS } = require('./modules/xlsform/lib/workbook-guard.js')
        expect(upgradeTimeoutMs(process.env)).toBe(15 * 60 * 1000)
        expect(CAPS).toMatchObject({ maxEntries: 1000, maxUncompressed: 52428800, maxRatio: 100, maxRows: 5000, maxCell: 10000 })
      })
    } finally {
      for (const [v, old] of Object.entries(saved)) { if (old === undefined) delete process.env[v]; else process.env[v] = old }
    }
    expect(serverText).toContain('parseInt(process.env.T_SURVEY_MEDIA_RATE, 10) || 60')
    expect(serverText).toContain('(Number(process.env.T_SURVEY_MEDIA_PENDING_MAX_MB) || 2048)')
  })

  it('admits: a known setting is both set and passed', () => {
    expect(setInDefaults.has('T_UPLOAD_MAX_BYTES')).toBe(true)
    expect(passed.has('T_UPLOAD_MAX_BYTES')).toBe(true)
  })

  it('documents with a default every setting the server reads', () => {
    for (const v of ['T_BODY_LIMIT', 'T_BODY_LIMIT_LARGE', 'T_UPLOAD_INFLATED_LIMIT_BYTES', 'T_CLAIM_ATTEMPT_MAX',
      'T_CLAIM_ATTEMPT_WINDOW_MS', 'T_RATE_LIMIT_XLSFORM_READ_MAX', 'T_RATE_LIMIT_XLSFORM_CHECK_MAX',
      'T_RATE_LIMIT_XLSFORM_WRITE_MAX', 'T_SECRETS_KEY', 'T_SECRETS_KEY_FILE', 'T_SESSION_JWT_SECRET_FILE',
      'T_DEVICE_JWT_SECRET_FILE', 'T_DEVICE_GROUPLESS_TOKEN_CUTOFF', 'T_ROSTER_PAGE_SIZE', 'T_ROSTER_MAX_DOCS',
      'T_COUCHDB_SHARDS', 'T_MYSQL_MULTI_PARTICIPANT_SCHEMA']) {
      expect([v, setInDefaults.has(v)]).toEqual([v, true])
    }
  })

  it('the MySQL host port comes from T_MYSQL_PORT_MAPPING, not a fixed -p; T_MYSQL_PORT is gone (the server uses 3306)', () => {
    const mysqlStart = read('mysql-start-container.sh')
    expect(defaults).toMatch(/^T_MYSQL_PORT_MAPPING="-p 3306:3306"$/m)
    expect(mysqlStart).toMatch(/ \$T_MYSQL_PORT_MAPPING /)
    expect(mysqlStart).not.toMatch(/-p [0-9"$]/)
    expect([setInDefaults.has('T_MYSQL_PORT'), startSh.includes('T_MYSQL_PORT=')]).toEqual([false, false])
  })

  it('no longer carries settings nothing reads', () => {
    for (const v of REMOVED) {
      expect([v, setInDefaults.has(v), readByServer.has(v), startSh.includes(v)]).toEqual([v, false, false, false])
    }
  })

  it('passes T_INTEGRATION_CONTAINER (default false) so the Modules page knows the integration worker is set up', () => {
    expect(defaults).toMatch(/^T_INTEGRATION_CONTAINER="false"$/m)
    expect(passed.has('T_INTEGRATION_CONTAINER')).toBe(true)
  })
})
