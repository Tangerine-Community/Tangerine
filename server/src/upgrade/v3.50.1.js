#!/usr/bin/env node
// Regenerate every content set's and group's package-lock.json in place (align-lockfiles.js, not
// group-packages-update.js, which would clobber custom manifests); then migrate Teach feedback out of
// forms.json and normalize the five platform form entries. Runtime-safe and idempotent (migrated groups report `skip`).
const util = require("util");
const exec = util.promisify(require('child_process').exec)

async function go() {
  // A failed step does not stop the others (each is idempotent), but it must make this script exit
  // non-zero: run-pending-upgrades.js records exit 0 as `ran` and never runs it again.
  let failed = 0
  const fail = (e) => {
    if (e && e.stdout) { console.log(e.stdout) }
    if (e && e.stderr) { console.log(e.stderr) }
    console.log(`FAIL: ${e && (e.message || e)}`)
    failed++
  }
  // Print each step's stdout. Both of these scripts report per unit (ok/skip/FAIL) and that
  // output was previously thrown away, so a partial failure — one group's lock left stale —
  // was indistinguishable from a clean run.
  console.log('Regenerating every content set and group package-lock.json in place to clear stale/vulnerable locks.')
  try {
    const { stdout } = await exec(`node /tangerine/server/src/scripts/align-lockfiles.js`)
    console.log(stdout)
  } catch (e) {
    fail(e)
  }
  console.log('Ensuring client-uploads/ is git-ignored in every content set and group.')
  try {
    const { stdout } = await exec(`node /tangerine/server/src/scripts/ensure-client-uploads-gitignore.js`)
    console.log(stdout)
  } catch (e) {
    fail(e)
  }
  // Teach feedback: collapse copies of one message across all five score bands into a single
  // `percentile: 'all'` entry. A no-op for groups without feedbackItems; re-runnable, and each
  // rewrite leaves forms.json.before-feedback-dedupe.
  console.log('Collapsing duplicated per-band Teach feedback into one \'all\' entry per subtask.')
  try {
    const { stdout } = await exec(`node /tangerine/server/src/scripts/dedupe-feedback-percentiles.js --write`)
    console.log(stdout)
  } catch (e) {
    fail(e)
  }
  // Then split the rest out of forms.json into a file per form and collapse subtask-only copies; order
  // matters (band collapse, split, subtask collapse). The name is flat (`feedback-<formId>.json`) because
  // the service worker precache holds only top-level group files.
  console.log('Moving Teach feedback into a file per form.')
  try {
    const { stdout } = await exec(`node /tangerine/server/src/scripts/split-feedback-files.js --write`)
    console.log(stdout)
  } catch (e) {
    fail(e)
  }
  console.log('Collapsing feedback repeated across subtasks into one whole-form entry.')
  try {
    const { stdout } = await exec(`node /tangerine/server/src/scripts/collapse-feedback-form-items.js --write`)
    console.log(stdout)
  } catch (e) {
    fail(e)
  }
  // Normalize the five platform forms (about, user-profile, reports, two registration forms), whose entries
  // drifted across groups. Per-group fault-isolated; never overwrites a customized about page; re-runnable.
  console.log('Normalizing the about/user-profile/reports/registration entries of every group.')
  try {
    const { stdout } = await exec(`node /tangerine/server/src/scripts/normalize-special-forms.js --write`)
    console.log(stdout)
  } catch (e) {
    fail(e)
  }
  if (failed > 0) {
    console.log(`${failed} step(s) failed; this upgrade will run again at the next start.`)
    process.exitCode = 1
  }
}
if (require.main === module) { go() }
module.exports = { go }
