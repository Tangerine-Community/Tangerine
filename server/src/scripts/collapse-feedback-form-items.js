#!/usr/bin/env node
/**
 * Collapse feedback that is the same message under many subtask keys into one form-wide item (`formItem: '*'`).
 * Groups by (message, customJSCode, percentile, tag); a '*' item also answers subtasks with no feedback before.
 *   collapse-feedback-form-items.js [group-content-dir] [--write]   (run after split-feedback-files.js; idempotent)
 */
const fs = require('fs')
const path = require('path')

const ALL_FORM_ITEMS = '*'
const GROUPS_DIR = '/tangerine/groups'

const args = process.argv.slice(2)
const write = args.includes('--write')
const dirArg = args.find(a => !a.startsWith('--'))

if (args.includes('--help')) {
  console.log('Collapse identical feedback repeated across subtasks into one whole-form item.')
  console.log('Usage:')
  console.log('       collapse-feedback-form-items.js [group-content-dir] [--write]')
  console.log('With no directory, sweeps every group under ' + GROUPS_DIR + '.')
  process.exit()
}

// An identity key needs a separator that cannot occur inside a message.
const SEP = String.fromCharCode(31)
const norm = v => String(v == null ? '' : v).trim()
const mb = n => (n / 1048576).toFixed(2) + ' MB'

function collapseFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8')
  let parsed
  try { parsed = JSON.parse(raw) } catch (e) { return { error: 'unparseable: ' + e.message } }
  const items = Array.isArray(parsed) ? parsed : (parsed.items || [])
  const formId = (parsed && parsed.formId) || path.basename(filePath).replace(/^feedback-|\.json$/g, '')
  if (!items.length) return { skipped: 'empty' }

  const groups = new Map()
  for (const item of items) {
    // An item already scoped to the whole form is its own group and never merged with others.
    const key = [norm(item.message), norm(item.customJSCode), String(item.percentile), norm(item.tag)].join(SEP)
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(item)
  }

  const out = []
  let collapsed = 0, replacedKeys = 0
  for (const group of groups.values()) {
    const subtasks = new Set(group.map(i => i.formItem))
    if (subtasks.size < 2 || subtasks.has(ALL_FORM_ITEMS)) { out.push(...group); continue }
    // Keep the first item's id so anything already referring to it still resolves.
    out.push(Object.assign({}, group[0], { formItem: ALL_FORM_ITEMS }))
    collapsed++
    replacedKeys += subtasks.size
  }

  if (!collapsed) return { skipped: 'nothing repeated across subtasks' }

  const after = JSON.stringify({ formId, items: out })
  const report = {
    formId, collapsed, replacedKeys, removedItems: items.length - out.length,
    before: Buffer.byteLength(raw), after: Buffer.byteLength(after), changed: true,
  }
  if (write) {
    const backup = filePath + '.before-form-item-collapse'
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, raw)
    fs.writeFileSync(filePath, after)
    report.written = true
  }
  return report
}

function report(label, r) {
  if (r.error) { console.log('FAIL ' + label + ': ' + r.error); return }
  if (r.skipped) { return }   // quiet: most files have nothing to do
  console.log((r.written ? 'ok   ' : 'dry  ') + label
    + ' | ' + r.collapsed + " message(s) -> '" + ALL_FORM_ITEMS + "'"
    + ' across ' + r.replacedKeys + ' subtask keys'
    + ', ' + r.removedItems + ' items removed'
    + ' | ' + mb(r.before) + ' -> ' + mb(r.after))
}

const dirs = []
if (dirArg) {
  dirs.push({ label: path.basename(dirArg), dir: dirArg })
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

let touchedFiles = 0, beforeTotal = 0, afterTotal = 0
for (const { label, dir } of dirs) {
  let names = []
  try { names = fs.readdirSync(dir).filter(n => /^feedback-.*\.json$/.test(n)) } catch (_) { continue }
  for (const name of names) {
    const r = collapseFile(path.join(dir, name))
    if (r.changed) { touchedFiles++; beforeTotal += r.before; afterTotal += r.after }
    report(label + '/' + name, r)
  }
}

console.log('')
if (!write) console.log('DRY RUN — nothing written. Re-run with --write to apply. ' + touchedFiles + ' file(s) would change, ' + mb(beforeTotal) + ' -> ' + mb(afterTotal) + '.')
else console.log('Done. ' + touchedFiles + ' file(s) collapsed, ' + mb(beforeTotal) + ' -> ' + mb(afterTotal) + '; each original preserved as *.before-form-item-collapse.')
