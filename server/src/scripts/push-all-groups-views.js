#!/usr/bin/env node

const groupsList = require('/tangerine/server/src/groups-list.js')
const insertGroupViews = require(`../insert-group-views.js`)
const { buildView } = require('./lib/prewarm-views.js')

if (process.argv[2] === '--help') {
  console.log('Write new and changed views to every group, and build the index of each written view before the next one.')
  console.log('Views whose code is already in the group are left alone. Safe to run again.')
  console.log('Usage:')
  console.log('       push-all-groups-views')
  process.exit()
}

async function go() {
  const groupNames = await groupsList()
  const build = (database, view) => buildView({ target: process.env.T_COUCHDB_ENDPOINT }, database, view)
  for (const [index, groupName] of groupNames.entries()) {
    const { written, unchanged, failed } = await insertGroupViews(groupName, build)
    if (failed > 0) { process.exitCode = 1 }
    console.log(`${failed ? 'FAIL' : 'ok  '} ${index + 1}/${groupNames.length} ${groupName}: ${written} written and built, ${unchanged} unchanged, ${failed} failed`)
  }
}
go()
