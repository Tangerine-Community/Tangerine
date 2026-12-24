#!/usr/bin/env node

const groupsList = require('/tangerine/server/src/groups-list.js')
const insertGroupViews = require(`../insert-group-views.js`)
const prewarmViews = require('./lib/prewarm-views.js')
const { planGroups, readActiveDays } = require('./lib/group-activity.js')

if (process.argv[2] === '--help') {
  console.log('Write new and changed views to every group, and finish all indexes of a group before the next one.')
  console.log('Order: groups with a record in the last 30 days, groups with no dated record, then the rest; smallest first.')
  console.log('Views whose code is already in the group are left alone. Safe to run again.')
  console.log('Usage:')
  console.log('       push-all-groups-views')
  console.log('       push-all-groups-views --active-days 30   (only groups with a record in the last 30 days)')
  process.exit()
}

async function go() {
  const activeDays = readActiveDays(process.argv.slice(2))
  const options = { target: process.env.T_COUCHDB_ENDPOINT }
  const planned = await planGroups({ ...options, days: activeDays || 30 }, await groupsList())
  const groups = activeDays ? planned.filter(group => group.active) : planned
  console.log(`${groups.length} of ${planned.length} groups to do`)
  const build = (database, view) => prewarmViews.buildView(options, database, view)
  for (const [index, { name }] of groups.entries()) {
    const start = Date.now()
    const { written, unchanged, failed } = await insertGroupViews(name, build)
    if (failed > 0) { process.exitCode = 1 }
    await prewarmViews({ ...options, onlyDatabase: database => database === name || database.startsWith(`${name}-`) })
    console.log(`${failed ? 'FAIL' : 'ok  '} ${index + 1}/${groups.length} ${name}: ${written} written and built, ${unchanged} unchanged, ${failed} failed, ${Math.round((Date.now() - start) / 1000)} s`)
  }
  console.log('done')
}
go().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
