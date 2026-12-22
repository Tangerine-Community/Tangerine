/**
 * Copy student identity `phone` values into annex records (a copy forward: the old value is never deleted).
 * Dry run by default (`node src/scripts/migrate-phone-to-annex.js --group=group-xyz [--write]`).
 * Requires the `student-annex` template to be stored first (roster add-on, Templates tab).
 */

const DB = require('../db.js')
const { requireTemplate } = require('../modules/roster/services/template-store')
const { buildStudentAnnex } = require('../modules/roster/services/student-core')
const { requireServiceAccountId } = require('../modules/roster/services/service-account')

// `db.find` is a plugin that `db.js` does not register -- `express-app.js` does, at boot. A script that
// skips this dies on `db.find is not a function`.
require('pouchdb').plugin(require('pouchdb-find'))

const args = process.argv.slice(2)
const write = args.includes('--write')
const groupArg = (args.find(a => a.startsWith('--group=')) || '').split('=')[1]

/** The value of one input on a response, or '' -- responses nest inputs under items. */
function inputValue (doc, name) {
  for (const item of doc.items || []) {
    for (const input of item.inputs || []) {
      if (input.name === name) return input.value === undefined || input.value === null ? '' : input.value
    }
  }
  return ''
}

/** The geographic path of a document, root-first, from its location map. */
function locationPathOf (doc, levels) {
  const map = doc.location || {}
  return levels.map(level => map[level]).filter(Boolean)
}

async function migrateGroup (groupId) {
  const db = new DB(groupId)

  const template = await requireTemplate(db, 'student-annex')
  const createdBy = await requireServiceAccountId(db)

  const identities = (await db.find({
    selector: { 'form.id': 'student-registration' }, limit: 999999
  })).docs || []

  // Which annexes already exist, so a second run is not a second annex for the same child.
  const annexed = new Set(((await db.find({
    selector: { 'form.id': 'student-annex' }, fields: ['annexOf'], limit: 999999
  })).docs || []).map(doc => doc.annexOf).filter(Boolean))

  const levels = ['Region', 'District', 'Ward', 'Shehia', 'School']
  const toWrite = []
  let skippedNoPhone = 0
  let skippedAlreadyAnnexed = 0

  for (const doc of identities) {
    const phone = String(inputValue(doc, 'phone')).trim()
    if (!phone) { skippedNoPhone++; continue }
    if (annexed.has(doc._id)) { skippedAlreadyAnnexed++; continue }
    const { doc: annex } = buildStudentAnnex({
      template: template.template,
      annexFields: { phone },
      annexOf: doc._id,
      createdBy,
      groupId,
      locationPath: locationPathOf(doc, levels)
    })
    toWrite.push({ annex, from: doc._id, phone })
  }

  console.log(`${groupId}: ${identities.length} identity record(s), ` +
    `${skippedNoPhone} with no phone, ${skippedAlreadyAnnexed} already annexed, ` +
    `${toWrite.length} to migrate`)
  for (const entry of toWrite) console.log(`  ${entry.from} -> annex, phone ${entry.phone}`)

  if (!write) {
    console.log('DRY RUN -- nothing written. Pass --write.')
    return { migrated: 0, planned: toWrite.length }
  }
  if (toWrite.length === 0) return { migrated: 0, planned: 0 }

  const result = await db.bulkDocs(toWrite.map(entry => entry.annex))
  // bulkDocs resolves even when individual documents are refused -- the per-document `error` is in the
  // body, which is exactly how a guard rejection reads as success in the logs.
  const failed = (result || []).filter(row => row && row.error)
  for (const row of failed) console.log(`  FAILED ${row.id}: ${row.error} ${row.reason || ''}`)
  console.log(`WROTE ${(result || []).length - failed.length} annex record(s), ${failed.length} failed`)
  return { migrated: (result || []).length - failed.length, planned: toWrite.length }
}

async function main () {
  if (!groupArg) {
    console.log('Usage: node src/scripts/migrate-phone-to-annex.js --group=group-xyz [--write]')
    process.exit(1)
  }
  try {
    await migrateGroup(groupArg)
  } catch (error) {
    // Printed, and a non-zero exit: a migration that fails quietly is indistinguishable from one that
    // found nothing to do.
    console.log(`FAILED: ${error.message}`)
    process.exit(1)
  }
}

if (require.main === module) main()

module.exports = { migrateGroup, inputValue, locationPathOf }
