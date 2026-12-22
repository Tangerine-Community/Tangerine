#!/usr/bin/env node

// Normalize the special forms.json entries (about, user-profile, reports, class/student-registration):
// `listed: false` hides them (a missing `listed` means listed). Idempotent; copies about/ only when absent.
//   normalize-special-forms.js [group-content-dir] [--write]   (rewrites leave forms.json.before-form-normalize)

const fs = require('fs')
const { formsListText, writeFormsList } = require('../forms/forms-list.js')
const path = require('path')

const GROUPS_DIR = '/tangerine/groups'
const ABOUT_TEMPLATE = '/tangerine/content-sets/default/client/about'

const args = process.argv.slice(2)
const write = args.includes('--write')
const dirArg = args.find(a => !a.startsWith('--'))

if (args.includes('--help')) {
  console.log('Normalize the about/user-profile/reports/registration entries of every group\'s forms.json.')
  console.log('Usage:')
  console.log('       normalize-special-forms.js [group-content-dir] [--write]')
  console.log('With no directory, sweeps every group under ' + GROUPS_DIR + '.')
  process.exit()
}

// id -> what the entry must end up saying. `title` is a fallback only: an existing
// non-empty title is a deliberate translation (SEF's about-equivalents are in Swahili,
// several groups' in Spanish) and is never overwritten.
const SPECIAL = {
  'about':                { type: 'about',                title: 'About' },
  'user-profile':         { type: 'user-profile',          title: 'User Profile' },
  'reports':              { type: 'reports',               title: 'Reports' },
  'class-registration':   { type: 'class-registration',    title: 'Class Registration' },
  'student-registration': { type: 'student-registration',  title: 'Student Registration' },
}

// The canonical about entry, matching content-sets/default/client/forms.json (which carries
// sync settings that v3.30.2's hand-written entry omitted) plus archived: true, since about
// is opened by its own route and never through the form list.
const ABOUT_ENTRY = {
  id: 'about',
  type: 'about',
  title: 'About',
  src: './assets/about/form.html',
  listed: false,
  archived: true,
  customSyncSettings: { enabled: false, push: false, pull: false, excludeIncomplete: false },
  couchdbSyncSettings: { enabled: true, filterByLocation: true, push: true, pull: true },
}

// Missing, empty — or the literal STRING "null"/"undefined", which one group has for two of
// its titles and which renders that word verbatim in the UI. A JSON null would be caught by
// the falsy check alone; "null" would not.
const isBlankTitle = title =>
  !title || !String(title).trim() || /^(null|undefined)$/i.test(String(title).trim())

function normalizeGroup(dir) {
  const formsPath = path.join(dir, 'forms.json')
  const raw = fs.readFileSync(formsPath, 'utf8')
  let forms
  try { forms = JSON.parse(raw) } catch (e) { return { error: 'unparseable forms.json: ' + e.message } }
  if (!Array.isArray(forms)) return { error: 'forms.json is not an array' }

  const changes = []

  for (const form of forms) {
    const spec = SPECIAL[form.id]
    if (!spec) continue
    // A case module's forms carry type: 'case', which the editor's Data tab reads to decide
    // whether to offer uploads. Never overwrite it, whatever the id happens to be.
    if (form.type === 'case') continue

    if (form.listed !== false) { form.listed = false; changes.push(form.id + '.listed') }
    if (form.type !== spec.type) { form.type = spec.type; changes.push(form.id + '.type') }
    if (isBlankTitle(form.title)) { form.title = spec.title; changes.push(form.id + '.title') }
  }

  // about is opened by route, not by list, so it is also archived — and it may be missing
  // outright in groups created before v3.30.2 ran, or after it aborted partway.
  const about = forms.find(form => form.id === 'about')
  if (!about) {
    forms.unshift(Object.assign({}, ABOUT_ENTRY))
    changes.push('about.added')
  } else if (about.archived !== true) {
    about.archived = true
    changes.push('about.archived')
  }

  // Only ever add the asset dir (never replace a customized about page), and only when the template
  // exists, or the run never converges.
  const aboutDir = path.join(dir, 'about')
  const needsAboutDir = !fs.existsSync(aboutDir) && fs.existsSync(ABOUT_TEMPLATE)
  if (needsAboutDir) changes.push('about/ dir')
  if (!fs.existsSync(aboutDir) && !fs.existsSync(ABOUT_TEMPLATE)) {
    console.log('warn ' + path.basename(path.dirname(dir)) + ': no about/ and no template at ' + ABOUT_TEMPLATE)
  }

  if (!changes.length) return { skipped: 'already normalized' }

  const after = formsListText(forms)
  const report = { changes, changed: true }
  if (write) {
    const backup = formsPath + '.before-form-normalize'
    if (!fs.existsSync(backup)) fs.writeFileSync(backup, raw)
    writeFormsList(formsPath, forms)
    if (needsAboutDir) fs.cpSync(ABOUT_TEMPLATE, aboutDir, { recursive: true })
    report.written = true
  }
  return report
}

function report(label, r) {
  if (r.error) { console.log('FAIL ' + label + ': ' + r.error); return }
  if (r.skipped) { console.log('skip ' + label + ' (' + r.skipped + ')'); return }
  console.log((r.written ? 'ok   ' : 'dry  ') + label + ' | ' + r.changes.join(', '))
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
  // Per-group try/catch: v3.30.2 let one unreadable group abort the sweep for all the rest.
  let r
  try { r = normalizeGroup(dir) } catch (e) { r = { error: e.message } }
  if (r.changed) touched++
  report(label, r)
}

if (!write) console.log('\nDRY RUN — nothing written. Re-run with --write to apply. ' + touched + ' group(s) would change.')
else console.log('\nDone. ' + touched + ' group(s) normalized; each forms.json preserved as forms.json.before-form-normalize.')
