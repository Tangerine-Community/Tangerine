#!/usr/bin/env node
/**
 * Collapse per-band feedback that is the same message in all bands into one item with `percentile: 'all'`.
 * Per subtask: drop exact duplicate bands, collapse identical message and customJSCode, else leave band-specific copy alone.
 *   dedupe-feedback-percentiles.js [group-content-dir] [--write]   (no dir sweeps every group; idempotent; no write without --write)
 */
const fs = require('fs')
const { formsListText, writeFormsList } = require('../forms/forms-list.js')
const path = require('path')

const ALL = 'all'
const GROUPS_DIR = '/tangerine/groups'

const args = process.argv.slice(2)
const write = args.includes('--write')
const dirArg = args.find(a => !a.startsWith('--'))

if (args.includes('--help')) {
  console.log('Collapse per-band feedback duplicated across all five bands into one \'all\' entry.')
  console.log('Usage:')
  console.log('       dedupe-feedback-percentiles [group-content-dir] [--write]')
  console.log('With no directory, sweeps every group under ' + GROUPS_DIR + '.')
  process.exit()
}

const norm = v => String(v == null ? '' : v).trim()
const mb = n => (n / 1048576).toFixed(2) + ' MB'

/** Collapse one group's forms.json. Returns a report; writes only when `write`. */
function dedupeGroup(formsPath) {
  const raw = fs.readFileSync(formsPath, 'utf8')
  let forms
  try { forms = JSON.parse(raw) } catch (e) { return { error: 'unparseable forms.json: ' + e.message } }
  if (!Array.isArray(forms)) return { error: 'forms.json is not an array' }

  let collapsedSubtasks = 0, droppedDuplicates = 0, removedItems = 0, keptBanded = 0, hadAny = false

  for (const form of forms) {
    if (!Array.isArray(form.feedbackItems) || !form.feedbackItems.length) continue
    hadAny = true

    const bySubtask = new Map()
    for (const item of form.feedbackItems) {
      const key = item.formItem
      if (!bySubtask.has(key)) bySubtask.set(key, [])
      bySubtask.get(key).push(item)
    }

    const out = []
    for (const items of bySubtask.values()) {
      // 1. exact duplicate bands — the same band written twice for one subtask.
      const seen = new Set()
      const unique = []
      for (const item of items) {
        const band = String(item.percentile)
        if (seen.has(band)) { droppedDuplicates++; continue }
        seen.add(band)
        unique.push(item)
      }

      // Already migrated, or a single entry: nothing to collapse.
      if (unique.length === 1) { out.push(...unique); continue }

      // 2. identical across every band → one 'all' entry.
      const messages = new Set(unique.map(i => norm(i.message)))
      const jsCode = new Set(unique.map(i => norm(i.customJSCode)))
      if (messages.size === 1 && jsCode.size === 1) {
        const keeper = Object.assign({}, unique[0], { percentile: ALL })
        // percentileTitle is a display string cached by the editor; it would now be a lie.
        delete keeper.percentileTitle
        out.push(keeper)
        collapsedSubtasks++
        removedItems += unique.length - 1
        continue
      }

      // 3. genuinely band-specific — leave every band in place.
      keptBanded++
      out.push(...unique)
    }

    form.feedbackItems = out
  }

  if (!hadAny) return { skipped: 'no feedback' }

  const after = formsListText(forms)
  const report = {
    collapsedSubtasks, keptBanded, droppedDuplicates, removedItems,
    before: Buffer.byteLength(raw), after: Buffer.byteLength(after),
    changed: removedItems > 0 || droppedDuplicates > 0,
  }
  if (write && report.changed) {
    // Keep a copy next to the original; this rewrites authored content.
    const backup = formsPath + '.before-feedback-dedupe'
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, raw)
    writeFormsList(formsPath, forms)
    report.written = true
  }
  return report
}

function report(label, r) {
  if (r.error) { console.log('FAIL ' + label + ': ' + r.error); return }
  if (r.skipped) { console.log('skip ' + label + ' (' + r.skipped + ')'); return }
  console.log((r.written ? 'ok   ' : 'dry  ') + label
    + ' | ' + r.collapsedSubtasks + " subtasks -> '" + ALL + "'"
    + ', ' + r.keptBanded + ' kept banded'
    + ', ' + r.droppedDuplicates + ' dup bands dropped'
    + ', ' + r.removedItems + ' items removed'
    + ' | ' + mb(r.before) + ' -> ' + mb(r.after))
}

// One group, or every group.
const dirs = []
if (dirArg) {
  dirs.push({ label: dirArg, dir: dirArg })
} else {
  if (!fs.existsSync(GROUPS_DIR)) {
    console.error('no ' + GROUPS_DIR + ' — pass a group content dir explicitly.')
    process.exit(1)
  }
  for (const name of fs.readdirSync(GROUPS_DIR)) {
    // A group's content (and its forms.json) lives in client/.
    const dir = path.join(GROUPS_DIR, name, 'client')
    try { if (fs.statSync(dir).isDirectory()) dirs.push({ label: name, dir }) } catch (_) {}
  }
}

let touched = 0
for (const { label, dir } of dirs) {
  const formsPath = path.join(dir, 'forms.json')
  if (!fs.existsSync(formsPath)) { console.log('skip ' + label + ' (no forms.json)'); continue }
  const r = dedupeGroup(formsPath)
  if (r.changed) touched++
  report(label, r)
}

if (!write) console.log('\nDRY RUN — nothing written. Re-run with --write to apply. ' + touched + ' group(s) would change.')
else console.log('\nDone. ' + touched + ' group(s) rewritten; each original preserved as forms.json.before-feedback-dedupe.')
