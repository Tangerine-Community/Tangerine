#!/usr/bin/env node

// Copy the tablet's `archive` flag onto the platform's `archived` flag on every record that has one and not the other.
//   copy-archive-to-archived.js [groupId] [--write]   (no groupId sweeps every group; dry run unless --write)
// Adds only: never removes a flag or un-archives, so it is safe to re-run; `archived` without `archive` is left alone.

const fs = require('fs')
const path = require('path')

const GROUPS_DIR = '/tangerine/groups'
const PAGE = 500

/** The records that need `archived` added, as the documents to write back. Pure, for the tests. */
function planArchivedCopies (docs) {
  return docs
    .filter(doc => doc && !doc._deleted && !String(doc._id).startsWith('_design/'))
    .filter(doc => doc.archive === true && doc.archived !== true)
    .map(doc => Object.assign({}, doc, { archived: true }))
}

/** One group: page through every document, write the planned ones back in the same page. */
async function copyGroup (db, write) {
  let planned = 0
  let written = 0
  let failed = 0
  let startkey
  for (;;) {
    const page = await db.allDocs(Object.assign({ include_docs: true, limit: PAGE + 1 },
      startkey === undefined ? {} : { startkey }))
    const rows = page.rows.slice(0, PAGE)
    const docs = planArchivedCopies(rows.map(row => row.doc))
    planned += docs.length
    if (write && docs.length) {
      const results = await db.bulkDocs(docs)
      for (const result of results) {
        if (result.error) { failed++; console.log(`  FAIL ${result.id}: ${result.error}`) } else written++
      }
    }
    if (page.rows.length <= PAGE) break
    startkey = page.rows[PAGE].id
  }
  return { planned, written, failed }
}

function listGroups () {
  if (!fs.existsSync(GROUPS_DIR)) {
    console.error('no ' + GROUPS_DIR + ' -- pass a groupId explicitly.')
    process.exit(1)
  }
  return fs.readdirSync(GROUPS_DIR).filter(name => {
    try { return fs.statSync(path.join(GROUPS_DIR, name)).isDirectory() } catch (_) { return false }
  })
}

async function go () {
  const args = process.argv.slice(2)
  if (args.includes('--help')) {
    console.log('Usage: copy-archive-to-archived.js [groupId] [--write]')
    process.exit()
  }
  const write = args.includes('--write')
  const groupArg = args.find(arg => !arg.startsWith('--'))
  const DB = require('../db.js')

  let total = 0
  let failedRecords = 0
  let failedGroups = 0
  for (const groupId of groupArg ? [groupArg] : listGroups()) {
    // Per-group try/catch, so one unreadable group cannot silently end the sweep for every group after it.
    try {
      const result = await copyGroup(new DB(groupId), write)
      total += write ? result.written : result.planned
      failedRecords += result.failed
      console.log(`${write ? 'ok  ' : 'dry '} ${groupId} | ${write
        ? `${result.written} written, ${result.failed} failed` : `${result.planned} to copy`}`)
    } catch (error) {
      failedGroups++
      console.log(`FAIL ${groupId}: ${error.message}`)
    }
  }
  const { text, exitCode } = summarise({ write, total, failedRecords, failedGroups })
  console.log(text)
  process.exitCode = exitCode
}

/**
 * The closing line and the exit code. Anything that failed fails the run (review 2026-11-06): it used to
 * say "Done" and exit 0, so a wrapper never knew a record had been refused.
 */
function summarise ({ write, total, failedRecords, failedGroups }) {
  const failures = failedRecords + failedGroups > 0
  const failedLine = failures
    ? ` FAILED: ${failedRecords} record(s) failed, ${failedGroups} group(s) unreadable -- see FAIL above, then re-run (it only adds, so a re-run is safe).`
    : ''
  const text = write
    ? `\nDone. ${total} record(s) now carry archived.${failedLine}`
    : `\nDRY RUN -- nothing written. ${total} record(s) would get archived. Re-run with --write to apply.${failedLine}`
  return { text, exitCode: failures ? 1 : 0 }
}

if (require.main === module) go()

module.exports = { planArchivedCopies, copyGroup, summarise }
