/**
 * Enable one module for one group (planEnable + registry + per-group install, deps injected).
 * Order is fail-closed: unmet prereq writes nothing; enabled is a no-op unless `force`;
 * install and the Admin permission grant both run before the registry marker.
 */

const { planEnable } = require('./enable.js')
const { enableInRegistry } = require('./module-registry.js')

/**
 * @param {object} deps
 * @param {object}   deps.db               the group's database ({get, put}).
 * @param {object}   deps.manifest         the module being enabled.
 * @param {object[]} deps.enabledManifests manifests already enabled for the group.
 * @param {function} deps.install          async () => run the module's per-group install (groupNew).
 * @param {function} [deps.grant]          async () => give the group's Admin the module's permissions.
 * @param {boolean}  [deps.force]          re-run install even if already enabled (migrate button).
 * @returns {Promise<{status:string, restartRequired?:boolean, missingProvides?:string[]}>}
 */
async function enableModuleForGroup ({ db, manifest, enabledManifests = [], install, grant = async () => {}, force = false }) {
  const plan = planEnable(manifest, { enabledManifests })

  if (!plan.canEnable) {
    return { status: 'blocked', missingProvides: plan.missingProvides }
  }
  if (plan.alreadyEnabled && !force) {
    return { status: 'already-enabled', restartRequired: false }
  }

  await install()
  await grant()
  await enableInRegistry(db, manifest)
  return {
    status: plan.alreadyEnabled ? 'migrated' : 'enabled',
    restartRequired: plan.restartRequired
  }
}

/**
 * Enable one module across many groups, collecting a per-group result instead of throwing on
 * the first blocked group. restartRequired is aggregated (one true means one restart).
 *
 * @param {object} deps
 * @param {string[]} deps.groups     group ids to enable across.
 * @param {function} deps.enableOne  async (groupId) => the enableModuleForGroup result for that group.
 * @returns {Promise<{results:Array, restartRequired:boolean}>}
 */
async function enableModuleForAllGroups ({ groups = [], enableOne }) {
  const results = []
  for (const groupId of groups) {
    const result = await enableOne(groupId)
    results.push({ groupId, ...result })
  }
  return { results, restartRequired: results.some(r => r.restartRequired) }
}

module.exports = { enableModuleForGroup, enableModuleForAllGroups }
