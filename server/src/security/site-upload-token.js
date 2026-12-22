/**
 * Does this request carry the platform-wide upload token (`T_UPLOAD_TOKEN`)? One copy for the three gates that admit it.
 * Constant-time comparison (both sides hashed first); an unset or empty token never admits anyone.
 */
const crypto = require('crypto')

const digest = (value) => crypto.createHash('sha256').update(value).digest()

function hasSiteUploadToken (req) {
  const expected = process.env.T_UPLOAD_TOKEN
  const presented = req && req.headers && req.headers.authorization
  if (typeof expected !== 'string' || !expected || typeof presented !== 'string' || !presented) return false
  return crypto.timingSafeEqual(digest(presented), digest(expected))
}

module.exports = { hasSiteUploadToken }
