/**
 * Pure per-group enable decision, made before any database write: alreadyEnabled (idempotent),
 * restartRequired (`nest` modules cannot be hot-added) and missingProvides. Fails closed: unmet prereq means canEnable=false.
 */

/**
 * @param {object} manifest  the module being enabled.
 * @param {object} ctx
 * @param {object[]} ctx.enabledManifests  manifests already enabled FOR THIS GROUP.
 * @returns {{alreadyEnabled:boolean, restartRequired:boolean, missingProvides:string[], canEnable:boolean}}
 */
function planEnable (manifest, { enabledManifests = [] } = {}) {
  const alreadyEnabled = enabledManifests.some(m => m && m.id === manifest.id)

  // Every API provided by an already-enabled module (the module itself counts when re-enabling).
  const provided = new Set()
  for (const m of enabledManifests) {
    for (const api of (m && m.provides) || []) provided.add(api)
  }

  const missingProvides = ((manifest.uses) || []).filter(api => !provided.has(api))
  const restartRequired = manifest.runtime === 'nest'

  return {
    alreadyEnabled,
    restartRequired,
    missingProvides,
    canEnable: missingProvides.length === 0
  }
}

module.exports = { planEnable }
