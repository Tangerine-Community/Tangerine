#!/usr/bin/env node
// 3.50.3-rc5guard: rewrite each group's roster write guard under a filename the upgrade runner has not
// recorded. Idempotent: a group whose stored guard matches is left alone.
const { installRosterGuardOnGroups } = require('./v3.50.3.js')

async function go () {
  const guard = await installRosterGuardOnGroups()
  console.log(`roster guard: ${guard.created} created, ${guard.updated} updated, ${guard.unchanged} unchanged, ${guard.failed} failed.`)
  if (guard.failed) { process.exitCode = 1 }
}

if (require.main === module) {
  go().catch(error => { console.error(error); process.exit(1) })
}

module.exports = { go }
