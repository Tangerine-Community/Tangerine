const fs = require('fs')
const util = require('util')
const writeFile = util.promisify(fs.writeFile)
const mkDir = util.promisify(fs.mkdir)
const log = require('tangy-log').log
const { isSafeCallerDocId, containedPath } = require('../util/safe-names.js')

module.exports = async (req, res) => {
  const locationInfo = req.body
  const groupDir = `/tangerine/client/content/groups/${req.params.groupId}`

  // The group dir also holds forms.json, app-config.json and every form.html, so staying inside it is
  // not enough (audit run-1 #17). A whole list goes to location-list.json or locations/<id>.json; a
  // node id is a plain document id. containedPath then refuses anything that still leaves the group.
  let relativePath
  if (locationInfo && locationInfo.id === 'location-list.json') {
    const locationId = locationInfo.locationId
    const listFile = typeof locationId === 'string' && locationId.startsWith('locations/') && locationId.endsWith('.json')
      ? locationId.slice('locations/'.length, -'.json'.length)
      : null
    if (locationId !== 'location-list.json' && !isSafeCallerDocId(listFile)) {
      return res.status(400).send('Invalid location path')
    }
    relativePath = locationId
  } else {
    if (!locationInfo || !isSafeCallerDocId(locationInfo.id)) {
      return res.status(400).send('Invalid location path')
    }
    relativePath = `locations/${locationInfo.id}.json`
  }

  let locationsPath
  try {
    locationsPath = containedPath(groupDir, relativePath)
  } catch (err) {
    return res.status(400).send('Invalid location path')
  }

  try {
    const locationsDir = `${groupDir}/locations`
    if (relativePath.startsWith('locations/') && !fs.existsSync(locationsDir)) {
      await mkDir(locationsDir)
    }
    await writeFile(locationsPath, JSON.stringify(locationInfo))
    res.sendStatus(200);
  } catch (err) {
    log.error(err);
    res.status(500).send(err);
  }
}
