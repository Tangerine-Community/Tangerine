/**
 * Enable one module for every existing group by running the per-group `enableModuleForGroup`
 * (blocked or already-enabled groups are reported, not fatal), and save it as a site default that new
 * groups get. disable-all turns it off in every group and removes the site default. System modules are refused.
 */

const PouchDB = require('pouchdb')
const { couchUrl } = require('../util/couch-url.js')
const groupsList = require('../groups-list.js')
const { isSafeCallerDocId } = require('../util/safe-names.js')
const { readManifest } = require('../modules/manifest.js')
const { readRegistry, disableInRegistry } = require('../modules/module-registry.js')
const { enableModuleForGroup, enableModuleForAllGroups } = require('../modules/group-enable.js')
const tangyModules = require('../modules/index.js')()
const DB = require('../db.js')
const { grantAdminModulePermissions, revokeModulePermissions } = require('../modules/module-permissions.js')
const { siteWideRefusal } = require('../modules/module-status.js')
const { addSiteDefault, removeSiteDefault } = require('../modules/site-module-defaults.js')

function groupDb (groupId) {
  return new PouchDB(couchUrl(`${groupId}`))
}

/**
 * The manifest of a module that may be toggled site-wide, or null after sending the refusal.
 *
 * @param {object} req
 * @param {object} res
 * @returns {object|null}
 */
function siteWideManifest (req, res) {
  const { moduleId } = req.params
  if (!isSafeCallerDocId(moduleId)) {
    res.status(400).send({ code: 'UNSAFE_NAME' })
    return null
  }
  const manifest = readManifest(moduleId)
  if (manifest.legacy) {
    res.status(400).send({ code: 'UNKNOWN_MODULE', message: `${moduleId} has no manifest; not enable-able.` })
    return null
  }
  const refusal = siteWideRefusal(manifest)
  if (refusal) {
    res.status(refusal.status).send({ code: refusal.code })
    return null
  }
  return manifest
}

async function enableAll (req, res) {
  const manifest = siteWideManifest(req, res)
  if (!manifest) return
  const { moduleId } = req.params

  const groups = await groupsList()
  const out = await enableModuleForAllGroups({
    groups,
    enableOne: async (groupId) => {
      const db = groupDb(groupId)
      const registry = await readRegistry(db)
      return enableModuleForGroup({
        db,
        manifest,
        enabledManifests: registry.modules.map(m => readManifest(m.id)),
        force: req.query.force === 'true',
        install: () => tangyModules.hookOne(moduleId, 'groupNew', { groupName: groupId, groupId, appConfig: {} }),
        grant: () => grantAdminModulePermissions(new DB('groups'), groupId, [moduleId])
      })
    }
  })
  await addSiteDefault(new DB('groups'), moduleId)
  res.send(out)
}

async function disableAll (req, res) {
  const manifest = siteWideManifest(req, res)
  if (!manifest) return
  const results = []
  for (const groupId of await groupsList()) {
    await tangyModules.hookOne(manifest.id, 'disable', { groupName: groupId, groupId })
    await disableInRegistry(groupDb(groupId), manifest.id)
    await revokeModulePermissions(new DB('groups'), groupId, [manifest.id])
    results.push({ groupId, status: 'disabled' })
  }
  await removeSiteDefault(new DB('groups'), manifest.id)
  res.send({ results })
}

module.exports = { enableAll, disableAll }
