#!/usr/bin/env node

// Copy the canonical content-sets/default/package.json into every group and regenerate package-lock.json
// (lock-only, no install or build). Caveat: for groups with a real webpack custom-scripts.js bundle the lock
// will drift newer than the bundle until rebuilt (rxjs 6 -> 7 is breaking, so QA those rebuilds).

const groupsList = require('/tangerine/server/src/groups-list.js')
const util = require('util');
const exec = util.promisify(require('child_process').exec)

if (process.argv[2] === '--help') {
  console.log('Copy content-sets/default/package.json into every group and regenerate each lock.')
  console.log('Usage:')
  console.log('       group-packages-update')
  process.exit()
}

const TEMPLATE = '/tangerine/content-sets/default/package.json'

async function go() {
  const groupNames = await groupsList()
  for (let groupName of groupNames) {
    const groupPath = `/tangerine/groups/${groupName}`
    try {
      await exec(`cp ${TEMPLATE} ${groupPath}/package.json`)
      // Regenerate package-lock.json from the new manifest WITHOUT installing or building.
      await exec(`npm install --package-lock-only --no-audit --no-fund`, { cwd: groupPath })
      console.log(`ok   ${groupName}`)
    } catch (e) {
      console.log(`FAIL ${groupName}: ${e.message}`)
    }
  }
}
go()
