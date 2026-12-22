/**
 * xlsform -- export a group's forms as XLSForm workbooks, import XLSForm workbooks as unlisted forms.
 * Routes at /api/v1/:groupId/xlsform (routes.js); conversion in lib/convert.js.
 */
const log = require('tangy-log').log
const routes = require('./routes')

module.exports = {
  name: 'xlsform',
  hooks: {
    declareAppRoutes: function (data) {
      return new Promise((resolve) => {
        try {
          routes.register(data.app, { instanceModules: (data.tangyModules && data.tangyModules.enabledModules) || [] })
          log.info('xlsform: routes declared at /api/v1/:groupId/xlsform')
        } catch (error) {
          // Loud, like form-sharing: a module that cannot mount its routes is otherwise silently absent.
          log.error(`xlsform: failed to declare routes: ${error.message}`)
        }
        resolve(data)
      })
    }
  }
}
