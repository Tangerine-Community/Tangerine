#!/usr/bin/env node

// Install or heal `_design/roster-guard` on every group (new groups get it from the roster `groupNew` hook). Idempotent.
//   install-roster-guard.js [groupId] [--write]   (no groupId sweeps all; run it from the upgrade script)

const fs = require('fs')
const path = require('path')

const DB = require('../db.js')
const { installGuard, buildDesignDoc, DDOC_ID } = require('../security/validate-doc-update.js')

const GROUPS_DIR = '/tangerine/groups'

const args = process.argv.slice(2)
const write = args.includes('--write')
const groupArg = args.find(a => !a.startsWith('--'))

if (args.includes('--help')) {
  console.log('Install or heal ' + DDOC_ID + ' on every group database.')
  console.log('Usage:')
  console.log('       install-roster-guard.js [groupId] [--write]')
  console.log('With no groupId, sweeps every group under ' + GROUPS_DIR + '.')
  process.exit()
}

/** What the guard would do, or did, for one group. */
async function guardGroup (groupId) {
  const db = new DB(groupId)
  if (write) return { outcome: await installGuard(db) }

  // Dry run: read the design doc and say what applying would do, without writing. Mirrors
  // installGuard's own comparison so the two cannot disagree.
  const wanted = buildDesignDoc()
  let existing = null
  try {
    existing = await db.get(DDOC_ID)
  } catch (error) {
    if (!error || error.status !== 404) throw error
  }
  if (!existing) return { outcome: 'created', dry: true }
  if (existing.validate_doc_update === wanted.validate_doc_update) return { outcome: 'unchanged', dry: true }
  return { outcome: 'updated', dry: true }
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
    // Per-group try/catch, INSIDE the loop: v3.30.2 put its read outside and one bad group
    // aborted the sweep, silently skipping every group after it.
    let result
    try {
      result = await guardGroup(groupId)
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
      changed + ' group(s) would change, ' + failed + ' unreadable.')
  } else {
    console.log('\nDone. ' + changed + ' group(s) installed or healed, ' +
      (groups.length - changed - failed) + ' already current, ' + failed + ' failed.')
  }
  // The upgrade runner records a script as run on exit 0; a failed group must make it retry.
  if (failed > 0) process.exitCode = 1
}

go()
