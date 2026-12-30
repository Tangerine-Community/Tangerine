#!/usr/bin/env node

// Write package-lock.json from each content set's and group's own package.json (lock-only, no install or build).
// npm runs once per distinct package.json and the lock is copied to every directory with that same package.json.
// Never copies content-sets/default over anything, so hand-authored package.json files are not clobbered.
// Runtime-neutral until an author rebuilds; a webpack-bundled group's lock may drift from its bundle until then.

const fs = require('fs')
const path = require('path')
const os = require('os')
const util = require('util')
const childProcess = require('child_process')
const groupsList = require('/tangerine/server/src/groups-list.js')

const CONTENT_SETS_DIR = '/tangerine/content-sets'
const GROUPS_DIR = '/tangerine/groups'

if (require.main === module && process.argv[2] === '--help') {
  console.log('Regenerate package-lock.json in place for every content set and every group.')
  console.log('Usage:')
  console.log('       align-lockfiles')
  process.exit()
}

const NPM_LOCK = 'npm install --package-lock-only --no-audit --no-fund'

/**
 * Whether a manifest gives the same lock in any directory: it has a name and points at no local files or workspaces.
 * @param {string} text - The package.json text.
 * @returns {boolean}
 */
function isPortable(text) {
  const manifest = JSON.parse(text)
  const specs = ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies']
    .flatMap(key => Object.values(manifest[key] || {}))
  return Boolean(manifest.name) && !manifest.workspaces && !specs.some(spec => /^(file:|link:|\.|\/|~\/)/.test(spec))
}

/**
 * Makes a function that writes a directory's package-lock.json, running npm once per distinct package.json.
 * @param {function} exec - Promisified `child_process.exec`.
 * @returns {function(string): Promise<void>}
 */
function createLocker(exec) {
  const locks = new Map()
  const lockFor = async (text) => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'align-lockfiles-'))
    try {
      fs.writeFileSync(path.join(tmp, 'package.json'), text)
      await exec(NPM_LOCK, { cwd: tmp })
      return fs.readFileSync(path.join(tmp, 'package-lock.json'), 'utf8')
    } finally {
      fs.rmSync(tmp, { recursive: true, force: true })
    }
  }
  return async (dir) => {
    const text = fs.readFileSync(path.join(dir, 'package.json'), 'utf8')
    if (fs.existsSync(path.join(dir, '.npmrc')) || !isPortable(text)) {
      await exec(NPM_LOCK, { cwd: dir })
      return
    }
    if (!locks.has(text)) { locks.set(text, lockFor(text)) }
    fs.writeFileSync(path.join(dir, 'package-lock.json'), await locks.get(text))
  }
}

// Every dir holding a package.json under `root`, recursively, skipping node_modules
// (and any dot-dirs). This catches nested sub-packages such as a content set's editor/,
// not just the unit root, so their lockfiles get regenerated too.
function findManifestDirs(root) {
  const out = []
  const walk = (dir) => {
    if (fs.existsSync(path.join(dir, 'package.json'))) out.push(dir)
    for (const name of fs.readdirSync(dir)) {
      if (name === 'node_modules' || name.startsWith('.')) continue
      const child = path.join(dir, name)
      try { if (fs.statSync(child).isDirectory()) walk(child) } catch (_) {}
    }
  }
  walk(root)
  return out
}

/**
 * Writes the lock of every manifest in every content set and group; a failure is logged and the rest go on.
 * @param {object} options - `contentSetsDir`, `groupsDir`, `groupNames`, and optional `exec` and `log`.
 */
async function alignLockfiles({ contentSetsDir, groupsDir, groupNames, exec = util.promisify(childProcess.exec), log = console.log }) {
  const lock = createLocker(exec)
  const alignTree = async (root, label) => {
    if (!fs.existsSync(root)) return
    const dirs = findManifestDirs(root)
    if (dirs.length === 0) { log(`skip ${label} (no package.json)`) }
    for (const dir of dirs) {
      const rel = path.relative(root, dir)
      const name = rel ? `${label}/${rel}` : label
      try {
        await lock(dir)
        log(`ok   ${name}`)
      } catch (e) {
        log(`FAIL ${name}: ${e.message}`)
      }
    }
  }
  for (const name of fs.readdirSync(contentSetsDir)) {
    const dir = path.join(contentSetsDir, name)
    if (fs.statSync(dir).isDirectory()) { await alignTree(dir, `content-sets/${name}`) }
  }
  for (const groupName of groupNames) {
    await alignTree(path.join(groupsDir, groupName), `groups/${groupName}`)
  }
}

async function go() {
  await alignLockfiles({ contentSetsDir: CONTENT_SETS_DIR, groupsDir: GROUPS_DIR, groupNames: await groupsList() })
}
if (require.main === module) { go() }
module.exports = { alignLockfiles, createLocker, findManifestDirs }
