const clog = require('tangy-log').clog
const log = require('tangy-log').log
const tangyModules = require('../modules/index.js')()

module.exports = async (req, res) => {
  // Manifests, not bare names: a caller that only wants names reads `.id` off each.
  res.send(tangyModules.manifests);
}