#!/usr/bin/env node
// v3.50.2: media permission heal. The roster guard is installed in v3.50.3, not here.
// The createdBy backfill (scripts/sp1-backfill-created-by.js) is not run here (it outran the upgrade time limit); it is a manual
// step for groups on two-way sync whose users download their own existing records. See the CHANGELOG upgrade steps.
const util = require('util')
const exec = util.promisify(require('child_process').exec)

// ---------------------------------------------------------------------------------------------
// One heal: grant `can_manage_media` to every existing group role that holds `can_access_media` (media upload and delete are now gated).
// The `_design/roster-guard` sweep moved to v3.50.3. A validator change is inert until the design document is rewritten.
const HEAL_MEDIA = '/tangerine/server/src/scripts/heal-media-permission.js'

async function step (label, command) {
  console.log(label)
  try {
    const { stdout } = await exec(command)
    console.log(stdout)
    return true
  } catch (e) {
    if (e.stdout) { console.log(e.stdout) }
    console.log(`FAIL: ${e.message || e}`)
    return false
  }
}

// Each step still runs when an earlier one failed, but any failure exits non-zero:
// run-pending-upgrades.js records exit 0 as `ran` and never runs the upgrade again.
async function go () {
  const results = []
  results.push(await step(
    'Backfilling can_manage_media onto existing group roles that have can_access_media.',
    // `node <path>`, not the path alone: a helper shipped 644 swallows EACCES otherwise.
    `node ${HEAL_MEDIA} --write`
  ))
  if (results.includes(false)) {
    console.log('At least one step failed; this upgrade will run again at the next start.')
    process.exitCode = 1
  }
}
if (require.main === module) { go() }
module.exports = { go }
