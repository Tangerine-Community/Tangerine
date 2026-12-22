/**
 * Gate for `/csv/`: the group is read from the `csv_datasets` doc listing the file (`byFile` view) and the
 * caller must hold `can_access_download_csv` there. Unlisted file = 404 for all; all-groups export = site admin only.
 */
const log = require('tangy-log').log
const { holdsGroupPermission } = require('./permitted.js')
const { definePolicy } = require('../security/policy.js')
const { ownersOfCsvFile } = require('../util/csv-files.js')

async function csvDownloadGate (req, res, next) {
  let name
  try { name = decodeURIComponent(req.path.replace(/^\//, '')) } catch (e) { return res.status(400).send('Bad file name') }
  if (!name) { return res.status(404).send('Not found') }
  if (/[/\\]/.test(name) || name.includes('..')) { return res.status(400).send('Bad file name') }
  let owners
  try {
    owners = await ownersOfCsvFile(name)
  } catch (error) {
    log.error(error)
    return res.status(503).send('CSV lookup unavailable')
  }
  if (owners.length === 0) { return res.status(404).send('Not found') }
  const admitted = owners.every(owner => owner.allGroups
    ? !!(req.user && req.user.isSuperAdmin)
    : !!owner.groupId && holdsGroupPermission(req.user, owner.groupId, 'can_access_download_csv'))
  if (!admitted) { return res.status(403).send(`Access Denied at ${req.originalUrl}`) }
  next()
}

module.exports = definePolicy({
  name: 'csv-download',
  scope: 'per-object',
  proof: 'routes/csv-download-gate.spec.js',
  describe: 'Admits a /csv file only to a holder of can_access_download_csv in the group whose csv_datasets doc lists it; all-groups exports to T_USER1 only.'
}, csvDownloadGate)
