#!/usr/bin/env node

// Install or heal the per-group service-account `user-profile` that imported records are attributed to.
// Idempotent; no groupId sweeps every group. An identity, not a login (no account, trust or password).
// Usage: install-roster-service-account.js [groupId] [--write]

const fs = require('fs')
const path = require('path')

const DB = require('../db.js')
const {
  ensureServiceAccount,
  buildServiceAccountProfile,
  HEALED_FIELDS,
  SERVICE_ACCOUNT_ID
} = require('../modules/roster/services/service-account.js')

const GROUPS_DIR = '/tangerine/groups'

const args = process.argv.slice(2)
const write = args.includes('--write')
const groupArg = args.find(a => !a.startsWith('--'))

if (args.includes('--help')) {
  console.log('Install or heal ' + SERVICE_ACCOUNT_ID + ' on every group database.')
  console.log('Usage:')
  console.log('       install-roster-service-account.js [groupId] [--write]')
  console.log('With no groupId, sweeps every group under ' + GROUPS_DIR + '.')
  process.exit()
}

/** What the install would do, or did, for one group. */
async function serviceAccountForGroup (groupId) {
  const db = new DB(groupId)
  if (write) return await ensureServiceAccount(db, groupId)

  // Dry run: mirror ensureServiceAccount's own comparison rather than inventing a second one, so the
  // report and the apply cannot disagree.
  const wanted = buildServiceAccountProfile(groupId)
  let existing = null
  try {
    existing = await db.get(SERVICE_ACCOUNT_ID)
  } catch (error) {
    if (!error || error.status !== 404) throw error
  }
  if (!existing) return { outcome: 'created', dry: true }
  const drifted = HEALED_FIELDS.filter(field => existing[field] !== wanted[field])
  if (drifted.length === 0) return { outcome: 'unchanged', dry: true }
  return { outcome: 'updated', dry: true, healed: drifted }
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
    // Per-group try/catch INSIDE the loop: v3.30.2 put its read outside and one bad group aborted the
    // sweep, silently skipping every group after it.
    let result
    try {
      result = await serviceAccountForGroup(groupId)
    } catch (error) {
      failed++
      console.log('FAIL ' + groupId + ': ' + error.message)
      continue
    }
    if (result.outcome !== 'unchanged') changed++
    const detail = result.healed ? ' (' + result.healed.join(', ') + ')' : ''
    console.log((result.dry ? 'dry  ' : 'ok   ') + groupId + ' | ' + result.outcome + detail)
  }

  // Printing this matters: without it a partial failure is indistinguishable from a clean run.
  if (!write) {
    console.log('\nDRY RUN — nothing written. Re-run with --write to apply. ' +
      changed + ' group(s) would change, ' + failed + ' unreadable.')
  } else {
    console.log('\nDone. ' + changed + ' group(s) installed or healed, ' +
      (groups.length - changed - failed) + ' already current, ' + failed + ' failed.')
  }
}

go()
