const fs = require('fs')
const util = require('util')
const writeFile = util.promisify(fs.writeFile)
const mkDir = util.promisify(fs.mkdir)
const log = require('tangy-log').log
const { containedPath } = require('../util/safe-names.js')

module.exports = async (req, res) => {
  const locationInfo = req.body
  const locationsDir = `/tangerine/client/content/groups/${req.params.groupId}/locations`

  // locationInfo.id comes from the request body. A non-string would become "[object Object].json";
  // anything that leaves the group's locations dir, or holds a NUL, is refused by containedPath.
  let locationsPath
  try {
    if (!locationInfo || typeof locationInfo.id !== 'string' || !locationInfo.id) throw new Error('no id')
    locationsPath = containedPath(locationsDir, `${locationInfo.id}.json`)
  } catch (err) {
    return res.status(400).send('Invalid location id')
  }

  try {
    if (!fs.existsSync(locationsDir)) {
      await mkDir(locationsDir)
    }
    await writeFile(locationsPath, JSON.stringify(locationInfo))
    res.sendStatus(200);
  } catch (err) {
    log.error(err);
    res.status(500).send(err);
  }
}
