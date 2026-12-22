/**
 * Outbound guard for fetching URLs another server supplied: public addresses only (checked in the socket's own lookup),
 * no redirects or pooled sockets, a byte cap counted as it arrives, errors without the query string.
 * Callers decide which hosts and schemes they accept before calling.
 */
const https = require('https')
const dns = require('dns')
const net = require('net')

const TIMEOUT_MS = 15000

class OutboundError extends Error {
  constructor (code, message) {
    super(message)
    this.code = code
  }
}

const redactUrl = (url) => { const u = new URL(url); return `${u.origin}${u.pathname}` }

const BLOCKED = new net.BlockList()
for (const [net4, bits] of [['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8], ['169.254.0.0', 16],
  ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24], ['192.168.0.0', 16], ['198.18.0.0', 15],
  ['198.51.100.0', 24], ['203.0.113.0', 24], ['224.0.0.0', 4], ['240.0.0.0', 4]]) BLOCKED.addSubnet(net4, bits, 'ipv4')
for (const [net6, bits] of [['::', 128], ['::1', 128], ['fc00::', 7], ['fe80::', 10], ['ff00::', 8],
  ['2001:db8::', 32], ['64:ff9b::', 96]]) BLOCKED.addSubnet(net6, bits, 'ipv6')

function isPublicAddress (ip) {
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(ip)
  if (mapped) ip = mapped[1]
  const family = net.isIP(ip)
  if (family === 0) return false
  return !BLOCKED.check(ip, family === 4 ? 'ipv4' : 'ipv6')
}

/** Wraps a dns.lookup-shaped function so a socket can only connect to public addresses. */
function guardedLookup (lookup = dns.lookup) {
  return (hostname, options, callback) => {
    if (typeof options === 'function') { callback = options; options = {} }
    lookup(hostname, { ...options, all: true }, (err, addresses) => {
      if (err) return callback(err)
      if (!addresses.length || !addresses.every(a => isPublicAddress(a.address))) {
        return callback(new OutboundError('ADDRESS_REFUSED', `${hostname} resolves to a non-public address`))
      }
      if (options.all) return callback(null, addresses)
      callback(null, addresses[0].address, addresses[0].family)
    })
  }
}

/**
 * One request, no redirects followed, body read up to maxBytes and no further. Resolves with any
 * status; callers decide what a status means. transport and lookup are injectable so a spec can reach
 * a loopback server.
 */
function requestCapped (url, { method = 'GET', headers = {}, body, maxBytes, transport = https, lookup = guardedLookup(), timeoutMs = TIMEOUT_MS }) {
  const where = redactUrl(url)
  return new Promise((resolve, reject) => {
    // An IP-literal host never reaches `lookup` (Node connects to it directly), so the address guard
    // must be applied to the literal itself.
    let host = ''
    try { host = new URL(url).hostname.replace(/^\[|\]$/g, '') } catch (_) {}
    if (net.isIP(host) && !isPublicAddress(host)) { return reject(new OutboundError('ADDRESS_REFUSED', `${where}: not a public address`)) }
    const fail = (code, message) => { req.destroy(); reject(new OutboundError(code, message)) }
    // agent:false = no pooled keep-alive socket, so every request runs the guarded lookup again.
    const req = transport.request(url, { method, agent: false, lookup, timeout: timeoutMs, headers: { accept: '*/*', ...headers } }, (res) => {
      const chunks = []
      let received = 0
      res.on('data', (chunk) => {
        received += chunk.length
        if (received > maxBytes) return fail('TOO_LARGE', `${where} sent more than ${maxBytes} bytes`)
        chunks.push(chunk)
      })
      res.on('end', () => { if (received <= maxBytes) resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }) })
      res.on('error', (e) => reject(new OutboundError('NETWORK', `${where}: ${e.code || 'stream error'}`)))
    })
    req.on('timeout', () => fail('TIMEOUT', `${where} timed out`))
    req.on('error', (e) => reject(e instanceof OutboundError ? e : new OutboundError(e.code === 'ADDRESS_REFUSED' ? 'ADDRESS_REFUSED' : 'NETWORK', `${where}: ${e.code || 'request failed'}`)))
    req.end(body)
  })
}

module.exports = { isPublicAddress, guardedLookup, requestCapped, redactUrl, OutboundError }
