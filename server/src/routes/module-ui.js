/**
 * Serves a module's own editor UI: GET /editor-modules/:groupId/:moduleId/*path. Checks the module's
 * manifest.permission on this group (after isAuthenticated + belongsToGroup). Files come only
 * from modules/<id>/ui; the resolved path must stay inside it so server code is unreachable.
 */

const path = require('path')
const { isSafeCallerDocId } = require('../util/safe-names.js')
const { readManifest } = require('../modules/manifest.js')
const { holdsGroupPermission } = require('../middleware/permitted.js')

const MODULES_DIR = path.join(__dirname, '..', 'modules')
const SHARED_HELPERS = path.join(__dirname, '..', 'util', 'module-ui-helpers.js')

module.exports = (req, res) => {
  const { groupId, moduleId } = req.params
  if (!isSafeCallerDocId(moduleId)) {
    return res.status(400).send('Bad module id')
  }
  const manifest = readManifest(moduleId, MODULES_DIR)
  if (manifest.legacy || !manifest.ui) {
    return res.status(404).send('No such module UI')
  }
  // The module's own permission, on THIS group. Super-admin bypasses (same rule as every group gate).
  const isSuperAdmin = !!(req.user && req.user.isSuperAdmin)
  if (!isSuperAdmin && manifest.permission && !holdsGroupPermission(req.user, groupId, manifest.permission)) {
    return res.status(403).send(`Access Denied at ${req.url}`)
  }
  // Resolve the requested asset within modules/<id>/ui only. Express 5 gives the wildcard as an array
  // of already-decoded segments; join them and confirm the result cannot escape the ui dir.
  const uiRoot = path.join(MODULES_DIR, moduleId, 'ui')
  const wildcard = req.params.path
  const rel = Array.isArray(wildcard) ? wildcard.join('/') : (wildcard || '')
  const filePath = path.resolve(uiRoot, rel || 'index.html')
  if (filePath !== uiRoot && !filePath.startsWith(uiRoot + path.sep)) {
    return res.status(400).send('Bad path')
  }
  return res.sendFile(filePath, (err) => {
    if (err && !res.headersSent) res.status(404).send('Not found')
  })
}

// GET /editor-modules/shared/ui-helpers.js -- the helpers every module screen shares (owner,
// 2026-11-13). One fixed file, never a path from the caller, so nothing else under util/ is reachable.
module.exports.sharedHelpers = (req, res) => res.type('application/javascript').sendFile(SHARED_HELPERS)
