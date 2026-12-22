#!/usr/bin/env node
/**
 * One-off migration for the /csv download gate: reads the state files in /csv once and records each export's files in a `csv_datasets` doc.
 * Unmappable files stay a 404; safe to re-run (a name already listed is never recorded again).
 *
 * Usage: backfill-csv-files.js [--write]     (without --write it only prints the plan)
 */
const path = require('path')

const stateNameOf = (fileName) => fileName.replace(/\.(zip|csv)$/, '.state.json')
const groupOf = (state) => {
  const match = /^(.+?)-reporting(-sanitized)?$/.exec((state && state.dbName) || '')
  return match ? match[1] : null
}
const csvNamesOf = (state) => ((state && state.csvs) || [])
  .filter(csv => csv && typeof csv.outputPath === 'string')
  .flatMap(csv => { const name = path.basename(csv.outputPath); return [name, stateNameOf(name)] })
const dateOf = (state) => Date.parse(state && state.startTime) || null

function planBackfill ({ stateFiles, docs }) {
  const owned = new Set(docs.flatMap(doc => doc.files || []))
  const claim = (names) => {
    const fresh = [...new Set(names)].filter(name => !owned.has(name))
    fresh.forEach(name => owned.add(name))
    return fresh
  }
  const updates = []
  const creates = []
  const skipped = []

  // 1. Existing dataset docs.
  for (const doc of docs) {
    if (doc.type || !doc.fileName) { continue }
    const stateName = stateNameOf(doc.fileName)
    const want = [doc.fileName, stateName, ...csvNamesOf(stateFiles[stateName])]
    const files = doc.files || []
    const missing = want.filter(name => !files.includes(name))
    claim(want)
    if (missing.length) { updates.push({ ...doc, files: [...files, ...missing] }) }
  }

  // 2. All-groups exports: `<id>.json` holding `groups`.
  for (const [name, state] of Object.entries(stateFiles)) {
    if (name.endsWith('.state.json') || !name.endsWith('.json') || !Array.isArray(state && state.groups)) { continue }
    const want = [name.replace(/\.json$/, '.zip'), name]
    for (const group of state.groups) {
      if (!group || typeof group.outputPath !== 'string') { continue }
      const zip = path.basename(group.outputPath)
      want.push(zip, stateNameOf(zip), ...csvNamesOf(stateFiles[stateNameOf(zip)]))
    }
    const files = claim(want)
    if (files.length) { creates.push({ type: 'csv-all-groups', allGroups: true, files, dateCreated: dateOf(state), backfilled: true }) }
  }

  // 3. Group datasets whose doc is gone, then 4. single-form exports. Datasets first, so a per-form
  //    CSV inside one is not recorded again as a single export.
  const stateEntries = Object.entries(stateFiles).filter(([name]) => name.endsWith('.state.json'))
  for (const pass of ['dataset', 'single']) {
    for (const [name, state] of stateEntries) {
      const isDataset = Array.isArray(state && state.csvs)
      if ((pass === 'dataset') !== isDataset) { continue }
      const main = isDataset
        ? (typeof state.outputPath === 'string' ? path.basename(state.outputPath) : name.replace(/\.state\.json$/, '.zip'))
        : (typeof (state && state.outputPath) === 'string' ? path.basename(state.outputPath) : null)
      if (!main || owned.has(main)) { continue }
      const groupId = groupOf(state)
      if (!groupId) { skipped.push(name); continue }
      const files = claim([main, name, ...(isDataset ? csvNamesOf(state) : [])])
      if (files.length) { creates.push({ type: 'csv', groupId, files, dateCreated: dateOf(state), backfilled: true }) }
    }
  }
  return { updates, creates, skipped }
}

async function run ({ write, dir = '/csv' }) {
  const fs = require('fs-extra')
  const { CSV_DATASETS } = require('../util/csv-files.js')
  const stateFiles = {}
  let failed = 0
  // A site that has never exported has no /csv yet: nothing to record, and not a failure (the
  // upgrade runner would otherwise retry this at every start).
  const names = await fs.pathExists(dir) ? await fs.readdir(dir) : []
  for (const name of names) {
    if (!name.endsWith('.json')) { continue }
    try { stateFiles[name] = await fs.readJson(path.join(dir, name)) } catch (e) { failed++; console.log(`unreadable: ${name}`) }
  }
  const docs = (await CSV_DATASETS.allDocs({ include_docs: true })).rows
    .map(row => row.doc).filter(doc => doc && !doc._id.startsWith('_design/'))
  const plan = planBackfill({ stateFiles, docs })
  console.log(`csv_datasets backfill: ${plan.updates.length} dataset docs to update, ${plan.creates.length} docs to create, ${plan.skipped.length} state files with no group`)
  plan.skipped.forEach(name => console.log(`  no group, stays 404: ${name}`))
  if (!write) { console.log('Dry run. Re-run with --write to save.'); return { ...plan, failed } }
  const writes = [...plan.updates, ...plan.creates]
  for (let i = 0; i < writes.length; i += 200) {
    const results = await CSV_DATASETS.bulkDocs(writes.slice(i, i + 200))
    const refused = results.filter(r => r.error)
    refused.forEach(r => console.log(`FAIL ${r.id}: ${r.error} ${r.reason || ''}`))
    failed += refused.length
  }
  console.log(failed ? `${failed} failed; safe to re-run.` : 'Saved.')
  return { ...plan, failed }
}

if (require.main === module) {
  run({ write: process.argv.includes('--write') }).then(plan => { if (plan.failed) { process.exitCode = 1 } }).catch(error => { console.error(error); process.exit(1) })
}

module.exports = { planBackfill, run }
