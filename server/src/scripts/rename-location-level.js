#!/usr/bin/env node

// Rename one location level (a key, not a label) across a group's database, only where it is a key; ids, labels and values are untouched.
// Dry run by default, --write rewrites live records; idempotent. Not covered: location-list.json and `user-trust` syncScope paths.
//   rename-location-level.js <groupId> <fromLevel> <toLevel> [--write]

const fetch = require('node-fetch')

const COUCH = (process.env.T_COUCHDB_ENDPOINT || '').replace(/\/$/, '')
const PAGE = 500

const args = process.argv.slice(2)
const write = args.includes('--write')
const positional = args.filter(a => !a.startsWith('--'))
const [groupId, fromLevel, toLevel] = positional

if (args.includes('--help') || positional.length !== 3) {
  console.log('Rename a location level across a group database (doc.location, doc.collectedAt,')
  console.log('and the `level` field of saved tangy-location input values).')
  console.log('Usage:')
  console.log('       rename-location-level <groupId> <fromLevel> <toLevel> [--write]')
  console.log('Example:')
  console.log('       rename-location-level group-b8808f5a-... Ward Shehia')
  console.log('Dry run unless --write is given.')
  process.exit(positional.length === 3 ? 0 : 1)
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

// Rename a key on a flat level->value map (doc.location / doc.collectedAt), preserving
// insertion order so a rewritten doc still reads Region, District, Shehia, School.
function renameMapKey (map) {
  if (!map || typeof map !== 'object' || !Object.prototype.hasOwnProperty.call(map, fromLevel)) { return null }
  const next = {}
  Object.keys(map).forEach(k => { next[k === fromLevel ? toLevel : k] = map[k] })
  return next
}

// Rename the `level` of any node in a saved tangy-location value. The node's id, value and
// label are left exactly as they were.
function renameInputLevels (inputs) {
  let changed = false
  ;(inputs || []).forEach(input => {
    if (!input || input.tagName !== 'TANGY-LOCATION' || !Array.isArray(input.value)) { return }
    input.value.forEach(node => {
      if (node && node.level === fromLevel) { node.level = toLevel; changed = true }
    })
  })
  return changed
}

// Walk the whole document for embedded location data (e.g. `metadata.studentRegistrationDoc.location[].level`).
// Deliberately narrow to avoid corrupting answers: an object with `level: <fromLevel>` plus `value`,
// or a nested `location`/`collectedAt` map keyed by the old level.
function renameDeep (node, keyName) {
  let changed = false
  if (Array.isArray(node)) {
    node.forEach(child => { if (renameDeep(child, keyName)) { changed = true } })
    return changed
  }
  if (!node || typeof node !== 'object') { return false }

  if (node.level === fromLevel && Object.prototype.hasOwnProperty.call(node, 'value')) {
    node.level = toLevel
    changed = true
  }

  for (const key of Object.keys(node)) {
    if ((key === 'location' || key === 'collectedAt') && node[key] && !Array.isArray(node[key])) {
      const renamed = renameMapKey(node[key])
      if (renamed) { node[key] = renamed; changed = true }
    }
    if (renameDeep(node[key], key)) { changed = true }
  }
  return changed
}

function migrate (doc) {
  let changed = false
  const location = renameMapKey(doc.location)
  if (location) { doc.location = location; changed = true }
  const collectedAt = renameMapKey(doc.collectedAt)
  if (collectedAt) { doc.collectedAt = collectedAt; changed = true }
  ;(doc.items || []).forEach(item => { if (renameInputLevels(item.inputs)) { changed = true } })
  // Then sweep everything the three named places do not reach: embedded copies of other documents,
  // `metadata`, and any future field that carries a location without anyone updating this script.
  if (renameDeep(doc, null)) { changed = true }
  return changed
}

async function main () {
  console.log((write ? 'MIGRATING' : 'DRY RUN --') + ' ' + fromLevel + ' -> ' + toLevel + ' in ' + groupId)

  const byForm = {}
  let scanned = 0
  let changedCount = 0
  let written = 0
  let startkey = null

  while (true) {
    let path = groupId + '/_all_docs?include_docs=true&limit=' + (PAGE + 1)
    if (startkey) { path += '&startkey=' + encodeURIComponent(JSON.stringify(startkey)) }
    const page = await couch(path)
    const rows = page.rows || []
    if (rows.length === 0) { break }

    // Overlap row: the (PAGE+1)th row is the next page's first key, not this page's work.
    const hasMore = rows.length > PAGE
    const work = hasMore ? rows.slice(0, PAGE) : rows
    startkey = hasMore ? rows[PAGE].key : null

    const batch = []
    for (const row of work) {
      const doc = row.doc
      if (!doc || typeof doc._id !== 'string' || doc._id.startsWith('_design')) { continue }
      scanned++
      if (!migrate(doc)) { continue }
      changedCount++
      const formId = (doc.form && doc.form.id) || doc.type || '(no form)'
      byForm[formId] = (byForm[formId] || 0) + 1
      batch.push(doc)
    }

    if (write && batch.length > 0) {
      const results = await couch(groupId + '/_bulk_docs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docs: batch })
      })
      results.forEach(r => {
        if (r.error) { console.log('  ! ' + r.id + ': ' + r.error + ' (' + r.reason + ') -- re-run to retry') }
        else { written++ }
      })
    }

    if (!hasMore) { break }
  }

  console.log('scanned ' + scanned + ' doc(s); ' + changedCount + ' carry ' + fromLevel + ':')
  Object.keys(byForm).sort().forEach(f => console.log('  ' + f + ': ' + byForm[f]))
  if (write) {
    console.log('wrote ' + written + ' of ' + changedCount + ' doc(s).')
    if (written < changedCount) { process.exitCode = 1 }
  }
  else if (changedCount > 0) { console.log('Nothing written. Re-run with --write to apply.') }
  else { console.log('Nothing to do -- already migrated.') }
}

main().catch(e => { console.error('FAILED: ' + (e.message || e)); process.exit(1) })
