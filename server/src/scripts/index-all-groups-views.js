#!/usr/bin/env node

const prewarmViews = require('./lib/prewarm-views.js')
if (process.argv[2] === '--help') {
  console.log('Usage:')
  console.log('       index-all-group-views')
  process.exit()
}

async function go() {
  const skipped = await prewarmViews({target: process.env.T_COUCHDB_ENDPOINT})
  if (skipped.length === 0) return console.log('done: all indexes built')
  console.error(`NOT BUILT, ${skipped.length} skipped. Fix the cause, then run this command again:\n${skipped.map(path => `  ${path}`).join('\n')}`)
  process.exitCode = 1
}
go()
