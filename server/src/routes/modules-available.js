/**
 * GET /api/modules/available -- every installable module (has a manifest), enabled or not, each with
 * its `status` ({kind, on, perGroup}, from the server configuration) and whether it is a site default.
 */

const path = require('path')
const { listAvailableManifests } = require('../modules/manifest.js')
const { moduleStatus } = require('../modules/module-status.js')
const { readSiteDefaults } = require('../modules/site-module-defaults.js')
const DB = require('../db.js')
const tangyModules = require('../modules/index.js')()

module.exports = async (req, res) => {
  const ctx = { enabledModules: tangyModules.enabledModules, env: process.env }
  const siteDefaults = await readSiteDefaults(new DB('groups'))
  res.send(listAvailableManifests(path.join(__dirname, '..', 'modules'))
    .map(manifest => ({ ...manifest, status: moduleStatus(manifest, ctx), siteDefault: siteDefaults.includes(manifest.id) })))
}
