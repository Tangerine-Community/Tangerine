/**
 * Body size limits, set in one place: every route gets SMALL_LIMIT (1mb) by default; the four large-body
 * paths are skipped by the global parser and mount `largeJson`/`largeText` after their own auth middleware.
 * `/db` is the exception: its body is buffered before any Tangerine auth and CouchDB does the refusing.
 */
const bodyParser = require('body-parser')

const SMALL_LIMIT = process.env.T_BODY_LIMIT || '1mb'
const LARGE_LIMIT = process.env.T_BODY_LIMIT_LARGE || '1gb'

// Anchored and segment-exact. A substring test would hand the large ceiling to any route whose path
// merely starts the same way — `/api/g/upload-check` is not `/api/g/upload`.
const LARGE_BODY_PATHS = [
  /^\/api\/[^/]+\/upload$/,
  /^\/upload\/[^/]+$/,
  /^\/api\/[^/]+\/sync\/db(\/|$)/,
  /^\/api\/[^/]+\/couch\/[^/]+(\/|$)/,
  /^\/db(\/|$)/
]

function isLargeBodyPath (urlPath) {
  const path = String(urlPath || '')
  // A `..` segment means the path this matched is not the path that will be routed.
  if (path.split('/').includes('..')) { return false }
  return LARGE_BODY_PATHS.some(pattern => pattern.test(path))
}

/**
 * Wraps a parser so it declines the large-body paths, leaving them to their own route-mounted
 * parser. Without this the small global limit would 413 a legitimate replication push before the
 * route was ever reached.
 */
function exceptLargeBodyPaths (parser) {
  return function (req, res, next) {
    if (isLargeBodyPath(req.path)) { return next() }
    return parser(req, res, next)
  }
}

const largeJson = bodyParser.json({ limit: LARGE_LIMIT })
const largeText = bodyParser.text({ limit: LARGE_LIMIT })

const multer = require('multer')

// Multipart uploads are disk-backed, so the ceiling is per file: T_UPLOAD_MAX_BYTES (default 1 GiB; a
// non-positive-integer value falls back to the default). Callers send one file plus one md5 field; a limit hit answers 413.
const DEFAULT_UPLOAD_MAX_BYTES = 1024 * 1024 * 1024
const UPLOAD_MAX_BYTES = /^[1-9][0-9]*$/.test(process.env.T_UPLOAD_MAX_BYTES || '') ? Number(process.env.T_UPLOAD_MAX_BYTES) : DEFAULT_UPLOAD_MAX_BYTES
const UPLOAD_LIMITS = { fileSize: UPLOAD_MAX_BYTES, files: 2, fields: 10, parts: 12, fieldSize: 64 * 1024, fieldNameSize: 100 }

function limitedUpload (dest, limits = UPLOAD_LIMITS) {
  const parser = multer({ dest, limits })
  return {
    any () {
      const any = parser.any()
      return function (req, res, next) {
        any(req, res, function (err) {
          if (err instanceof multer.MulterError && String(err.code).startsWith('LIMIT_')) {
            return res.status(413).send(err.message)
          }
          next(err)
        })
      }
    }
  }
}

module.exports = {
  SMALL_LIMIT,
  LARGE_LIMIT,
  UPLOAD_MAX_BYTES,
  isLargeBodyPath,
  exceptLargeBodyPaths,
  largeJson,
  largeText,
  limitedUpload
}
