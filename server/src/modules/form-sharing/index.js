/**
 * form-sharing -- copy forms from the central library into a group (consumer half only).
 * Provider keys are rows in the core api-keys registry, never stored by this module.
 */
const log = require('tangy-log').log
const routes = require('./routes')

module.exports = {
  name: 'form-sharing',
  hooks: {
    declareAppRoutes: function (data) {
      return new Promise((resolve) => {
        try {
          routes.register(data.app, { instanceModules: (data.tangyModules && data.tangyModules.enabledModules) || [] })
          log.info('form-sharing: routes declared at /api/v1/:groupId/form-sharing')
        } catch (error) {
          // Loud, like roster: a module that cannot mount its routes is otherwise silently absent.
          log.error(`form-sharing: failed to declare routes: ${error.message}`)
        }
        resolve(data)
      })
    }
  }
}
