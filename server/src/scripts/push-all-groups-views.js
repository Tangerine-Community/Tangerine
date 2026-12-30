#!/usr/bin/env node

const groupsList = require('/tangerine/server/src/groups-list.js')
const insertGroupViews = require(`../insert-group-views.js`)
const prewarmViews = require('./lib/prewarm-views.js')
const { planGroups, readActiveDays } = require('./lib/group-activity.js')

if (process.argv[2] === '--help') {
  console.log('Write new and changed views to every group, and finish all indexes of a group before the next one.')
  console.log('Order: groups with a record in the last 30 days, groups with no dated record, then the rest; smallest first.')
  console.log('Views whose code is already in the group are left alone. Safe to run again.')
  console.log('A group with a failure is tried again after the others. What still fails is listed at the end, with exit code 1.')
  console.log('Usage:')
  console.log('       push-all-groups-views')
  console.log('       push-all-groups-views --active-days 30   (only groups with a record in the last 30 days)')
  process.exit()
}

/**
 * Writes the views of one group and builds all its indexes.
 * @returns {Promise<string[]>} What failed, empty when the group is complete.
 */
async function doGroup(name, position, options) {
  const start = Date.now()
  const { written, unchanged, failed } = await insertGroupViews(name, (database, view) => prewarmViews.buildView(options, database, view))
  const skipped = await prewarmViews({ ...options, onlyDatabase: database => database === name || database.startsWith(`${name}-`) })
  const problems = [...failed ? [`${failed} view(s) not written`] : [], ...skipped]
  console.log(`${problems.length ? 'FAIL' : 'ok  '} ${position} ${name}: ${written} written, ${unchanged} unchanged, ${failed} failed, ${skipped.length} not indexed, ${Math.round((Date.now() - start) / 1000)} s`)
  return problems
}

/** Does every group. @returns {Promise<Array<{name: string, problems: string[]}>>} The groups that failed. */
async function doGroups(names, options) {
  const failures = []
  for (const [index, name] of names.entries()) {
    const problems = await doGroup(name, `${index + 1}/${names.length}`, options)
    if (problems.length) { failures.push({ name, problems }) }
  }
  return failures
}

async function go() {
  const activeDays = readActiveDays(process.argv.slice(2))
  const options = { target: process.env.T_COUCHDB_ENDPOINT }
  const planned = await planGroups({ ...options, days: activeDays || 30 }, await groupsList())
  const groups = activeDays ? planned.filter(group => group.active) : planned
  console.log(`${groups.length} of ${planned.length} groups to do`)
  let failures = await doGroups(groups.map(group => group.name), options)
  if (failures.length) {
    console.log(`${failures.length} group(s) failed; trying them again`)
    failures = await doGroups(failures.map(failure => failure.name), options)
  }
  if (failures.length === 0) return console.log('done')
  const list = failures.flatMap(({ name, problems }) => problems.map(problem => `  ${name}: ${problem}`))
  console.error(`NOT DONE, ${failures.length} group(s). Fix the cause, then run this command again:\n${list.join('\n')}`)
  process.exitCode = 1
}
go().catch(error => {
  console.error(error.message)
  process.exitCode = 1
})
