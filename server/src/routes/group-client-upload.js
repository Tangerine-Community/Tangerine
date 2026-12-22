const fs = require('fs').promises
const path = require('path')
const md5File = require('md5-file')
const { assertSafeGroupId, safeUploadFilename } = require('../util/safe-names.js')
const { isAllowedMediaFilename } = require('../util/media-types.js')
const { sniffMediaType } = require('../util/survey-media-names.js')

const CONTENT_ROOT = '/tangerine/client/content/groups'

/**
 * Accept a client upload into a group's client-uploads directory after checking the device's MD5.
 * No shell, an allow-listed group segment, a bare-basename filename (reachable with a device token); the MD5 is
 * transfer integrity only, not a security control.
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

// tangy-form 4.52.1 names a recording with no extension. A real WebM stream gets the name the CSV
// media link looks for: .webm when it has a video track, else .weba. Anything else is left alone.
async function nameOldRecording (file) {
  if (path.extname(file.originalname || '')) return
  const handle = await fs.open(file.path, 'r')
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(4096), 0, 4096, 0)
    const head = buffer.subarray(0, bytesRead)
    if (sniffMediaType(head) !== 'webm') return
    file.originalname += /V_(VP8|VP9|AV1|MPEG4)/.test(head.toString('latin1')) ? '.webm' : '.weba'
  } finally {
    await handle.close()
  }
}

// Every refusal leaves nothing behind in the multer temp dir. A file already moved is ENOENT here.
function discardTempFiles (files) {
  return Promise.all((files || []).map(file => fs.unlink(file.path).catch(() => {})))
}

module.exports = async (req, res) => {
  let group
  try {
    group = assertSafeGroupId(req.params.group)
  } catch (e) {
    await discardTempFiles(req.files)
    res.statusMessage = 'Invalid group'
    return res.status(400).send('Invalid group')
  }
  // Only the media allow-list, the same as the editor media library (owner 2026-11-26). A refused
  // file moves nothing; the tablet keeps it queued and shows the error.
  await Promise.all((req.files || []).map(f => nameOldRecording(f).catch(() => {})))
  const refused = (req.files || []).filter(f => !isAllowedMediaFilename(safeUploadFilename(f.originalname))).map(f => f.originalname)
  if (refused.length > 0) {
    await discardTempFiles(req.files)
    res.statusMessage = 'File type not allowed'
    return res.status(400).type('text/plain').send(`File type not allowed: ${refused.join(', ')}`)
  }
  const dir = path.join(CONTENT_ROOT, group, 'client-uploads')
  const uploadedMd5 = req.body['md5']
  try {
    await fs.mkdir(dir, { recursive: true })
    for (const file of req.files || []) {
      const fileMd5 = await md5File(file.path)
      if (fileMd5 !== uploadedMd5) {
        console.error('md5 mismatch')
        await discardTempFiles(req.files)
        res.statusMessage = 'File upload error: Invalid MD5'
        return res.status(400).send('Invalid MD5')
      }
      await moveInto(dir, file)
    }
  } catch (e) {
    await discardTempFiles(req.files)
    res.statusMessage = 'File upload error'
    return res.status(500).send('File upload error')
  }
  res.send()
}
