#!/usr/bin/env node
//
// Group content update for the rebuilt Data Dashboard report (Plotly -> ECharts); manual fallback for
// upgrade/v3.50.3.js step 0: node /tangerine/server/src/scripts/v3.50.1-update.js
// Replaces editor/index.html if it differs, client/reports/form.html if it mentions Plotly, adds client/report-core.js. Safe to re-run.
//
const { copyEchartsReport } = require('../upgrade/v3.50.3.js')

if (process.argv[2] === '--help') {
  console.log('Usage: node v3.50.1-update.js   (copies the ECharts dashboard and report into every group)')
  process.exit()
}

copyEchartsReport()
  .then(({ copied, failed }) => {
    console.log(`v3.50.1 update: ${copied} file(s) copied, ${failed} failed`)
    if (failed) { process.exitCode = 1 }
  })
  .catch(error => { console.error(error); process.exit(1) })
