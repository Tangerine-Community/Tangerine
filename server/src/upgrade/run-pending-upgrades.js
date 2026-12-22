/**
 * Runs upgrade scripts from v3.50.1 on at server start, before it listens: once each, in version order, as
 * its own `node` process, recorded in `_local/tangerine-upgrades` of `groups`. A failing script is logged,
 * not recorded, and retried at next start. Scripts must be non-interactive and safe to re-run.
 */
const fs = require('fs')
const path = require('path')
const { spawn } = require('child_process')
const { getOrNull } = require('../util/couch-docs.js')

const FIRST = [3, 50, 1]
const UPGRADE_DIR = __dirname
const GROUPS_DIR = '/tangerine/groups'
const RECORD_ID = '_local/tangerine-upgrades'

const versionOf = (file) => {
  // vX.Y.Z-<tag>.js (a release-candidate re-run) sorts right after vX.Y.Z.js.
  const match = /^v(\d+)\.(\d+)\.(\d+)(?:-([a-z0-9]+))?\.js$/.exec(file)
  return match ? [...match.slice(1, 4).map(Number), match[4] || ''] : null
}
const compare = (a, b) => a[0] - b[0] || a[1] - b[1] || a[2] - b[2] || (a[3] || '').localeCompare(b[3] || '')

/** The upgrade scripts this runner owns, oldest first. */
function listUpgrades (files) {
  return files
    .filter(file => { const v = versionOf(file); return v && compare(v, FIRST) >= 0 })
    .sort((a, b) => compare(versionOf(a), versionOf(b)))
}

/** v3.50.1 ran: every group ignores client-uploads/ and no group keeps feedbackItems in forms.json. */
async function ranV3501 ({ groupsDir = GROUPS_DIR, groupIds } = {}) {
  const ids = groupIds || await require('../groups-list.js')()
  if (ids.length === 0) { return false }
  for (const id of ids) {
    const gitignore = path.join(groupsDir, id, '.gitignore')
    const ignore = fs.existsSync(gitignore) ? fs.readFileSync(gitignore, 'utf8').split(/\r?\n/) : []
    if (!ignore.some(line => line.trim() === 'client-uploads/')) { return false }
    const forms = JSON.parse(fs.readFileSync(path.join(groupsDir, id, 'client', 'forms.json'), 'utf8'))
    if (forms.some(form => Array.isArray(form.feedbackItems) && form.feedbackItems.length)) { return false }
  }
  return true
}

/** v3.50.2 ran: every group role holding can_access_media also holds can_manage_media. */
async function ranV3502 ({ groupDocs } = {}) {
  const docs = groupDocs || (await new (require('../db.js'))('groups').allDocs({ include_docs: true })).rows.map(row => row.doc)
  const mediaRoles = docs.flatMap(doc => (doc && doc.roles) || []).filter(role => (role.permissions || []).includes('can_access_media'))
  return mediaRoles.length > 0 && mediaRoles.every(role => role.permissions.includes('can_manage_media'))
}

async function runPendingUpgrades ({ files, store, run, detectors, log }) {
  const done = await store.read()
  const result = { ran: [], detected: [], failed: [] }
  for (const file of files) {
    if (done[file]) { continue }
    let detected = false
    if (detectors[file]) {
      try { detected = await detectors[file]() } catch (e) { log(`[upgrade] ${file}: could not check whether it already ran (${e && e.message || e}); running it`) }
    }
    if (detected) {
      log(`[upgrade] ${file}: already ran (its changes are present); recorded, not run again`)
      await store.record(file, { how: 'detected', at: new Date().toISOString() })
      result.detected.push(file)
      continue
    }
    log(`[upgrade] ${file}: running`)
    const started = Date.now()
    if (!await run(file)) {
      log(`[upgrade] FAIL ${file}: see its output above; it will run again at the next start. Going on to the next upgrade`)
      result.failed.push(file)
      continue
    }
    log(`[upgrade] ${file}: done in ${Math.round((Date.now() - started) / 1000)} s`)
    await store.record(file, { how: 'ran', at: new Date().toISOString() })
    result.ran.push(file)
  }
  return result
}

function couchStore () {
  const db = new (require('../db.js'))('groups')
  const load = async () => (await getOrNull(db, RECORD_ID)) || { _id: RECORD_ID, ran: {} }
  return {
    read: async () => (await load()).ran || {},
    record: async (file, entry) => { const doc = await load(); await db.put({ ...doc, ran: { ...(doc.ran || {}), [file]: entry } }) }
  }
}

/** A hung script must not hold the server back. Default 15 min per script, T_UPGRADE_TIMEOUT_MINUTES overrides. */
const upgradeTimeoutMs = (env = process.env) => {
  const minutes = Number(env.T_UPGRADE_TIMEOUT_MINUTES)
  return (minutes > 0 ? minutes : 15) * 60 * 1000
}

/** Resolves true only on exit code 0; a non-zero exit, a signal, a start error or a timeout is false. */
const runNode = (file, { dir = UPGRADE_DIR, timeoutMs = upgradeTimeoutMs() } = {}) => new Promise(resolve => {
  const child = spawn('node', [path.join(dir, file)], { cwd: path.join(UPGRADE_DIR, '..', '..'), stdio: 'inherit' })
  const timer = setTimeout(() => {
    console.log(`[upgrade] ${file}: timed out after ${Math.round(timeoutMs / 60000)} min; killing it`)
    child.kill('SIGKILL')
  }, timeoutMs)
  child.on('error', e => { clearTimeout(timer); console.log(`[upgrade] ${file}: could not start: ${e && e.message || e}`); resolve(false) })
  child.on('close', code => { clearTimeout(timer); resolve(code === 0) })
})

/** Called by main.ts before listen. Never throws: an upgrade problem must not keep the server down. */
async function runAtStartup () {
  try {
    const result = await runPendingUpgrades({
      files: listUpgrades(fs.readdirSync(UPGRADE_DIR)),
      store: couchStore(),
      run: runNode,
      detectors: { 'v3.50.1.js': () => ranV3501(), 'v3.50.2.js': () => ranV3502() },
      log: line => console.log(line)
    })
    console.log(`[upgrade] ${result.ran.length} ran, ${result.detected.length} detected as already run${result.failed.length ? `, FAILED: ${result.failed.join(', ')}` : ''}`)
  } catch (error) {
    console.log(`[upgrade] FAIL could not run pending upgrades: ${error && (error.stack || error.message)}`)
  }
}

module.exports = { listUpgrades, runPendingUpgrades, ranV3501, ranV3502, runAtStartup, runNode, upgradeTimeoutMs }
