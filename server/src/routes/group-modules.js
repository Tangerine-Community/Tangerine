/**
 * Per-group module management: list what a group has enabled, and enable/migrate a module for this group.
 * Thin wrapper over `enableModuleForGroup` (the module's own idempotent `groupNew` hook via `hookOne`).
 * A legacy module with no manifest.json is refused, not silently "enabled".
 */

const express = require('express')
const { couchUrl } = require('../util/couch-url.js')
const PouchDB = require('pouchdb')
const { isSafeCallerDocId } = require('../util/safe-names.js')
const { readManifest } = require('../modules/manifest.js')
const { readRegistry, disableInRegistry, effectiveModuleIds } = require('../modules/module-registry.js')
const { enableModuleForGroup } = require('../modules/group-enable.js')
const { permitOnGroupIf } = require('../middleware/permitted.js')
const { groupPermissionsFor } = require('../permissions-list.js')
const tangyModules = require('../modules/index.js')()
const DB = require('../db.js')
const { grantAdminModulePermissions, revokeModulePermissions } = require('../modules/module-permissions.js')
const { enableRefusal } = require('../modules/module-status.js')

const refusalFor = (manifest) => enableRefusal(manifest, { enabledModules: tangyModules.enabledModules, env: process.env })

// The management verbs (enable/disable) need can_administer_modules; the GET below is the menu-building
// read every group member does, gated by membership only (belongsToGroup at the mount).
const requireModuleAdmin = permitOnGroupIf('can_administer_modules')

function groupDb (groupId) {
  return new PouchDB(couchUrl(`${groupId}`))
}

// The manifests the group currently has enabled, so planEnable can check prereqs (uses/provides).
async function enabledManifestsFor (db) {
  const registry = await readRegistry(db)
  return registry.modules.map(m => readManifest(m.id))
}

const router = express.Router({ mergeParams: true })

// GET /api/:groupId/modules -- the group's EFFECTIVE enabled set, as full manifests.
//
// The union of instance-wide (T_MODULES) and per-group (registry doc) modules, as full manifests,
// so the editor sees the same truth the server runs on.
router.get('/', async (req, res) => {
  const registry = await readRegistry(groupDb(req.params.groupId))
  const ids = effectiveModuleIds(tangyModules.enabledModules, registry)
  res.send(ids.map(id => readManifest(id)).filter(m => !m.legacy))
})

// GET /api/:groupId/modules/permissions -- platform permissions plus those of the modules the group runs.
router.get('/permissions', async (req, res) => {
  const registry = await readRegistry(groupDb(req.params.groupId))
  res.send({ groupPermissions: groupPermissionsFor(effectiveModuleIds(tangyModules.enabledModules, registry)) })
})

// POST /api/:groupId/modules/:moduleId/enable  (?force=true migrates: re-runs the install)
router.post('/:moduleId/enable', requireModuleAdmin, async (req, res) => {
  const { groupId, moduleId } = req.params
  if (!isSafeCallerDocId(moduleId)) {
    return res.status(400).send({ code: 'UNSAFE_NAME' })
  }
  const manifest = readManifest(moduleId)
  if (manifest.legacy) {
    return res.status(400).send({ code: 'UNKNOWN_MODULE', message: `${moduleId} has no manifest; not enable-able per group.` })
  }
  const refusal = refusalFor(manifest)
  if (refusal) return res.status(refusal.status).send({ code: refusal.code })
  const db = groupDb(groupId)
  const result = await enableModuleForGroup({
    db,
    manifest,
    enabledManifests: await enabledManifestsFor(db),
    force: req.query.force === 'true',
    install: () => tangyModules.hookOne(moduleId, 'groupNew', { groupName: groupId, groupId, appConfig: {} }),
    grant: () => grantAdminModulePermissions(new DB('groups'), groupId, [moduleId])
  })
  if (result.status === 'blocked') {
    return res.status(409).send({ code: 'PREREQ_MISSING', missingProvides: result.missingProvides })
  }
  res.send(result)
})

// DELETE /api/:groupId/modules/:moduleId -- disable for this group. Clears the registry marker and runs
// the module's `disable` hook if it has one. Idempotent: disabling what was never enabled is a no-op.
router.delete('/:moduleId', requireModuleAdmin, async (req, res) => {
  const { groupId, moduleId } = req.params
  if (!isSafeCallerDocId(moduleId)) {
    return res.status(400).send({ code: 'UNSAFE_NAME' })
  }
  const refusal = refusalFor(readManifest(moduleId))
  if (refusal && refusal.code === 'SYSTEM_MODULE') return res.status(refusal.status).send({ code: refusal.code })
  await tangyModules.hookOne(moduleId, 'disable', { groupName: groupId, groupId })
  await disableInRegistry(groupDb(groupId), moduleId)
  await revokeModulePermissions(new DB('groups'), groupId, [moduleId])
  res.send({ status: 'disabled' })
})

module.exports = router
