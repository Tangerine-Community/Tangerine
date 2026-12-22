const fs = require('fs')
const util = require('util')
const writeFile = util.promisify(fs.writeFile)
const removeFile = util.promisify(fs.unlink)
const log = require('tangy-log').log
const { assertSafeGroupId, containedPath } = require('../util/safe-names.js')

/*
 * Delete a group's location list. `locationInfo.id` comes from the request body (not covered by `app.param`),
 * so the unlink path must be contained with `containedPath`. Deleting something already gone is ok.
 */
const DEFAULT_LIST = {
  id: 'location-list',
  name: 'Default Location List',
  locationsLevels: [],
  locations: {},
  metadata: {}
}

module.exports = async (req, res) => {
  const groupId = req.params.groupId
  const locationInfo = req.body || {}

  try {
    assertSafeGroupId(groupId)
  } catch (err) {
    return res.status(400).send('Invalid group')
  }

  const groupDir = `/tangerine/client/content/groups/${groupId}`

  if (locationInfo.id === 'location-list') {
    // The default list is cleared rather than removed: the client expects the file to exist.
    try {
      await writeFile(`${groupDir}/location-list.json`, JSON.stringify(DEFAULT_LIST))
    } catch (err) {
      log.error(err)
      return res.status(500).send('Could not clear the default location list')
    }
    return res.send({ status: 'ok' })
  }

  // Coercing a non-string id would hand `containedPath` something like "[object Object].json",
  // which is a perfectly contained path and a nonsense filename.
  if (typeof locationInfo.id !== 'string' || locationInfo.id.length === 0) {
    return res.status(400).send('Invalid location id')
  }

  let locationsPath
  try {
    locationsPath = containedPath(`${groupDir}/locations`, `${locationInfo.id}.json`)
  } catch (err) {
    return res.status(400).send('Invalid location id')
  }

  try {
    if (fs.existsSync(locationsPath)) {
      await removeFile(locationsPath)
    }
  } catch (err) {
    log.error(err)
    return res.status(500).send('Could not delete the location list')
  }
  return res.send({ status: 'ok' })
}
