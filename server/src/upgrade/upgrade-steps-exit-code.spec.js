/**
 * v3.50.1 and v3.50.2 run their steps as child processes. Each step's failure used to be logged and
 * swallowed, so the upgrade exited 0 and run-pending-upgrades.js recorded it as `ran`: never retried.
 * A failed step must leave process.exitCode = 1, after the remaining independent steps still ran.
 */
const fs = require('fs')

jest.mock('child_process', () => ({ exec: jest.fn() }))
const { exec } = require('child_process')

let failWhen
beforeEach(() => {
  failWhen = () => false
  process.exitCode = undefined // another spec in this jest worker may have left it set
  exec.mockReset()
  exec.mockImplementation((cmd, cb) => {
    if (failWhen(cmd)) { cb(Object.assign(new Error('Command failed: ' + cmd), { code: 1, stdout: 'partial\n' })) } else { cb(null, { stdout: 'ok\n', stderr: '' }) }
  })
  jest.spyOn(console, 'log').mockImplementation(() => {})
  jest.spyOn(console, 'error').mockImplementation(() => {})
})
afterEach(() => { process.exitCode = undefined; jest.restoreAllMocks() })

const commands = () => exec.mock.calls.map(c => c[0])

describe('v3.50.1', () => {
  const { go } = require('./v3.50.1.js')

  it('runs every step and leaves the exit code clean when all succeed (admit case)', async () => {
    await go()
    expect(commands()).toHaveLength(6)
    expect(process.exitCode).toBeFalsy()
  })

  it('exits non-zero when one step fails, after still running the rest', async () => {
    failWhen = cmd => cmd.includes('ensure-client-uploads-gitignore')
    await go()
    expect(commands()).toHaveLength(6)
    expect(process.exitCode).toBe(1)
  })

  it('runs each helper through node, so a lost exec bit or a CRLF shebang cannot break it', async () => {
    await go()
    commands().forEach(cmd => expect(cmd).toMatch(/^node \/tangerine\/server\/src\/scripts\//))
  })
})

describe('v3.50.2', () => {
  const { go } = require('./v3.50.2.js')
  // Groups exist, so a script that still swept them would issue a backfill command per group.
  beforeEach(() => {
    const realReaddir = fs.readdirSync
    jest.spyOn(fs, 'readdirSync').mockImplementation((dir, ...rest) => dir === '/tangerine/groups' ? ['group-a', 'group-b'] : realReaddir(dir, ...rest))
  })

  // The createdBy backfill is a manual step after the upgrade (not run here); the roster guard is
  // installed once, by v3.50.3 (the last script).
  it('runs the media heal only: NOT the createdBy backfill, NOT the roster guard, exit code clean (admit case)', async () => {
    await go()
    expect(commands()).toEqual([expect.stringContaining('heal-media-permission')])
    expect(process.exitCode).toBeFalsy()
  })

  it('exits non-zero when heal-media-permission fails', async () => {
    failWhen = cmd => cmd.includes('heal-media-permission')
    await go()
    expect(process.exitCode).toBe(1)
  })
})

// Owner 2026-11-19: the server answers tablets while the upgrade runs, so the guard that refuses a
// device write to server-owned ids goes in FIRST, before every other step.
describe('roster guard runs first, once', () => {
  it('v3.50.3 installs the roster guard before any other step', () => {
    const source = fs.readFileSync(require('path').join(__dirname, 'v3.50.3.js'), 'utf8')
    const body = source.slice(source.indexOf('async function go ()'))
    const guardAt = body.indexOf('installRosterGuardOnGroups()')
    expect(guardAt).toBeGreaterThan(-1)
    for (const step of ['grantCsvDownloadOnGroups(', 'backfill-csv-files', 'copyEchartsReport()', 'rewriteGroupReportLibs()']) {
      expect(body.indexOf(step)).toBeGreaterThan(guardAt)
    }
  })
})
