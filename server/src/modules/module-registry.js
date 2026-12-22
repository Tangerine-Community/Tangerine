/**
 * Per-group module registry: one doc in the group's database records which modules are enabled for that group.
 * Pure over an injected db ({get, put}); a missing doc means nothing enabled yet, never an error.
 */

const { getOrNull } = require('../util/couch-docs.js')

const REGISTRY_DOC_ID = 'module-registry'

/** Read the registry, or an empty one if the doc does not exist. */
async function readRegistry (db) {
  const doc = await getOrNull(db, REGISTRY_DOC_ID)
  if (!doc) return { _id: REGISTRY_DOC_ID, modules: [], disabled: [] }
  return { ...doc, modules: doc.modules || [], disabled: doc.disabled || [] }
}

// Read-modify-write the registry doc, retrying on a CouchDB revision conflict (409) -- two near-
// simultaneous requests against the same group (double-click Enable, or enable racing disable) would
// otherwise 500 on the loser instead of applying idempotently. `mutate` returns false to skip the put.
async function updateRegistry (db, mutate, tries = 3) {
  for (let attempt = 0; ; attempt++) {
    const registry = await readRegistry(db)
    if (mutate(registry) === false) return registry
    try {
      await db.put({ ...registry, _id: REGISTRY_DOC_ID })
      return registry
    } catch (err) {
      if (err && err.status === 409 && attempt < tries - 1) continue
      throw err
    }
  }
}

/**
 * Enable a module for the group. Idempotent: a second call adds no duplicate row. Also clears any
 * per-group opt-out (a group can re-enable an instance-wide module it had turned off).
 */
async function enableInRegistry (db, manifest) {
  return updateRegistry(db, registry => {
    const alreadyOn = registry.modules.some(m => m.id === manifest.id)
    const wasOptedOut = registry.disabled.includes(manifest.id)
    if (alreadyOn && !wasOptedOut) return false
    if (!alreadyOn) {
      registry.modules.push({ id: manifest.id, version: manifest.version || null, enabledAt: Date.now() })
    }
    registry.disabled = registry.disabled.filter(id => id !== manifest.id)
  })
}

/**
 * Disable a module for the group. Records a per-group opt-out marker AND clears any enabled row, so it
 * turns off a module whether it was enabled just for this group OR is on instance-wide via T_MODULES
 * (the union the effective set is computed from must be able to subtract this). No-op if already off.
 */
async function disableInRegistry (db, moduleId) {
  return updateRegistry(db, registry => {
    const kept = registry.modules.filter(m => m.id !== moduleId)
    const alreadyOptedOut = registry.disabled.includes(moduleId)
    if (kept.length === registry.modules.length && alreadyOptedOut) return false
    registry.modules = kept
    if (!alreadyOptedOut) registry.disabled = [...registry.disabled, moduleId]
  })
}

/**
 * The modules a group runs: `(T_MODULES ∪ registry.modules) − registry.disabled`. The ONE copy of the
 * rule -- GET /api/:groupId/modules (the editor's menus) and a module's own gate must agree, or a menu
 * shows a screen whose API answers 404.
 */
function effectiveModuleIds (instanceModules, registry) {
  const optedOut = new Set(registry.disabled || [])
  return [...new Set([...(instanceModules || []), ...(registry.modules || []).map(m => m.id)])]
    .filter(id => !optedOut.has(id))
}

/** The site module list (T_MODULES), parsed as modules/index.js parses it: the rig sets it single-quoted. */
const siteModuleIds = () => process.env.T_MODULES ? JSON.parse(process.env.T_MODULES.replace(/'/g, '"')) : []

module.exports = { readRegistry, enableInRegistry, disableInRegistry, effectiveModuleIds, siteModuleIds, REGISTRY_DOC_ID }
