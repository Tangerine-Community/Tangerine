/**
 * Downloads one release file from a manifest URL under the contract's consumer rules: https only,
 * host on the connection's recorded filesHosts, no Authorization header, a byte cap from the signed
 * release (never Content-Length), and the release's sha256. Public addresses only, no redirects and
 * redacted errors come from the shared outbound guard (server/src/util/outbound-request.js).
 */
const crypto = require('crypto')
const { requestCapped, redactUrl, OutboundError } = require('../../../util/outbound-request')

function checkFileUrl (url, allowedHosts) {
  let u
  try { u = new URL(url) } catch (_) { throw new OutboundError('URL_REFUSED', 'file url is not a url') }
  if (u.protocol !== 'https:' || u.username || u.password || (u.port && u.port !== '443') ||
      !allowedHosts.includes(u.hostname.toLowerCase())) {
    throw new OutboundError('URL_REFUSED', `file url ${redactUrl(u)} is not on an allowed https host`)
  }
  return u
}

/**
 * @param url a URL already admitted by checkFileUrl
 * @param size, sha256 from the signed release
 * @param transport, lookup injectable so a spec can reach a loopback server
 */
async function downloadFile (url, { size, sha256, transport, lookup, timeoutMs }) {
  const { status, body } = await requestCapped(url, { maxBytes: size, transport, lookup, timeoutMs })
  if (status !== 200) throw new OutboundError('HTTP_STATUS', `${redactUrl(url)} answered ${status}`)
  if (crypto.createHash('sha256').update(body).digest('hex') !== sha256) {
    throw new OutboundError('HASH_MISMATCH', `${redactUrl(url)} does not match the release sha256`)
  }
  return body
}

module.exports = { checkFileUrl, downloadFile }
