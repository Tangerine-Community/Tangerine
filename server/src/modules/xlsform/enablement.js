/** Is xlsform on for a group? One copy for the routes gate and the upgrade step: (site T_MODULES + group registry) - disabled. */
const { moduleEnabledFor } = require('../module-enabled.js')

const MODULE = 'xlsform'

/** The same rule as GET /api/:groupId/modules, from the one copy in module-registry.js. */
function enabledFor (instanceModules) {
  return moduleEnabledFor(MODULE, instanceModules)
}

module.exports = { MODULE, enabledFor }
