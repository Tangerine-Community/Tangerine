const fs = require('fs').promises
const path = require('path')
const { assertSafeGroupId, safeUploadFilename } = require('../util/safe-names.js')
const { isAllowedMediaFilename } = require('../util/media-types.js')

const CONTENT_ROOT = '/tangerine/client/content/groups'

/**
 * Move an uploaded file into a group's media directory; no shell (group allow-listed, filename reduced to a
 * basename). `rename` falls back to copy+unlink because the temp dir and content tree can be on different mounts (EXDEV).
 */
async function moveInto (dir, file) {
  const destination = path.join(dir, safeUploadFilename(file.originalname))
  try {
    await fs.rename(file.path, destination)
  } catch (e) {
    if (e && e.code !== 'EXDEV') { throw e }
    await fs.copyFile(file.path, destination)
    await fs.unlink(file.path)
  }
  return destination
}

module.exports = async (req, res) => {
  let group
  try {
    group = assertSafeGroupId(req.params.group)
  } catch (e) {
    res.statusMessage = 'Invalid group'
    return res.status(400).send('Invalid group')
  }
  // Finding 125: only the media allow-list. A refused upload moves nothing, not even the allowed
  // files beside it, so the editor never shows half a batch saved.
  const files = req.files || []
  const refused = files.filter(f => !isAllowedMediaFilename(safeUploadFilename(f.originalname))).map(f => f.originalname)
  if (refused.length > 0) {
    for (const f of files) { await fs.unlink(f.path).catch(() => {}) }
    res.statusMessage = 'File type not allowed'
    return res.status(400).type('text/plain').send(`File type not allowed: ${refused.join(', ')}`)
  }
  const dir = path.join(CONTENT_ROOT, group, 'media')
  try {
    await fs.mkdir(dir, { recursive: true })
    for (const file of files) { await moveInto(dir, file) }
  } catch (e) {
    res.statusMessage = 'File upload error'
    return res.status(500).send('File upload error')
  }
  res.send()
}
