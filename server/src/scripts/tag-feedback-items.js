#!/usr/bin/env node
/**
 * Stamp a default `tag` (lesson) on feedback items that have none; never overwrites a tag.
 * Usage: tag-feedback-items.js [group-content-dir] [--tag=lesson] [--label=...] [--write]
 * `--tag=other` needs `--label`. Does not split multi-part messages (authoring work).
 */
const fs = require('fs')
const path = require('path')

const GROUPS_DIR = '/tangerine/groups'
const VALID = ['activity', 'lesson', 'other']

const args = process.argv.slice(2)
const write = args.includes('--write')
const arg = name => {
  const hit = args.find(a => a.indexOf('--' + name + '=') === 0)
  return hit ? hit.split('=').slice(1).join('=') : ''
}
const dirArg = args.find(a => a.indexOf('--') !== 0)
const tag = arg('tag') || 'lesson'
const label = arg('label')

if (args.includes('--help')) {
  console.log('Stamp a kind on feedback items that have none.')
  console.log('Usage:')
  console.log('       tag-feedback-items.js [group-content-dir] [--tag=lesson] [--label=...] [--write]')
  process.exit()
}
if (VALID.indexOf(tag) === -1) {
  console.error("--tag must be one of: " + VALID.join(', '))
  process.exit(1)
}
if (tag === 'other' && !label) {
  console.error("--tag=other needs --label, since 'other' is the kind that names itself.")
  process.exit(1)
}

function tagFile(filePath) {
  const raw = fs.readFileSync(filePath, 'utf8')
  let parsed
  try { parsed = JSON.parse(raw) } catch (e) { return { error: 'unparseable: ' + e.message } }
  const items = Array.isArray(parsed) ? parsed : (parsed.items || [])
  const formId = (parsed && parsed.formId) || path.basename(filePath).replace(/^feedback-|\.json$/g, '')

  let stamped = 0
  for (const item of items) {
    if (item.tag) continue
    item.tag = tag
    if (tag === 'other') { item.tagLabel = label }
    stamped++
  }
  if (!stamped) return { skipped: true }

  if (write) fs.writeFileSync(filePath, JSON.stringify({ formId, items }))
  return { stamped, total: items.length, written: write, changed: true }
}

const dirs = []
if (dirArg) {
  dirs.push({ label: path.basename(dirArg), dir: dirArg })
} else {
  for (const name of fs.readdirSync(GROUPS_DIR)) {
    const dir = path.join(GROUPS_DIR, name, 'client')
    try { if (fs.statSync(dir).isDirectory()) dirs.push({ label: name, dir }) } catch (_) {}
  }
}

let total = 0
for (const { label: groupLabel, dir } of dirs) {
  let names = []
  try { names = fs.readdirSync(dir).filter(n => /^feedback-.*\.json$/.test(n)) } catch (_) { continue }
  for (const name of names) {
    const r = tagFile(path.join(dir, name))
    if (r.error) { console.log('FAIL ' + name + ': ' + r.error); continue }
    if (r.skipped) continue
    total += r.stamped
    console.log((r.written ? 'ok   ' : 'dry  ') + groupLabel + '/' + name
      + " | " + r.stamped + ' of ' + r.total + " item(s) -> '" + tag + "'" + (label ? " (" + label + ")" : ''))
  }
}

console.log('')
if (!write) console.log('DRY RUN — nothing written. Re-run with --write to apply. ' + total + ' item(s) would be tagged.')
else console.log('Done. ' + total + ' item(s) tagged.')
