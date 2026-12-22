/**
 * The module manifest loader: reads `<module>/manifest.json` with plain fs, never by requiring the
 * module (modules use container-absolute paths and cannot load on the host).
 * A module with no manifest.json loads as `{ id, legacy: true }`, not an error.
 */

const fs = require('fs')
const path = require('path')

const DEFAULT_MODULES_DIR = __dirname

/**
 * One module's manifest.
 *
 * @param {string} moduleName  the module folder name -- this is the identity, always.
 * @param {string} [modulesDir]  dir holding the module folders (defaults to this dir).
 * @returns {object} the parsed manifest with `id` forced to `moduleName`, or a legacy fallback.
 */
function readManifest (moduleName, modulesDir = DEFAULT_MODULES_DIR) {
  const manifestPath = path.join(modulesDir, moduleName, 'manifest.json')
  if (!fs.existsSync(manifestPath)) {
    return { id: moduleName, legacy: true }
  }
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  // The folder is the identity; a manifest cannot rename itself onto another module.
  manifest.id = moduleName
  return manifest
}

/**
 * A name list rendered as manifests, in order.
 *
 * @param {string[]} moduleNames
 * @param {string} [modulesDir]
 * @returns {object[]}
 */
function manifestsFor (moduleNames, modulesDir = DEFAULT_MODULES_DIR) {
  return (moduleNames || []).map(name => readManifest(name, modulesDir))
}

/**
 * The app landing URL for a group, declared by one of its enabled modules.
 * Highest `homeUrl` priority wins (default 0), ties keep enable order; none declared -> platform default.
 *
 * @param {object[]} manifests  THIS group's manifests, in enable order.
 * @param {string} [defaultUrl] platform fallback when nothing is declared.
 * @returns {string}
 */
function resolveHomeUrl (manifests, defaultUrl = 'case-management') {
  const declarers = (manifests || []).filter(m => m && m.homeUrl)
  if (declarers.length === 0) return defaultUrl
  // Stable: a plain reduce keeps the first on a priority tie (enable order).
  const winner = declarers.reduce((best, m) =>
    (m.priority || 0) > (best.priority || 0) ? m : best)
  return winner.homeUrl
}

/**
 * Folds each module's `sections` into `{ slot: [entry, ...] }`, each entry stamped with `moduleId`.
 * Within a slot: priority desc, then enable order.
 *
 * @param {object[]} manifests  THIS group's manifests, in enable order.
 * @returns {object} slot -> ordered array of section entries
 */
function collectSections (manifests) {
  const bySlot = {}
  for (const m of manifests || []) {
    for (const section of (m && m.sections) || []) {
      const { slot, priority, ...rest } = section
      if (!slot) continue
      ;(bySlot[slot] = bySlot[slot] || []).push({ moduleId: m.id, _priority: priority || 0, ...rest })
    }
  }
  for (const slot of Object.keys(bySlot)) {
    // Stable sort: Array.prototype.sort is stable, so equal priority keeps enable order.
    bySlot[slot].sort((a, b) => b._priority - a._priority)
    bySlot[slot] = bySlot[slot].map(({ _priority, ...entry }) => entry)
  }
  return bySlot
}

/**
 * Every installable module: a folder under the modules dir with a manifest.json.
 * Legacy folders and manifests with `"listable": false` are omitted from the admin catalogue.
 *
 * @param {string} modulesDir
 * @returns {object[]} non-legacy, listable manifests, one per installable module.
 */
function listAvailableManifests (modulesDir = DEFAULT_MODULES_DIR) {
  return fs.readdirSync(modulesDir, { withFileTypes: true })
    .filter(dirent => dirent.isDirectory())
    .map(dirent => readManifest(dirent.name, modulesDir))
    .filter(manifest => !manifest.legacy && manifest.listable !== false)
}

/**
 * Every permission the installed modules introduce, unioned across all non-legacy manifests
 * (including listable:false ones).
 *
 * @param {string} modulesDir
 * @param {string[]} [onlyIds] when given, only these modules (a group's effective set) are read.
 * @returns {{group: string[], sitewide: string[]}} deduped, in module-scan then declaration order.
 */
function collectPermissions (modulesDir = DEFAULT_MODULES_DIR, onlyIds) {
  const out = { group: [], sitewide: [] }
  const add = (bucket, perm) => { if (perm && !out[bucket].includes(perm)) out[bucket].push(perm) }
  for (const dirent of fs.readdirSync(modulesDir, { withFileTypes: true })) {
    if (!dirent.isDirectory()) continue
    if (onlyIds && !onlyIds.includes(dirent.name)) continue
    const manifest = readManifest(dirent.name, modulesDir)
    if (manifest.legacy) continue
    const p = manifest.permissions || {}
    for (const perm of p.group || []) add('group', perm)
    for (const perm of p.sitewide || []) add('sitewide', perm)
  }
  return out
}

module.exports = { readManifest, manifestsFor, resolveHomeUrl, collectSections, listAvailableManifests, collectPermissions }
