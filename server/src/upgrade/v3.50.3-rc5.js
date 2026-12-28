#!/usr/bin/env node
// 3.50.3-rc5 (run-5 #6): re-run v3.50.3 step 0 so groups that already ran it get the shipped dashboard,
// which reads /group-dashboard/byMonthAndFormId instead of the old response URL. Then copy any trust still
// stamped on user-profile docs into the trust store, the last time profile trust is read, and rewrite each
// group's roster write guard. Safe to re-run.
const { copyEchartsReport, installRosterGuardOnGroups } = require('./v3.50.3.js')
const { backfillGroup } = require('../scripts/backfill-user-trust.js')
const groupsList = require('../groups-list.js')
const { isDeletedGroupError } = require('../util/deleted-group.js')
const { eachGroupRetryTimeouts } = require('../util/each-group-retry-timeouts.js')

async function go () {
  const report = await copyEchartsReport()
  console.log(`${report.copied} dashboard/report file(s) re-copied, ${report.failed} failed.`)
  if (report.failed) { process.exitCode = 1 }
  const guard = await installRosterGuardOnGroups()
  console.log(`roster guard: ${guard.created} created, ${guard.updated} updated, ${guard.unchanged} unchanged, ${guard.failed} failed.`)
  if (guard.failed) { process.exitCode = 1 }
  await eachGroupRetryTimeouts(await groupsList(), async groupId => {
    const trust = await backfillGroup(groupId, true)
    console.log(`${groupId}: ${trust.written} trust/scope record(s) copied from profiles into the trust store.`)
  }, async (groupId, error) => {
    if (await isDeletedGroupError(groupId, error)) { console.log(`${groupId}: skipped, the group was deleted and only its folder is left`); return }
    console.error(`${groupId}: trust backfill failed: ${error.message || error}`)
    process.exitCode = 1
  })
}

if (require.main === module) {
  go().catch(error => { console.error(error); process.exit(1) })
}

module.exports = { go }
