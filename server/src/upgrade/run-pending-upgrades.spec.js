/**
 * Upgrade scripts from v3.50.1 on run by themselves at server start, before the server listens,
 * each once, in version order. A script that already ran by hand is detected (v3.50.1, v3.50.2) or
 * recorded; a failure stops the run, is not recorded, and is retried at the next start.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')
const { listUpgrades, runPendingUpgrades, ranV3501, ranV3502 } = require('./run-pending-upgrades.js')

const memoryStore = (initial = {}) => {
  const state = { ran: { ...initial } }
  return { state, read: async () => ({ ...state.ran }), record: async (file, entry) => { state.ran[file] = entry } }
}
const quiet = () => { const lines = []; return { lines, log: (line) => lines.push(line) } }

describe('listUpgrades', () => {
  it('lists v3.50.1 and later in version order, and nothing else', () => {
    const files = ['v3.11.0.js', 'v3.50.0.js', 'v3.50.10.js', 'v3.50.2.js', 'v3.50.1.js', 'v3.51.0.js', 'v3.50.3.js',
      'grant-csv-download.spec.js', 'run-pending-upgrades.js', 'v4.0.0.js', 'v3.50.3.js.bak']
    expect(listUpgrades(files)).toEqual(['v3.50.1.js', 'v3.50.2.js', 'v3.50.3.js', 'v3.50.10.js', 'v3.51.0.js', 'v4.0.0.js'])
  })
  // A release-candidate re-run (owner 12-01): a -suffix after the version runs right after that version, once.
  it('lists vX.Y.Z-<tag>.js right after vX.Y.Z.js', () => {
    const files = ['v3.50.4.js', 'v3.50.3-rc5.js', 'v3.50.3.js', 'v3.50.3-rc5.spec.js', 'v3.50.3-.js']
    expect(listUpgrades(files)).toEqual(['v3.50.3.js', 'v3.50.3-rc5.js', 'v3.50.4.js'])
  })
  it('picks up the rc-5 dashboard re-copy from this folder', () => {
    expect(listUpgrades(fs.readdirSync(__dirname))).toContain('v3.50.3-rc5.js')
    expect(listUpgrades(fs.readdirSync(__dirname))).toContain('v3.50.3-rc5guard.js')
  })
})

describe('runPendingUpgrades', () => {
  const files = ['v3.50.1.js', 'v3.50.2.js', 'v3.50.3.js']

  it('runs every script not yet recorded, in order, and records each one', async () => {
    const store = memoryStore()
    const ran = []
    const { log } = quiet()
    const result = await runPendingUpgrades({ files, store, run: async (f) => { ran.push(f); return true }, detectors: {}, log })
    expect(ran).toEqual(files)
    expect(Object.keys(store.state.ran)).toEqual(files)
    expect(store.state.ran['v3.50.3.js'].how).toBe('ran')
    expect(result).toEqual({ ran: files, detected: [], failed: [] })
  })

  it('skips a recorded script, and runs nothing at all on a second start', async () => {
    const store = memoryStore({ 'v3.50.1.js': { how: 'ran' } })
    const ran = []
    await runPendingUpgrades({ files, store, run: async (f) => { ran.push(f); return true }, detectors: {}, log: () => {} })
    expect(ran).toEqual(['v3.50.2.js', 'v3.50.3.js'])
    ran.length = 0
    await runPendingUpgrades({ files, store, run: async (f) => { ran.push(f); return true }, detectors: {}, log: () => {} })
    expect(ran).toEqual([])
  })

  it('records a script its detector says already ran by hand, without running it', async () => {
    const store = memoryStore()
    const ran = []
    const { lines, log } = quiet()
    const result = await runPendingUpgrades({ files, store, run: async (f) => { ran.push(f); return true }, detectors: { 'v3.50.1.js': async () => true, 'v3.50.2.js': async () => false }, log })
    expect(ran).toEqual(['v3.50.2.js', 'v3.50.3.js'])
    expect(store.state.ran['v3.50.1.js'].how).toBe('detected')
    expect(result.detected).toEqual(['v3.50.1.js'])
    expect(lines.join('\n')).toMatch(/v3\.50\.1\.js.*already ran/)
  })

  // Owner 2026-11-17: a failed step is logged for whoever starts the server and the run goes on to the
  // next one; a step stuck on one bad group must not hold back every later upgrade.
  it('logs a failure, does not record it, and goes on to the next script', async () => {
    const store = memoryStore()
    const ran = []
    const { lines, log } = quiet()
    const result = await runPendingUpgrades({ files, store, run: async (f) => { ran.push(f); return f !== 'v3.50.2.js' }, detectors: {}, log })
    expect(ran).toEqual(files)
    expect(Object.keys(store.state.ran)).toEqual(files.filter(f => f !== 'v3.50.2.js'))
    expect(result.failed).toEqual(['v3.50.2.js'])
    expect(lines.join('\n')).toMatch(/FAIL.*v3\.50\.2\.js/)
  })

  it('treats a detector that throws as "not detected" and runs the script', async () => {
    const store = memoryStore()
    const ran = []
    await runPendingUpgrades({ files: ['v3.50.1.js'], store, run: async (f) => { ran.push(f); return true }, detectors: { 'v3.50.1.js': async () => { throw new Error('no dir') } }, log: () => {} })
    expect(ran).toEqual(['v3.50.1.js'])
  })
})

describe('ranV3501: every group ignores client-uploads/ and keeps no feedback in forms.json', () => {
  let root
  const group = (name, { ignore = true, feedback = false } = {}) => {
    fs.mkdirSync(path.join(root, name, 'client'), { recursive: true })
    if (ignore) { fs.writeFileSync(path.join(root, name, '.gitignore'), 'node_modules\nclient-uploads/\n') }
    fs.writeFileSync(path.join(root, name, 'client', 'forms.json'), JSON.stringify([{ id: 'f', ...(feedback ? { feedbackItems: [{ message: 'x' }] } : {}) }]))
  }
  beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'upg-')) })
  afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

  it('true when every group is migrated', async () => {
    group('group-a'); group('group-b')
    expect(await ranV3501({ groupsDir: root, groupIds: ['group-a', 'group-b'] })).toBe(true)
  })
  it('false when a group lacks the client-uploads/ ignore line', async () => {
    group('group-a'); group('group-b', { ignore: false })
    expect(await ranV3501({ groupsDir: root, groupIds: ['group-a', 'group-b'] })).toBe(false)
  })
  it('false when a group still has feedbackItems in forms.json', async () => {
    group('group-a'); group('group-b', { feedback: true })
    expect(await ranV3501({ groupsDir: root, groupIds: ['group-a', 'group-b'] })).toBe(false)
  })
  it('false when there are no groups to judge by', async () => {
    expect(await ranV3501({ groupsDir: root, groupIds: [] })).toBe(false)
  })
})

describe('ranV3502: every role with can_access_media also has can_manage_media', () => {
  const groupDocs = (...roles) => roles.map((permissions, i) => ({ _id: `group-${i}`, roles: [{ role: 'Admin', permissions }] }))
  it('true when healed', async () => {
    expect(await ranV3502({ groupDocs: groupDocs(['can_access_media', 'can_manage_media'], ['can_access_data']) })).toBe(true)
  })
  it('false when a role has media access but not media management', async () => {
    expect(await ranV3502({ groupDocs: groupDocs(['can_access_media', 'can_manage_media'], ['can_access_media']) })).toBe(false)
  })
  it('false when no role has media access at all', async () => {
    expect(await ranV3502({ groupDocs: groupDocs(['can_access_data']) })).toBe(false)
  })
})

describe('main.ts', () => {
  it('runs pending upgrades after the app is built and before it listens', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'main.ts'), 'utf8')
    const upgrade = src.indexOf("await require('./upgrade/run-pending-upgrades.js').runAtStartup()")
    expect(upgrade).toBeGreaterThan(src.indexOf('await expressAppBootstrap(expressInstance)'))
    expect(upgrade).toBeLessThan(src.indexOf('await app.listen(80)'))
  })
})

describe('the runner says why', () => {
  it('logs the error of a detector that throws', async () => {
    const lines = []
    await runPendingUpgrades({ files: ['v3.50.1.js'], store: memoryStore(), run: async () => true, detectors: { 'v3.50.1.js': async () => { throw new Error('no dir') } }, log: (l) => lines.push(l) })
    expect(lines.join('\n')).toContain('no dir')
  })

  it('logs why a script could not be started, and reports it as failed', async () => {
    jest.resetModules()
    const { EventEmitter } = require('events')
    jest.doMock('child_process', () => ({ spawn: () => { const c = new EventEmitter(); setImmediate(() => c.emit('error', new Error('spawn node ENOENT'))); return c } }))
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    const ok = await require('./run-pending-upgrades.js').runNode('v3.50.1.js')
    const out = log.mock.calls.map(c => c.join(' ')).join('\n')
    log.mockRestore()
    jest.dontMock('child_process')
    expect(ok).toBe(false)
    expect(out).toContain('spawn node ENOENT')
  })
})

describe('runNode against real child processes', () => {
  let dir
  const script = (name, body) => fs.writeFileSync(path.join(dir, name), body)
  beforeEach(() => { jest.resetModules(); jest.unmock('child_process'); dir = fs.mkdtempSync(path.join(os.tmpdir(), 'upg-run-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('a script that exits 0 is recorded as ran (admit case)', async () => {
    const { runNode } = require('./run-pending-upgrades.js')
    script('v9.0.0.js', 'process.exit(0)')
    const store = memoryStore()
    const result = await runPendingUpgrades({ files: ['v9.0.0.js'], store, run: (f) => runNode(f, { dir }), detectors: {}, log: () => {} })
    expect(result.ran).toEqual(['v9.0.0.js'])
    expect(store.state.ran['v9.0.0.js'].how).toBe('ran')
  })

  it('a script that sets process.exitCode = 1 is not recorded, and the next one still runs', async () => {
    const { runNode } = require('./run-pending-upgrades.js')
    script('v9.0.0.js', 'console.log("FAIL"); process.exitCode = 1')
    script('v9.0.1.js', 'process.exit(0)')
    const store = memoryStore()
    const result = await runPendingUpgrades({ files: ['v9.0.0.js', 'v9.0.1.js'], store, run: (f) => runNode(f, { dir }), detectors: {}, log: () => {} })
    expect(result.failed).toEqual(['v9.0.0.js'])
    expect(Object.keys(store.state.ran)).toEqual(['v9.0.1.js'])
  })

  it('a script that hangs is killed after the timeout and reported as failed', async () => {
    const { runNode } = require('./run-pending-upgrades.js')
    script('v9.0.0.js', 'setInterval(() => {}, 1000)')
    const log = jest.spyOn(console, 'log').mockImplementation(() => {})
    const started = Date.now()
    const ok = await runNode('v9.0.0.js', { dir, timeoutMs: 500 })
    const out = log.mock.calls.map(c => c.join(' ')).join('\n')
    log.mockRestore()
    expect(ok).toBe(false)
    expect(Date.now() - started).toBeLessThan(4000)
    expect(out).toMatch(/v9\.0\.0\.js.*timed out/)
  })

  it('the default timeout is 15 minutes per step and can be overridden by T_UPGRADE_TIMEOUT_MINUTES', () => {
    const { upgradeTimeoutMs } = require('./run-pending-upgrades.js')
    expect(upgradeTimeoutMs({})).toBe(15 * 60 * 1000)
    expect(upgradeTimeoutMs({ T_UPGRADE_TIMEOUT_MINUTES: '30' })).toBe(30 * 60 * 1000)
    expect(upgradeTimeoutMs({ T_UPGRADE_TIMEOUT_MINUTES: 'junk' })).toBe(15 * 60 * 1000)
  })
})
