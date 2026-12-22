/**
 * Server-to-server calls to a form-sharing provider (contract v1). The connection's key goes in the
 * Authorization header only, never in a url, and never reaches a browser: the module's routes call
 * this and return the parsed JSON.
 */
const { requestCapped } = require('../../../util/outbound-request')

const API_PATH = '/api/form-sharing/v1'
const MAX_JSON_BYTES = 5 * 1024 * 1024
const CONTRACT_CODES = new Set(['BAD_REQUEST', 'UNAUTHORIZED', 'KEY_EXPIRED', 'NOT_FOUND', 'RATE_LIMITED', 'SERVER_ERROR'])

class ProviderError extends Error {
  constructor (code, message, status) {
    super(message)
    this.code = code
    this.status = status
  }
}

function buildUrl (baseUrl, path, query = {}) {
  const url = new URL(`${baseUrl}${API_PATH}${path}`)
  for (const [k, v] of Object.entries(query)) {
    for (const item of [].concat(v)) if (item !== undefined && item !== null && item !== '') url.searchParams.append(k, String(item))
  }
  return url
}

const KEY_REQUIRED = 'This library needs a key to preview and copy its forms. Register on the library site, ' +
  'create your key in your account there, and enter it here with Enter key.'
// A renewed key cuts the old one short (library rule), so a refused key usually means a new one exists.
const NEW_KEY_HERE = ' If you replaced your key on the library site, you must enter the new key here with Replace key.'
const KEY_REFUSED = { KEY_EXPIRED: 'This key has expired.', UNAUTHORIZED: 'The library refused this key.' }

/** `source` tells the library who is calling, for its usage log: this server's address and the group id (never its name). */
async function call (connection, method, path, { query, body, source = {} }, net = {}) {
  const headers = { accept: 'application/json' }
  if (connection.secret) headers.authorization = `Bearer ${connection.secret}`
  if (source.serverUrl) headers['x-tangerine-server'] = source.serverUrl
  if (source.groupId) headers['x-tangerine-group'] = source.groupId
  if (body !== undefined) headers['content-type'] = 'application/json'
  const url = buildUrl(connection.baseUrl, path, query)
  const res = await requestCapped(url, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), maxBytes: MAX_JSON_BYTES, ...net })
  let json = null
  try { json = JSON.parse(res.body.toString('utf8')) } catch (_) { /* a WAF page or proxy error */ }
  if (res.status >= 200 && res.status < 300 && json !== null) return json
  // A keyless 401 is the library asking for a key, not a bad one.
  if (res.status === 401 && !connection.secret) throw new ProviderError('KEY_REQUIRED', KEY_REQUIRED, 401)
  const code = json && json.error && CONTRACT_CODES.has(json.error.code) ? json.error.code : res.status === 429 ? 'RATE_LIMITED' : 'PROVIDER_ERROR'
  if (res.status === 401 && KEY_REFUSED[code]) throw new ProviderError(code, KEY_REFUSED[code] + NEW_KEY_HERE, 401)
  throw new ProviderError(code, `provider answered ${res.status} on ${url.pathname}`, res.status)
}

const providerGet = (connection, path, { query, source } = {}, net) => call(connection, 'GET', path, { query, source }, net)
const providerPost = (connection, path, body, net, source) => call(connection, 'POST', path, { body, source }, net)

module.exports = { providerGet, providerPost, ProviderError }
