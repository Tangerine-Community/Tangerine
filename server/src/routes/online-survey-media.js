const fs = require('fs')
const fsp = fs.promises
const path = require('path')
const log = require('tangy-log').log
const DB = require('../db.js')
const bodyLimits = require('../security/body-limits.js')
const { isSafeCallerDocId } = require('../util/safe-names.js')
const { getOrNull } = require('../util/couch-docs.js')
const { sniffMediaType, surveyMediaFileName } = require('../util/survey-media-names.js')
const { requireSurveyLogin, surveyMediaPaths, surveyPendingRoot } = require('../online-survey.js')

/**
 * `POST /onlineSurvey/media/...:part`: one photo, video or audio file posted BEFORE the response. Order: check
 * (login, params, published input, quota; no body read), upload (multer), store (bytes match kind, server-built name,
 * under client-uploads/.survey-pending/<responseId>/). The multer temp file is deleted on every path.
 */

const MB = 1024 * 1024
// Mutable for specs only.
const config = {
  tmpDir: '/tmp-uploads/',
  caps: { photo: 10 * MB, audio: 45 * MB, video: 260 * MB }
}

// Same ceiling as modules/csv/index.js MAX_RECORDING_PARTS (not imported: that module loads the registry).
const MAX_RECORDING_PARTS = 100
const RESPONSE_ID = /^[0-9a-f-]{8,64}$/i
const INPUT_NAME = /^[A-Za-z0-9_-]+$/
const PART = /^[1-9][0-9]*$/
// Content-Length counts the multipart boundary and headers as well as the file.
const MULTIPART_SLACK = 64 * 1024
const PENDING_MAX_AGE_MS = 24 * 3600 * 1000

const MEDIA_TAGS = {
  'tangy-photo-capture': 'photo',
  'tangy-video-capture': 'video',
  'tangy-audio-recording': 'audio'
}

/**
 * 'photo' | 'video' | 'audio' when exactly one element of the published form is named `inputName` and
 * it is a media input; otherwise null.
 * ponytail: a regex over opening tags; an attribute value containing '>' before `name=` hides the name.
 */
async function inputKind (groupId, formId, inputName) {
  const file = path.join(surveyMediaPaths.clientRoot, 'releases/prod/online-survey-apps', groupId, formId, 'assets/form/form.html')
  let html
  try { html = await fsp.readFile(file, 'utf8') } catch (e) { return null }
  const named = []
  for (const [, tag, attrs] of html.matchAll(/<([a-z][a-z0-9-]*)(\s[^>]*)?>/gi)) {
    const m = /(?:^|\s)name\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i.exec(attrs || '')
    if (m && (m[1] ?? m[2] ?? m[3]) === inputName) named.push(tag.toLowerCase())
  }
  return named.length === 1 ? (MEDIA_TAGS[named[0]] || null) : null
}

/** Remove staged responses older than a day; answer the bytes still staged for the group. */
async function housekeep (pendingRoot) {
  let total = 0
  const now = Date.now()
  for (const entry of await fsp.readdir(pendingRoot, { withFileTypes: true })) {
    const dir = path.join(pendingRoot, entry.name)
    const stat = await fsp.stat(dir).catch(() => null)
    if (!stat) continue
    if (now - stat.mtimeMs > PENDING_MAX_AGE_MS) {
      await fsp.rm(dir, { recursive: true, force: true }).catch(e => log.warn(`survey media cleanup: ${e.message}`))
      continue
    }
    if (!stat.isDirectory()) { total += stat.size; continue }
    for (const name of await fsp.readdir(dir).catch(() => [])) {
      const s = await fsp.stat(path.join(dir, name)).catch(() => null)
      if (s) total += s.size
    }
  }
  return total
}

async function check (req, res, next) {
  try {
    const { groupId, formId, responseId, inputName, part } = req.params
    const db = new DB(groupId)
    if ((await requireSurveyLogin(req, db)).refused) {
      return res.status(401).send('Sign in with your access code again')
    }
    if (!isSafeCallerDocId(formId) || !isSafeCallerDocId(responseId) || !RESPONSE_ID.test(responseId) ||
      !INPUT_NAME.test(inputName) || !PART.test(part) || Number(part) > MAX_RECORDING_PARTS) {
      return res.status(400).send('Invalid media address')
    }
    const kind = await inputKind(groupId, formId, inputName)
    if (!kind) {
      return res.status(400).send('Not a media input of this survey')
    }
    if (await getOrNull(db, responseId)) {
      return res.status(409).send('Response already saved')
    }
    const cap = config.caps[kind]
    if (Number(req.get('content-length')) > cap + MULTIPART_SLACK) {
      return res.status(413).send('File too large')
    }
    const pendingRoot = surveyPendingRoot(groupId)
    await fsp.mkdir(pendingRoot, { recursive: true })
    const quota = (Number(process.env.T_SURVEY_MEDIA_PENDING_MAX_MB) || 2048) * MB
    if (await housekeep(pendingRoot) > quota) {
      return res.status(507).send('Too many uploads waiting; try again later')
    }
    req.surveyMedia = { kind, cap, pendingRoot, part: Number(part) }
    next()
  } catch (error) {
    log.error(error)
    res.status(500).send('Could not accept media')
  }
}

function upload (req, res, next) {
  const { cap } = req.surveyMedia
  return bodyLimits.limitedUpload(config.tmpDir, { fileSize: cap, files: 1, fields: 2, parts: 3, fieldSize: 1024 })
    .any()(req, res, next)
}

async function readHead (file) {
  const handle = await fsp.open(file, 'r')
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(12), 0, 12, 0)
    return buffer.subarray(0, bytesRead)
  } finally {
    await handle.close()
  }
}

// [status, body]. Never sends: store answers only after the temp file is gone.
async function stage (req, files) {
  if (files.length !== 1) return [400, 'Exactly one file']
  const { kind, pendingRoot, part } = req.surveyMedia
  const { inputName, responseId } = req.params
  const name = surveyMediaFileName({ inputName, kind, responseId, part, sniffed: sniffMediaType(await readHead(files[0].path)) })
  if (!name) return [415, `Not a ${kind} file`]
  const dir = path.join(pendingRoot, responseId)
  await fsp.mkdir(dir, { recursive: true })
  try {
    await fsp.copyFile(files[0].path, path.join(dir, name), fs.constants.COPYFILE_EXCL)
  } catch (e) {
    if (e.code === 'EEXIST') return [409, 'Already uploaded']
    throw e
  }
  return [200, { file: name }]
}

async function store (req, res) {
  const files = req.files || []
  let result
  try {
    result = await stage(req, files)
  } catch (error) {
    log.error(error)
    result = [500, 'Could not store media']
  }
  await Promise.all(files.map(f => fsp.unlink(f.path).catch(() => {})))
  return res.status(result[0]).send(result[1])
}

module.exports = { check, upload, store, config }
