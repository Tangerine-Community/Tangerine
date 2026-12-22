#!/usr/bin/env node
/**
 * Move each form's `feedbackItems` into a flat `feedback-<formId>.json` (service worker precache is top-level only),
 * stamping each item with a stable `id`. Idempotent; run after dedupe-feedback-percentiles.js.
 * Usage: split-feedback-files.js [group-content-dir] [--write]  (no directory sweeps every group)
 */
const fs = require('fs')
const { formsListText, writeFormsList } = require('../forms/forms-list.js')
const path = require('path')

const GROUPS_DIR = '/tangerine/groups'

const args = process.argv.slice(2)
const write = args.includes('--write')
const dirArg = args.find(a => !a.startsWith('--'))

if (args.includes('--help')) {
  console.log('Move per-form feedback out of forms.json into feedback-<formId>.json.')
  console.log('Usage:')
  console.log('       split-feedback-files.js [group-content-dir] [--write]')
  console.log('With no directory, sweeps every group under ' + GROUPS_DIR + '.')
  process.exit()
}

const mb = n => (n / 1048576).toFixed(2) + ' MB'

// Ids only have to be unique within one form's file, and they are written once and then kept,
// so a counter plus the form id is enough — and it stays readable in the JSON.
const idFor = (formId, index) => 'fb-' + formId.replace(/^form-/, '').slice(0, 8) + '-' + index

function splitGroup(dir) {
  const formsPath = path.join(dir, 'forms.json')
  const raw = fs.readFileSync(formsPath, 'utf8')
  let forms
  try { forms = JSON.parse(raw) } catch (e) { return { error: 'unparseable forms.json: ' + e.message } }
  if (!Array.isArray(forms)) return { error: 'forms.json is not an array' }

  const written = []
  let movedItems = 0, movedForms = 0

  for (const form of forms) {
    if (!Array.isArray(form.feedbackItems) || !form.feedbackItems.length) continue

    const filePath = path.join(dir, 'feedback-' + form.id + '.json')
    // An existing file is the newer source (the editor writes it), so merge rather than
    // clobber: file items win, forms.json items only fill in ids the file does not have.
    let existing = []
    if (fs.existsSync(filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8'))
        existing = Array.isArray(parsed) ? parsed : (parsed.items || [])
      } catch (e) { return { error: 'unparseable ' + path.basename(filePath) + ': ' + e.message } }
    }

    const byId = new Map(existing.filter(i => i.id).map(i => [i.id, i]))
    form.feedbackItems.forEach((item, index) => {
      const id = item.id || idFor(form.id, index)
      if (byId.has(id)) return                     // the file already has this one
      byId.set(id, Object.assign({ id }, item))
      movedItems++
    })

    const out = { formId: form.id, items: [...byId.values()] }
    if (write) {
      fs.writeFileSync(filePath, JSON.stringify(out))
      written.push(path.basename(filePath))
    }
    // forms.json stops carrying feedback at all; the client reads the file, and falls back to
    // forms.json only for groups this has not run on yet.
    delete form.feedbackItems
    movedForms++
  }

  if (!movedForms) return { skipped: 'no feedback in forms.json' }

  const after = formsListText(forms)
  const report = {
    movedForms, movedItems, files: written.length,
    before: Buffer.byteLength(raw), after: Buffer.byteLength(after), changed: true,
  }
  if (write) {
    const backup = formsPath + '.before-feedback-split'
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
    + ' | ' + r.movedForms + ' forms, ' + r.movedItems + ' items -> ' + r.files + ' file(s)'
    + ' | forms.json ' + mb(r.before) + ' -> ' + mb(r.after))
}

const dirs = []
if (dirArg) {
  dirs.push({ label: dirArg, dir: dirArg })
} else {
  if (!fs.existsSync(GROUPS_DIR)) {
    console.error('no ' + GROUPS_DIR + ' — pass a group content dir explicitly.')
    process.exit(1)
  }
  for (const name of fs.readdirSync(GROUPS_DIR)) {
    const dir = path.join(GROUPS_DIR, name, 'client')
    try { if (fs.statSync(dir).isDirectory()) dirs.push({ label: name, dir }) } catch (_) {}
  }
}

let touched = 0
for (const { label, dir } of dirs) {
  if (!fs.existsSync(path.join(dir, 'forms.json'))) { console.log('skip ' + label + ' (no forms.json)'); continue }
  const r = splitGroup(dir)
  if (r.changed) touched++
  report(label, r)
}

if (!write) console.log('\nDRY RUN — nothing written. Re-run with --write to apply. ' + touched + ' group(s) would change.')
else console.log('\nDone. ' + touched + ' group(s) split; each forms.json preserved as forms.json.before-feedback-split.')
