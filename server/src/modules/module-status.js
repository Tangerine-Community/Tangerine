/**
 * The kind and on/off status of a module, from its manifest and the server configuration.
 * A system module is on when its `switch` env var is 'true', or else when it is in T_MODULES.
 *
 * @param {object} manifest a module manifest (`kind`, `switch`, `perGroup` are optional).
 * @param {{enabledModules: string[], env: object}} ctx T_MODULES ids and the process env.
 * @returns {{kind: 'system'|'group', on: boolean, perGroup: boolean}}
 */
function moduleStatus (manifest, { enabledModules = [], env = {} } = {}) {
  if (manifest.kind !== 'system') return { kind: 'group', on: false, perGroup: true }
  const on = manifest.switch ? env[manifest.switch] === 'true' : enabledModules.includes(manifest.id)
  return { kind: 'system', on, perGroup: manifest.perGroup === true }
}

/**
 * Why a per-group enable or disable of this module is refused, or null when it is allowed.
 *
 * @param {object} manifest
 * @param {{enabledModules: string[], env: object}} ctx
 * @returns {null|{status: 409, code: 'SYSTEM_MODULE'|'NEEDS_SERVER_SETUP'}}
 */
function enableRefusal (manifest, ctx) {
  const status = moduleStatus(manifest, ctx)
  if (status.kind === 'group') return null
  if (!status.perGroup) return { status: 409, code: 'SYSTEM_MODULE' }
  if (!status.on) return { status: 409, code: 'NEEDS_SERVER_SETUP' }
  return null
}

/**
 * Why an enable-all or disable-all of this module is refused, or null when it is allowed.
 *
 * @param {object} manifest
 * @returns {null|{status: 409, code: 'SYSTEM_MODULE'}}
 */
function siteWideRefusal (manifest) {
  return manifest.kind === 'system' ? { status: 409, code: 'SYSTEM_MODULE' } : null
}

module.exports = { moduleStatus, enableRefusal, siteWideRefusal }
