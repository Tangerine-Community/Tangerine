const util = require('util')
const fs = require('fs')
const removeFile = util.promisify(fs.unlink)
const log = require('tangy-log').log
const { assertSafeGroupId, containedPath } = require('../util/safe-names.js')

/*
 * Delete files from a group's media directory.
 *
 * Each path comes from the request body and goes through `containedPath`, not `sanitize-filename` (`sanitize('..')` is empty, so it
 * would collapse onto the media directory). Removal is `fs.unlink`, never a spawned `rm`.
 */
module.exports = async (req, res) => {
  const group = req.params.group
  try {
    assertSafeGroupId(group)
  } catch (err) {
    return res.status(400).send('Invalid group')
  }

  // Express 5 leaves req.body undefined on a bodyless request, where Express 4 left `{}`.
  const paths = req.body && req.body.paths
  if (!Array.isArray(paths) || paths.some(p => typeof p !== 'string')) {
    return res.status(400).send('Expected a paths array of strings')
  }

  const mediaDir = `/tangerine/client/content/groups/${group}/media`
  let fullPaths
  try {
    fullPaths = paths.map(p => containedPath(mediaDir, p.replace('./assets/media/', '')))
  } catch (err) {
    return res.status(400).send('Invalid media path')
  }

  for (const fullPath of fullPaths) {
    try {
      await removeFile(fullPath)
    } catch (err) {
      // A file that is already gone is the state the caller asked for. Anything else is real.
      if (err.code !== 'ENOENT') {
        log.error(err)
        return res.status(500).send('Could not delete media')
      }
    }
  }
  res.send()
}
