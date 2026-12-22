/**
 * Reads the legacy upload body for both upload handlers, with an inflation ceiling (default 1 GiB) and refusal of `_`-prefixed ids
 * (design and local docs); narrower than isSafeCallerDocId because real Teach ids contain `+` and `/`.
 * Returns `{ packet }` or `{ status, error }`.
 */
const zlib = require('zlib')

const DEFAULT_INFLATED_LIMIT = 1024 * 1024 * 1024

function inflatedLimit () {
  const n = Number(process.env.T_UPLOAD_INFLATED_LIMIT_BYTES)
  return Number.isFinite(n) && n > 0 ? n : DEFAULT_INFLATED_LIMIT
}

function readUploadPacket (body) {
  if (typeof body !== 'string' && !Buffer.isBuffer(body) && !(body instanceof Uint8Array)) {
    return { status: 400, error: 'Expected a deflated body' }
  }
  // The client uses pako 1.x, which deflates (zlib format) to a binary string sent as text/plain:
  // one char code per byte.
  const bytes = typeof body === 'string' ? Buffer.from(body, 'latin1') : body
  let payload
  try {
    payload = zlib.inflateSync(bytes, { maxOutputLength: inflatedLimit() }).toString('utf8')
  } catch (e) {
    if (e.code === 'ERR_BUFFER_TOO_LARGE') { return { status: 413, error: 'Inflated body too large' } }
    return { status: 400, error: 'Expected a deflated body' }
  }
  let packet
  try {
    packet = JSON.parse(payload)
  } catch (e) {
    return { status: 400, error: 'Expected a JSON packet' }
  }
  if (!packet || typeof packet.doc !== 'object' || packet.doc === null) {
    return { status: 400, error: 'Expected a packet with a doc' }
  }
  if (typeof packet.doc._id === 'string' && packet.doc._id.startsWith('_')) {
    return { status: 400, error: 'Refused document id' }
  }
  return { packet }
}

module.exports = { readUploadPacket }
