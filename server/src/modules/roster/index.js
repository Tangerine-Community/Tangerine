/**
 * roster -- bulk import and export of the Teach roster.
 *
 * Enabled with `T_MODULES`; owns its HTTP routes through the `declareAppRoutes` hook.
 * Design and contracts: docs/roster/README.md.
 */

const DB = require('../../db.js')
const log = require('tangy-log').log

const routes = require('./routes')
const { ensureServiceAccount } = require('./services/service-account')
const { registerReconciler } = require('../../reconcile-on-sync')
const { reconcileAll } = require('./services/reconcile-all')

// Inject the group reconcile orchestrator into the core sync trigger, at module load. Core knows nothing
// about roster; roster hands it the function to call when a device syncs a group. Enabled only when this
// module is — a deployment without roster leaves the trigger a no-op.
registerReconciler((groupId) => reconcileAll(groupId))

module.exports = {
  name: 'roster',
  hooks: {

    declareAppRoutes: function (data) {
      return new Promise(async (resolve, reject) => {
        try {
          // `tangyModules` comes from the hook payload, not from `this`: hooks are invoked as methods
          // of `module.hooks`, and re-requiring the factory would create a second instance whose cache
          // is not the one the server reads from.
          const { app, tangyModules } = data
          routes.register(app, { tangyModules })
          log.info('roster: routes declared at /api/v1/:group/roster')
        } catch (error) {
          // A module that cannot mount its routes must be loud. Swallowing this is how a feature ends
          // up silently absent in production.
          log.error(`roster: failed to declare routes: ${error.message}`)
        }
        resolve(data)
      })
    },

    groupNew: function (data) {
      return new Promise(async (resolve, reject) => {
        const { groupName } = data
        const db = new DB(groupName)
        try {
          const { outcome } = await ensureServiceAccount(db, groupName)
          log.info(`roster: import service account ${outcome} on ${groupName}`)
        } catch (error) {
          log.error(`roster: could not install the import service account on ${groupName}: ${error.message}`)
        }
        resolve(data)
      })
    }

  }
}
