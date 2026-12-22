/**
 * Checks a provider Manifest (form-sharing contract v1, draft.3) before any file is fetched.
 *
 * The signature covers `release` only. `urls` and `expiresAt` are unsigned, so nothing is trusted
 * from them except "where to download": every path, type, size and hash comes from the signed
 * release, and the url set must name exactly the release's paths.
 */
const crypto = require('crypto')
const { isSafeCallerDocId } = require('../../../util/safe-names.js')
const { canonicalJson } = require('../../../../../shared/util/canonical-json.js')

const MAX_FILE_BYTES = 50 * 1024 * 1024
const MEDIA_PATH = /^media\/[A-Za-z0-9_-][A-Za-z0-9._-]{0,127}$/
// Type -> the extensions it may have. The static server picks a content type from the extension, so
// the extension, not the declared type, is what a browser gets: both must agree.
const MEDIA_EXT = {
  'image/png': ['png'], 'image/jpeg': ['jpg', 'jpeg'], 'image/gif': ['gif'], 'image/webp': ['webp'],
  'audio/mpeg': ['mp3'], 'audio/mp4': ['m4a', 'mp4'], 'audio/wav': ['wav']
}
// Leading bytes of each type, checked on the downloaded file (plan-copy) so a disguised file is refused.
const ascii = (b, at, s) => b.length >= at + s.length && b.toString('latin1', at, at + s.length) === s
const MAGIC = {
  'image/png': b => b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
  'image/jpeg': b => b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
  'image/gif': b => ascii(b, 0, 'GIF87a') || ascii(b, 0, 'GIF89a'),
  'image/webp': b => ascii(b, 0, 'RIFF') && ascii(b, 8, 'WEBP'),
  'audio/mpeg': b => ascii(b, 0, 'ID3') || (b.length >= 2 && b[0] === 0xff && (b[1] & 0xe0) === 0xe0),
  'audio/mp4': b => ascii(b, 4, 'ftyp'),
  'audio/wav': b => ascii(b, 0, 'RIFF') && ascii(b, 8, 'WAVE')
}
const matchesType = (contentType, buffer) => Object.prototype.hasOwnProperty.call(MAGIC, contentType) && MAGIC[contentType](buffer)
const SHA256 = /^[a-f0-9]{64}$/

class ReleaseError extends Error {
  constructor (code, message) {
    super(message)
    this.code = code
  }
}

function checkFile (file) {
  const { path, contentType, size, sha256 } = file || {}
  const isForm = path === 'form.html'
  // The pattern already rules out `.`/`..`; the segment check is the in-code belt the contract asks for.
  if (typeof path !== 'string' || (!isForm && !MEDIA_PATH.test(path)) || path.split('/').some(s => s === '.' || s === '..')) {
    throw new ReleaseError('BAD_RELEASE', `unsafe file path ${JSON.stringify(path)}`)
  }
  const ext = path.includes('.') ? path.split('.').pop().toLowerCase() : ''
  if (isForm ? contentType !== 'text/html' : !(Object.prototype.hasOwnProperty.call(MEDIA_EXT, contentType) && MEDIA_EXT[contentType].includes(ext))) {
    throw new ReleaseError('BAD_RELEASE', `${path}: content type ${contentType} not allowed`)
  }
  if (!Number.isInteger(size) || size < 1 || size > MAX_FILE_BYTES) throw new ReleaseError('BAD_RELEASE', `${path}: bad size`)
  if (typeof sha256 !== 'string' || !SHA256.test(sha256)) throw new ReleaseError('BAD_RELEASE', `${path}: bad sha256`)
}

function checkSignature (release, signature, pins) {
  const pinned = pins && Object.keys(pins).length > 0
  if (!signature) {
    if (pinned) throw new ReleaseError('SIGNATURE_MISSING', 'release is not signed but this connection pins a key')
    return false
  }
  let ok = false
  try {
    ok = signature.alg === 'ES256' && pinned && Object.prototype.hasOwnProperty.call(pins, signature.keyId) &&
      crypto.verify('sha256', Buffer.from(canonicalJson(release)), pins[signature.keyId], Buffer.from(signature.value, 'base64'))
  } catch (_) {
    ok = false
  }
  if (!ok) throw new ReleaseError('SIGNATURE_INVALID', 'release signature does not verify under a pinned key')
  return true
}

/**
 * @param manifest provider response of /forms/{id}/bundle
 * @param pins { keyId: SPKI PEM } pinned on the connection; empty = unsigned releases allowed
 * @param key one SPKI PEM (server config): checks every signature whatever keyId it names; replaces pins
 * @returns { release, signed, files: [{ path, contentType, size, sha256, url }] }
 */
function verifyManifest (manifest, { pins = {}, key } = {}) {
  if (!manifest || manifest.apiVersion !== '1') throw new ReleaseError('UNSUPPORTED_VERSION', 'manifest apiVersion is not 1')
  const { release, signature, urls } = manifest
  if (!release || !Array.isArray(release.files) || !release.form || typeof release.version !== 'string') {
    throw new ReleaseError('BAD_RELEASE', 'release is incomplete')
  }
  // Owner, 2026-11-11: the configured key has no id, so it stands under whatever id the signature names.
  if (key) pins = { [signature ? String(signature.keyId) : 'configured']: key }
  const signed = checkSignature(release, signature, pins)

  if (!isSafeCallerDocId(release.form.id)) throw new ReleaseError('BAD_RELEASE', 'unsafe suggested form id')
  release.files.forEach(checkFile)
  const paths = release.files.map(f => f.path)
  if (new Set(paths).size !== paths.length) throw new ReleaseError('BAD_RELEASE', 'duplicate file path')
  if (paths.filter(p => p === 'form.html').length !== 1) throw new ReleaseError('BAD_RELEASE', 'release needs exactly one form.html')

  const urlPaths = Object.keys(urls || {})
  if (urlPaths.length !== paths.length || !urlPaths.every(p => paths.includes(p))) {
    throw new ReleaseError('MANIFEST_MISMATCH', 'manifest urls do not match the release files')
  }
  return { release, signed, files: release.files.map(f => ({ ...f, url: urls[f.path] })) }
}

module.exports = { canonicalJson, verifyManifest, ReleaseError, MAX_FILE_BYTES, MEDIA_PATH, matchesType }
