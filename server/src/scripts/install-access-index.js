#!/usr/bin/env node

// Create the `accessUserIds` Mango index on every existing group (`generate-indexes/bin.js` covers only new
// groups); without it `db.find()` by access user scans `_all_docs`. Idempotent; no groupId sweeps all groups.
//   install-access-index.js [groupId] [--write]

const fs = require('fs')
const path = require('path')
const fetch = require('node-fetch')

const COUCH = (process.env.T_COUCHDB_ENDPOINT || '').replace(/\/$/, '')
const GROUPS_DIR = '/tangerine/groups'
const INDEX = { index: { fields: ['accessUserIds'] } }
const PROBE = { selector: { accessUserIds: { $elemMatch: { $eq: 'probe' } } } }

const args = process.argv.slice(2)
const write = args.includes('--write')
const groupArg = args.find(a => !a.startsWith('--'))

if (args.includes('--help')) {
  console.log('Create the accessUserIds Mango index on every group database.')
  console.log('Usage:')
  console.log('       install-access-index.js [groupId] [--write]')
  console.log('With no groupId, sweeps every group under ' + GROUPS_DIR + '.')
  process.exit()
}
if (!COUCH) {
  console.error('T_COUCHDB_ENDPOINT is not set; run this inside the tangerine container.')
  process.exit(1)
}

async function couch (path, options) {
  const res = await fetch(COUCH + '/' + path, options)
  const body = await res.json()
  if (!res.ok) { throw new Error(path + ' -> ' + res.status + ' ' + JSON.stringify(body)) }
  return body
}

/** Ask CouchDB whether it would answer the assignment query from an index or by scanning. */
async function indexGroup (groupId) {
  const explain = await couch(groupId + '/_explain', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(PROBE)
  })
  const served = explain.index && explain.index.type !== 'special'
  if (!write) { return { outcome: served ? 'unchanged' : 'created', dry: true } }
  if (served) { return { outcome: 'unchanged' } }
  const result = await couch(groupId + '/_index', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(INDEX)
  })
  // Trigger the build now rather than leaving it for the first real query. This may time out on a
  // large group, which is fine — CouchDB continues in the background (see Active Tasks).
  try {
    await couch(groupId + '/_find', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...PROBE, limit: 1 })
    })
  } catch (_) {
    return { outcome: (result.result || 'created') + ' (building in the background)' }
  }
  return { outcome: result.result || 'created' }
}

async function go () {
  const groups = []
  if (groupArg) {
    groups.push(groupArg)
  } else {
    if (!fs.existsSync(GROUPS_DIR)) {
      console.error('no ' + GROUPS_DIR + ' — pass a groupId explicitly.')
      process.exit(1)
    }
    for (const name of fs.readdirSync(GROUPS_DIR)) {
      try {
        if (fs.statSync(path.join(GROUPS_DIR, name)).isDirectory()) groups.push(name)
      } catch (_) {}
    }
  }

  let changed = 0
  let failed = 0
  for (const groupId of groups) {
    // Per-group try/catch INSIDE the loop: one unreadable group must not abort the sweep and
    // silently skip every group after it.
    let result
    try {
      result = await indexGroup(groupId)
    } catch (error) {
      failed++
      console.log('FAIL ' + groupId + ': ' + error.message)
      continue
    }
    if (result.outcome !== 'unchanged') changed++
    console.log((result.dry ? 'dry  ' : 'ok   ') + groupId + ' | ' + result.outcome)
  }

  // Printing this matters: without it a partial failure is indistinguishable from a clean run.
  if (!write) {
    console.log('\nDRY RUN — nothing written. Re-run with --write to apply. ' +
      changed + ' group(s) would gain the index, ' + failed + ' unreadable.')
  } else {
    console.log('\nDone. ' + changed + ' group(s) indexed, ' +
      (groups.length - changed - failed) + ' already current, ' + failed + ' failed.')
  }
}

go().catch(e => { console.error('FAILED: ' + (e.message || e)); process.exit(1) })
