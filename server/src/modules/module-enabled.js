/**
 * Whether a group runs a module: `(site modules ∪ registry.modules) − registry.disabled`, read from the
 * group's module-registry doc. Opens the database with skip_setup; a name that is not a group reads as off.
 */
const DB = require('../db.js')
const log = require('tangy-log').log
const { readRegistry, effectiveModuleIds } = require('./module-registry.js')

/**
 * @param {string} moduleId module to look for
 * @param {string[]} instanceModules the site's enabled modules (T_MODULES)
 * @returns {(groupId: string) => Promise<boolean>}
 */
function moduleEnabledFor (moduleId, instanceModules) {
  return async (groupId) => effectiveModuleIds(instanceModules, await readRegistry(new DB(groupId, { skip_setup: true }))).includes(moduleId)
}

/**
 * Express middleware that refuses every request to a module the group has not enabled: 404, or 500 if the check fails.
 * The group comes from the `groupId` or `group` route parameter; mount it on a router with mergeParams.
 * @param {string} moduleId module the router belongs to
 * @param {(groupId: string) => Promise<boolean>} isEnabled usually moduleEnabledFor(moduleId, T_MODULES)
 * @param {{except?: string[]}} [options] router-relative paths that skip the check
 * @returns {import('express').RequestHandler}
 */
function requireModule (moduleId, isEnabled, { except = [] } = {}) {
  return async (req, res, next) => {
    if (except.includes(req.path)) return next()
    let on
    try {
      on = await isEnabled(req.params.groupId || req.params.group)
    } catch (error) {
      log.error(`${moduleId}: module check failed: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'SERVER_ERROR', message: 'internal error' })
    }
    if (!on) return res.status(404).send({ ok: false, code: 'NOT_FOUND', message: `${moduleId} is not enabled for this group` })
    next()
  }
}

module.exports = { moduleEnabledFor, requireModule }
