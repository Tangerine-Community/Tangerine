/**
 * Which group owns a file in /csv. Every export records the names of the files it writes in its
 * `csv_datasets` doc (`files`), and the `byFile` view maps each name to that doc's group. The /csv
 * download gate asks this view instead of the file system (audit run-1 #18).
 *
 * Doc shapes:
 *   dataset        { groupId, fileName, files, ... }               (no `type`, as before)
 *   single-form    { type: 'csv', groupId, files, dateCreated }
 *   all groups     { type: 'csv-all-groups', allGroups: true, files, dateCreated }
 */
const DB = require('../db.js')
const { getOrNull, mutateDoc } = require('./couch-docs.js')
const CSV_DATASETS = new DB('csv_datasets')

const BY_FILE_VIEW = {
  _id: '_design/byFile',
  views: {
    byFile: {
      map: function (doc) {
        if (doc.files && doc.files.forEach) {
          doc.files.forEach(function (name) {
            emit(name, { groupId: doc.groupId || null, allGroups: doc.allGroups === true })
          })
        }
      }.toString()
    }
  }
}

let viewReady
function ensureByFileView () {
  if (!viewReady) {
    viewReady = (async () => {
      const existing = await getOrNull(CSV_DATASETS, BY_FILE_VIEW._id)
      if (existing && existing.views && existing.views.byFile && existing.views.byFile.map === BY_FILE_VIEW.views.byFile.map) { return }
      try {
        await CSV_DATASETS.put({ ...BY_FILE_VIEW, ...(existing ? { _rev: existing._rev } : {}) })
      } catch (e) { if (e.status !== 409) { throw e } }
    })().catch(e => { viewReady = undefined; throw e })
  }
  return viewReady
}

/** Every owner recorded for this file name: [{ id, groupId, allGroups }]. Empty when none. */
async function ownersOfCsvFile (name) {
  await ensureByFileView()
  let result
  try {
    result = await CSV_DATASETS.query('byFile/byFile', { key: name })
  } catch (e) {
    // The design doc went away after this process installed it (database recreated): reinstall once.
    if (e.status !== 404) { throw e }
    viewReady = undefined
    await ensureByFileView()
    result = await CSV_DATASETS.query('byFile/byFile', { key: name })
  }
  return result.rows.map(row => ({ id: row.id, ...row.value }))
}

/**
 * Add `names` to the `files` of the doc that already lists `ownerName`. The generators call this
 * as they create each per-form CSV, so those files are downloadable too. Returns false when no doc
 * lists `ownerName` (a generator run by hand, outside any route).
 */
async function addCsvFiles (ownerName, names) {
  const owners = await ownersOfCsvFile(ownerName)
  if (owners.length === 0) { return false }
  // ponytail: saves even when every name is already listed (one extra revision); skip the put in mutateDoc if that matters.
  await mutateDoc(CSV_DATASETS, owners[0].id, doc => {
    const files = doc.files || []
    doc.files = [...files, ...names.filter(name => !files.includes(name))]
  })
  return true
}

module.exports = { CSV_DATASETS, BY_FILE_VIEW, ensureByFileView, ownersOfCsvFile, addCsvFiles }
