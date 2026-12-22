const { isSafeCallerDocId } = require('../util/safe-names.js')

const DOC_ID = '_local/site-module-defaults'

/**
 * The module ids every new group gets, stored in one `_local` doc of the groups database.
 *
 * @param {object} groupsDb PouchDB handle on the `groups` database.
 * @returns {Promise<string[]>} [] when the doc does not exist yet.
 */
async function readSiteDefaults (groupsDb) {
  try {
    return (await groupsDb.get(DOC_ID)).modules || []
  } catch (e) {
    if (e.status === 404) return []
    throw e
  }
}

/**
 * Read the doc, change its module list, write it back; on a 409 conflict, re-read and retry once.
 *
 * @param {object} groupsDb
 * @param {(modules: string[]) => string[]} change
 * @returns {Promise<string[]>} the stored list.
 */
async function updateSiteDefaults (groupsDb, change) {
  for (let attempt = 0; ; attempt++) {
    let doc
    try {
      doc = await groupsDb.get(DOC_ID)
    } catch (e) {
      if (e.status !== 404) throw e
      doc = { _id: DOC_ID, modules: [] }
    }
    const modules = change(doc.modules || [])
    try {
      await groupsDb.put({ ...doc, modules })
      return modules
    } catch (e) {
      if (e.status !== 409 || attempt > 0) throw e
    }
  }
}

/**
 * @param {object} groupsDb
 * @param {string} id module id to add (no-op when present).
 * @returns {Promise<string[]>}
 */
const addSiteDefault = (groupsDb, id) =>
  updateSiteDefaults(groupsDb, modules => modules.includes(id) ? modules : [...modules, id])

/**
 * @param {object} groupsDb
 * @param {string} id module id to remove (no-op when absent).
 * @returns {Promise<string[]>}
 */
const removeSiteDefault = (groupsDb, id) =>
  updateSiteDefaults(groupsDb, modules => modules.filter(m => m !== id))

/**
 * Enable each site-default module for a just-created group. A system, legacy or unsafe id is
 * skipped; a module whose enable throws is reported as failed and the next one still runs.
 *
 * @param {object} deps
 * @param {object} deps.groupsDb PouchDB handle on the `groups` database.
 * @param {function} deps.readManifest (id) => manifest.
 * @param {function} deps.enableOne async (manifest) => the enableModuleForGroup result.
 * @returns {Promise<Array<{id: string, status: string}>>}
 */
async function applySiteDefaultsToNewGroup ({ groupsDb, readManifest, enableOne }) {
  const results = []
  for (const id of await readSiteDefaults(groupsDb)) {
    const manifest = isSafeCallerDocId(id) ? readManifest(id) : { legacy: true }
    if (manifest.legacy || manifest.kind === 'system') {
      results.push({ id, status: 'skipped' })
      continue
    }
    try {
      results.push({ id, status: (await enableOne(manifest)).status })
    } catch (e) {
      results.push({ id, status: 'failed', error: e && e.message })
    }
  }
  return results
}

module.exports = { DOC_ID, readSiteDefaults, addSiteDefault, removeSiteDefault, applySiteDefaultsToNewGroup }
