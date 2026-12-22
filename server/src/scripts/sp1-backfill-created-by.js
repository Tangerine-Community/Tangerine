#!/usr/bin/env node

// Backfill `createdBy` (from the record's `userProfileId` input) on records that predate it. Never
// overwrites an existing `createdBy`; stamps only for a real user-profile. Dry run unless --write.
//   sp1-backfill-created-by.js <groupId> [--user <profileId>] [--write] | --report [--user <profileId>]

const fetch = require('node-fetch')

const COUCH = (process.env.T_COUCHDB_ENDPOINT || '').replace(/\/$/, '')
// Sized for large sites. Every page is read with include_docs and its stampable docs bulk-written
// back, so the page is what CouchDB holds in memory at once; 500 full responses at a time, back to
// back with no pause, took a large site's CouchDB down mid-upgrade. Tunable per run via env.
const envNumber = (name, fallback) => process.env[name] !== undefined && process.env[name] !== '' ? Number(process.env[name]) : fallback
const PAGE = envNumber('BACKFILL_PAGE', 100)
const PAUSE_MS = envNumber('BACKFILL_PAUSE_MS', 500)
const RETRY_MS = envNumber('BACKFILL_RETRY_MS', 5000)
const MAX_WAIT_MS = envNumber('BACKFILL_MAX_WAIT_MS', 15 * 60 * 1000)

const args = process.argv.slice(2)
const write = args.includes('--write')
const report = args.includes('--report')
const userIdx = args.indexOf('--user')
const onlyUser = userIdx !== -1 ? args[userIdx + 1] : null
// Skip the value that follows --user, but only when --user is actually present: with
// userIdx at -1, `i !== userIdx + 1` would discard argument 0, i.e. the groupId.
const positional = args.filter((a, i) => !a.startsWith('--') && !(userIdx !== -1 && i === userIdx + 1))
const groupId = positional[0]

if (args.includes('--help') || !groupId) {
  console.log('Backfill the SP1 `createdBy` stamp from each response\'s userProfileId input,')
  console.log('so an "upload-only + own records" user can actually download their own data.')
  console.log('Usage:')
  console.log('       sp1-backfill-created-by <groupId> [--user <profileId>] [--write]')
  console.log('       sp1-backfill-created-by <groupId> --report [--user <profileId>]')
  console.log('Dry run unless --write is given. --report reconciles the editor\'s Records')
  console.log('column against what the pull can actually deliver, and writes nothing.')
  process.exit(groupId ? 0 : 1)
}
if (!COUCH) {
  console.error('T_COUCHDB_ENDPOINT is not set; run this inside the tangerine container.')
  process.exit(1)
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms))

// A refused connection or 5xx means CouchDB is down: wait and retry (writes are idempotent).
// A 4xx is a real error and throws at once.
async function couch (path, options) {
  const deadline = Date.now() + MAX_WAIT_MS
  while (true) {
    let res
    try {
      res = await fetch(COUCH + '/' + path, options)
    } catch (e) {
      if (Date.now() > deadline) { throw e }
      console.log('  CouchDB unreachable (' + (e.code || e.message) + '); waiting ' + RETRY_MS + 'ms and retrying')
      await sleep(RETRY_MS)
      continue
    }
    const body = await res.json().catch(() => ({}))
    if (res.status >= 500 && Date.now() <= deadline) {
      console.log('  CouchDB answered ' + res.status + '; waiting ' + RETRY_MS + 'ms and retrying')
      await sleep(RETRY_MS)
      continue
    }
    if (!res.ok) { throw Object.assign(new Error(path + ' -> ' + res.status + ' ' + JSON.stringify(body)), { status: res.status }) }
    return body
  }
}

function inputValue (doc, name) {
  for (const item of doc.items || []) {
    for (const input of item.inputs || []) {
      if (input && input.name === name) { return input.value }
    }
  }
  return undefined
}

// Walk every response in the group once, handing each to a visitor. Paginated with an
// overlap row: the (PAGE+1)th row is the next page's first key, not this page's work.
async function eachResponse (visit) {
  let startkey = null
  while (true) {
    let path = groupId + '/_all_docs?include_docs=true&limit=' + (PAGE + 1)
    if (startkey) { path += '&startkey=' + encodeURIComponent(JSON.stringify(startkey)) }
    const page = await couch(path)
    const rows = page.rows || []
    if (rows.length === 0) { return }

    const hasMore = rows.length > PAGE
    const work = hasMore ? rows.slice(0, PAGE) : rows
    startkey = hasMore ? rows[PAGE].key : null

    for (const row of work) {
      const doc = row.doc
      if (!doc || typeof doc._id !== 'string' || doc._id.startsWith('_design')) { continue }
      if (doc.collection !== 'TangyFormResponse') { continue }
      visit(doc)
    }
    if (!hasMore) { return }
    await sleep(PAUSE_MS)
  }
}

// Profile ids from the `responsesByFormId` view the server already maintains, keys only. This was
// an unindexed `_find` on `form.id` -- a full scan of the whole group -- run first thing for every
// group in the upgrade.
async function loadProfiles () {
  const res = await couch(groupId + '/_design/responsesByFormId/_view/responsesByFormId?key=' + encodeURIComponent('"user-profile"'))
  return new Set((res.rows || []).map(r => r.id))
}

// The stamping rules (see SAFETY RULES above), shared by the scan and the conflict re-read.
function ownerToStamp (doc, profiles) {
  if (doc.createdBy) { return { skip: 'alreadyStamped' } }
  const raw = inputValue(doc, 'userProfileId')
  const owner = typeof raw === 'string' ? raw.trim() : ''
  if (!owner) { return { skip: 'noUserProfileId' } }
  if (!profiles.has(owner)) { return { skip: 'unknownUser' } }
  if (onlyUser && owner !== onlyUser) { return { skip: 'otherUser' } }
  return { owner }
}

// Row errors that mean the database will never take this write as it stands.
const REFUSALS = ['forbidden', 'unauthorized']
const CONFLICT_ATTEMPTS = 5

// Another writer saved the doc between our read and our write: re-read the latest revision, apply
// the same rules to it, and write again -- the retry-on-conflict rule mutateDoc follows.
async function restamp (id, profiles) {
  for (let i = 0; i < CONFLICT_ATTEMPTS; i++) {
    let doc
    try {
      doc = await couch(groupId + '/' + encodeURIComponent(id))
    } catch (e) {
      if (e.status === 404) { return { left: 'was deleted' } }
      throw e
    }
    const { owner, skip } = ownerToStamp(doc, profiles)
    if (skip) { return { left: skip === 'alreadyStamped' ? 'is already stamped' : 'is no longer stampable' } }
    doc.createdBy = owner
    const [r] = await couch(groupId + '/_bulk_docs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ docs: [doc] })
    })
    if (r.error !== 'conflict') { return r }
  }
  return { error: 'conflict', reason: 'kept changing after ' + CONFLICT_ATTEMPTS + ' attempts' }
}

function bump (map, key) { map[key] = (map[key] || 0) + 1 }

function pad (s, n) { s = String(s); return s + ' '.repeat(Math.max(0, n - s.length)) }

// Reconcile the Records column (`userProfileId` input) against the pull (`createdBy`): a doc is
// pullable, stampable (no createdBy; what --write fixes) or foreign (never stamped by --write).
async function runReport () {
  console.log('REPORT -- ' + groupId + (onlyUser ? ' / ' + onlyUser : ' (all users)'))
  console.log('read-only; nothing is written.\n')

  const profiles = await loadProfiles()
  console.log('known user profiles: ' + profiles.size)
  if (onlyUser && !profiles.has(onlyUser)) {
    console.error('REFUSING: ' + onlyUser + ' is not a user-profile doc in this group.')
    process.exit(1)
  }

  // Per-attributed-user tallies, so a whole-group report is still readable.
  const users = {}
  const userOf = id => (users[id] = users[id] || {
    counted: 0, pullable: 0, stampable: 0, foreign: 0, unknownAttrib: 0,
    extraPullable: 0, byForm: { pullable: {}, stampable: {}, foreign: {} }, owners: {}
  })

  let responses = 0
  let profileDocs = 0

  await eachResponse(doc => {
    responses++
    const isProfile = doc.form && doc.form.id === 'user-profile'
    if (isProfile) { profileDocs++ }
    const formId = (doc.form && doc.form.id) || doc.type || '(no form)'

    const raw = inputValue(doc, 'userProfileId')
    const attributed = typeof raw === 'string' ? raw.trim() : ''
    const owner = typeof doc.createdBy === 'string' ? doc.createdBy.trim() : ''

    // The Records column's own arithmetic: keyed on the input, profile subtracted.
    if (attributed && (!onlyUser || attributed === onlyUser)) {
      const u = userOf(attributed)
      if (!isProfile) {
        u.counted++
        if (!profiles.has(attributed)) { u.unknownAttrib++ }
        if (!owner) { u.stampable++; bump(u.byForm.stampable, formId) }
        else if (owner === attributed) { u.pullable++; bump(u.byForm.pullable, formId) }
        else { u.foreign++; bump(u.byForm.foreign, formId); bump(u.owners, owner) }
      }
    }

    // Pullable but never counted -- the other side of the mismatch.
    if (owner && owner !== attributed && (!onlyUser || owner === onlyUser)) {
      userOf(owner).extraPullable++
    }
    return false
  })

  console.log('responses scanned: ' + responses + ' (' + profileDocs + ' user-profile)\n')

  const ids = Object.keys(users).sort((a, b) => users[b].counted - users[a].counted)
  if (!ids.length) { console.log('No responses are attributed to ' + (onlyUser || 'any user') + '.'); return }

  if (!onlyUser) {
    console.log(pad('attributed to', 40) + pad('column', 8) + pad('pullable', 10)
      + pad('stampable', 11) + 'foreign')
    ids.forEach(id => {
      const u = users[id]
      console.log(pad(id, 40) + pad(u.counted, 8) + pad(u.pullable, 10)
        + pad(u.stampable, 11) + u.foreign)
    })
    console.log('')
  }

  ids.forEach(id => {
    const u = users[id]
    console.log('=== ' + id + (profiles.has(id) ? '' : '  (NO PROFILE DOC IN THIS GROUP)'))
    console.log('  Records column should read: ' + u.counted)
    console.log('  already pullable (createdBy === them): ' + u.pullable)
    Object.keys(u.byForm.pullable).sort().forEach(f => console.log('      ' + f + ': ' + u.byForm.pullable[f]))
    console.log('  stampable by --write (no createdBy):   ' + u.stampable)
    Object.keys(u.byForm.stampable).sort().forEach(f => console.log('      ' + f + ': ' + u.byForm.stampable[f]))
    console.log('  foreign (createdBy === someone else):  ' + u.foreign + '  <-- --write will NOT touch these')
    Object.keys(u.byForm.foreign).sort().forEach(f => console.log('      ' + f + ': ' + u.byForm.foreign[f]))
    Object.keys(u.owners).sort((a, b) => u.owners[b] - u.owners[a]).forEach(o =>
      console.log('      owned by ' + o + ': ' + u.owners[o] + (profiles.has(o) ? '' : '  (not a profile here)')))
    if (u.unknownAttrib) { console.log('  attributed to an id with no profile doc: ' + u.unknownAttrib) }
    if (u.extraPullable) { console.log('  pullable but NOT in the column (createdBy them, input says otherwise): ' + u.extraPullable) }
    console.log('  => after --write they could pull ' + (u.pullable + u.stampable) + ' of ' + u.counted
      + (u.foreign ? ', leaving ' + u.foreign + ' needing a decision' : ''))
    console.log('')
  })

  console.log('Reminder: the pull also needs each form to be pull-enabled in the group\'s sync')
  console.log('settings. A stamped record on a form the client never pulls still will not arrive.')
}

async function main () {
  if (report) { return runReport() }
  console.log((write ? 'BACKFILLING' : 'DRY RUN --') + ' createdBy in ' + groupId
    + (onlyUser ? ' for ' + onlyUser : ' (all users)'))

  // Every real profile in the group, so we only ever stamp an id that exists.
  const profiles = await loadProfiles()
  console.log('known user profiles: ' + profiles.size)
  if (onlyUser && !profiles.has(onlyUser)) {
    console.error('REFUSING: ' + onlyUser + ' is not a user-profile doc in this group.')
    process.exit(1)
  }

  const byForm = {}
  const byUser = {}
  const skipped = { alreadyStamped: 0, noUserProfileId: 0, unknownUser: 0 }
  let scanned = 0
  let candidates = 0
  let written = 0
  let refused = 0
  let failed = 0
  let startkey = null

  while (true) {
    let path = groupId + '/_all_docs?include_docs=true&limit=' + (PAGE + 1)
    if (startkey) { path += '&startkey=' + encodeURIComponent(JSON.stringify(startkey)) }
    const page = await couch(path)
    const rows = page.rows || []
    if (rows.length === 0) { break }

    const hasMore = rows.length > PAGE
    const work = hasMore ? rows.slice(0, PAGE) : rows
    startkey = hasMore ? rows[PAGE].key : null

    const batch = []
    for (const row of work) {
      const doc = row.doc
      if (!doc || typeof doc._id !== 'string' || doc._id.startsWith('_design')) { continue }
      if (doc.collection !== 'TangyFormResponse') { continue }
      if (doc.form && doc.form.id === 'user-profile') { continue }
      scanned++

      const { owner, skip } = ownerToStamp(doc, profiles)
      if (skip) { if (skip !== 'otherUser') { skipped[skip]++ } continue }

      doc.createdBy = owner
      candidates++
      const formId = (doc.form && doc.form.id) || doc.type || '(no form)'
      byForm[formId] = (byForm[formId] || 0) + 1
      byUser[owner] = (byUser[owner] || 0) + 1
      batch.push(doc)
    }

    if (write && batch.length > 0) {
      const results = await couch(groupId + '/_bulk_docs', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ docs: batch })
      })
      for (const r of results) {
        const outcome = r.error === 'conflict' ? await restamp(r.id, profiles) : r
        if (outcome.ok) { written++; continue }
        if (outcome.left) { console.log('  ' + r.id + ': changed meanwhile and ' + outcome.left + '; left alone'); continue }
        if (REFUSALS.includes(outcome.error)) {
          // A refusal is permanent: log it and carry on (owner ruling 11-17).
          refused++
          console.log('  ! ' + r.id + ': ' + outcome.error + ' (' + outcome.reason + ') -- refused, not retried')
        } else {
          failed++
          console.log('  ! ' + r.id + ': ' + outcome.error + ' (' + outcome.reason + ') -- re-run to retry')
        }
      }
    }

    if (!hasMore) { break }
    await sleep(PAUSE_MS)
  }

  console.log('scanned ' + scanned + ' response(s)')
  console.log('  already stamped: ' + skipped.alreadyStamped)
  console.log('  no userProfileId input: ' + skipped.noUserProfileId)
  console.log('  userProfileId names no profile in this group: ' + skipped.unknownUser)
  console.log(candidates + ' to stamp:')
  Object.keys(byForm).sort().forEach(f => console.log('  ' + f + ': ' + byForm[f]))
  if (!onlyUser) {
    console.log('per user:')
    Object.keys(byUser).sort((a, b) => byUser[b] - byUser[a]).forEach(u => console.log('  ' + u + ': ' + byUser[u]))
  }
  if (write) {
    console.log('wrote ' + written + ' of ' + candidates + ' doc(s).')
    if (refused) { console.log('refused: ' + refused + ' (the database will not accept these; a re-run cannot change that)') }
    // Any other failed row is a failed run: exit non-zero so the caller (v3.50.2) retries it next start.
    if (failed) { console.log('failed: ' + failed); process.exitCode = 1 }
  }
  else if (candidates > 0) { console.log('Nothing written. Re-run with --write to apply.') }
  else { console.log('Nothing to do -- already backfilled.') }
}

main().catch(e => { console.error('FAILED: ' + (e.message || e)); process.exit(1) })
