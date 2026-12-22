/**
 * GET /api/:groupId/sync/readiness
 *
 * The evidence needed before closing `/db` for a group: which devices replicated through the proxy, which are still on the old path,
 * which have gone quiet. Reports only; see `security/sync-transport-readiness.js`.
 */
const DB = require('../db.js')
const log = require('tangy-log').log
const { summarizeTransportReadiness } = require('../security/sync-transport-readiness.js')

module.exports = async (req, res) => {
  const groupId = req.params.groupId
  try {
    const rows = await new DB(`${groupId}-devices`).allDocs({ include_docs: true })
    const devices = rows.rows.map(row => row.doc)
    res.send(summarizeTransportReadiness(devices))
  } catch (e) {
    log.error(`sync readiness failed for ${groupId}: ${e.message || e}`)
    res.status(500).send({ error: 'readiness_failed' })
  }
}
