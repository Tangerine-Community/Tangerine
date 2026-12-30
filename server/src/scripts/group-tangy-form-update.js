#!/usr/bin/env node

// Raise tangy-form and tangy-form-editor in each group's package.json to the versions of this release, and write
// that group's package-lock.json (lock-only, no install or build). Everything else in package.json is kept.
// To replace the whole package.json with the default one, see group-packages-update.js.

const fs = require('fs')
const path = require('path')
const util = require('util')
const childProcess = require('child_process')
const groupsList = require('/tangerine/server/src/groups-list.js')
const { createLocker, findManifestDirs } = require('./align-lockfiles.js')

const GROUPS_DIR = '/tangerine/groups'
const VERSIONS_FROM = '/tangerine/editor/package.json'
const PACKAGES = ['tangy-form', 'tangy-form-editor']

if (require.main === module && process.argv[2] === '--help') {
  console.log('Raise tangy-form and tangy-form-editor in every group to the versions of this release.')
  console.log('Usage:')
  console.log('       node /tangerine/server/src/scripts/group-tangy-form-update.js')
  process.exit()
}

const numbersOf = (range) => {
  const match = /^[\^~]?(\d+)\.(\d+)\.(\d+)$/.exec(range)
  return match && match.slice(1).map(Number)
}

/**
 * The range to use: `target` when `range` is a plain lower version; any other range is returned as it is.
 * @param {string} range - The range in the group's package.json.
 * @param {string} target - The range of this release.
 * @returns {string}
 */
function raise(range, target) {
  const from = numbersOf(range)
  const to = numbersOf(target)
  if (!from || !to) { return range }
  const different = from.findIndex((number, i) => number !== to[i])
  return different !== -1 && from[different] < to[different] ? target : range
}

/**
 * Raises the packages in one package.json text and keeps its formatting.
 * @param {string} text - The package.json text.
 * @param {object} versions - Package name to range.
 * @returns {string}
 */
function raiseManifest(text, versions) {
  JSON.parse(text)
  return Object.entries(versions).reduce((result, [name, target]) =>
    result.replace(new RegExp(`("${name}"\\s*:\\s*")([^"]*)(")`, 'g'), (_, start, range, end) => start + raise(range, target) + end), text)
}

/**
 * Updates every package.json of every group; a failed one is put back and logged, and the rest go on.
 * @param {object} options - `groupsDir`, `groupNames`, `versions`, and optional `exec` and `log`.
 * @returns {Promise<{updated: number, failed: number}>}
 */
async function updateGroups({ groupsDir, groupNames, versions, exec = util.promisify(childProcess.exec), log = console.log }) {
  const lock = createLocker(exec)
  const result = { updated: 0, failed: 0 }
  for (const groupName of groupNames) {
    const groupDir = path.join(groupsDir, groupName)
    if (!fs.existsSync(groupDir)) { continue }
    for (const dir of findManifestDirs(groupDir)) {
      const file = path.join(dir, 'package.json')
      const name = path.relative(groupsDir, dir)
      const before = fs.readFileSync(file, 'utf8')
      try {
        const after = raiseManifest(before, versions)
        if (after === before) { continue }
        fs.writeFileSync(file, after)
        await lock(dir)
        result.updated++
        log(`ok   ${name}`)
      } catch (e) {
        fs.writeFileSync(file, before)
        result.failed++
        log(`FAIL ${name}: ${e.message}`)
      }
    }
  }
  return result
}

async function go() {
  const { dependencies } = JSON.parse(fs.readFileSync(VERSIONS_FROM, 'utf8'))
  const versions = Object.fromEntries(PACKAGES.map(name => [name, dependencies[name]]))
  const { updated, failed } = await updateGroups({ groupsDir: GROUPS_DIR, groupNames: await groupsList(), versions })
  console.log(`tangy-form packages: ${updated} package.json file(s) updated, ${failed} failed.`)
  if (failed) { process.exitCode = 1 }
}

if (require.main === module) {
  go().catch(error => { console.error(error); process.exit(1) })
}

module.exports = { updateGroups, raise, go }
