/**
 * The origin allow-list and the CSRF middleware for cookie-authenticated axes (a text/plain POST is a CORS
 * "simple request", so `sameSite: 'lax'` alone was the only guard). Checks `Origin` (browser-set, unforgeable by page
 * script) instead of a custom header; not `sameSite: 'strict'`, which would break top-level navigation into the editor.
 */
const log = require('tangy-log').log

// The APK's WebView serves the app from a fixed origin (cordova-android defaults to
// https://localhost), so every APK request is cross-origin and these must always be allowed or APK
// sync breaks while the same-origin PWA keeps working perfectly.
const APP_ORIGINS = ['https://localhost', 'http://localhost']

/**
 * Every origin this server accepts, as one list shared by CORS and the check below.
 */

// Cached by the raw environment value (not once per process), so a reconfigured process or a test still gets the right list.
let parsedFor = null
let parsedList = null

function allowedOrigins () {
  const raw = process.env.T_CORS_ALLOWED_ORIGINS || ''
  if (parsedFor === raw) { return parsedList }
  let configured = []
  try {
    if (raw) { configured = JSON.parse(raw) }
  } catch (e) {
    log.error(`Error parsing T_CORS_ALLOWED_ORIGINS: ${raw}`)
  }
  parsedFor = raw
  // A non-array value (an object, a bare string) is configuration that means nothing here, and
  // spreading a string would add its characters one by one.
  parsedList = [...new Set([...APP_ORIGINS, ...(Array.isArray(configured) ? configured : [])])]
  return parsedList
}

// A chain of proxies appends to these headers; the client-most value names the public origin.
const firstValue = (header) => String(header).split(',')[0].trim()

/**
 * The origin this server's own pages are served from. `X-Forwarded-Host/Proto` are honoured unconditionally on
 * purpose (a browser cannot set them; gating on `trust proxy` would 403 deployments behind a TLS-terminating router).
 * The comparison itself must stay exact string equality, never a prefix.
 */
function ownOrigin (req) {
  const forwardedHost = req.get('X-Forwarded-Host')
  const forwardedProto = req.get('X-Forwarded-Proto')
  const host = forwardedHost ? firstValue(forwardedHost) : req.get('Host')
  const protocol = forwardedProto ? firstValue(forwardedProto) : req.protocol
  // A router can append the scheme's default port (nginx `$host:$server_port`); strip only the default port.
  const defaultPort = { https: '443', http: '80' }[protocol]
  const bare = defaultPort && host.endsWith(`:${defaultPort}`) ? host.slice(0, -(defaultPort.length + 1)) : host
  return `${protocol}://${bare}`
}

/**
 * May this request's `Origin` talk to this server? Exported so the cookie-auth middleware shares one rule.
 * An absent `Origin` is allowed (non-browser, no ambient cookie); exact string equality, never prefix or `includes`.
 */
function isAllowedOrigin (req) {
  const origin = req.get('Origin')
  if (!origin) { return true }
  return origin === ownOrigin(req) || allowedOrigins().indexOf(origin) !== -1
}

/**
 * May a request that carries ONLY the session cookie proceed? (run-5 #13) It must show it comes from this site:
 * - an `Origin` header that is allowed (this server, or a listed origin such as the APK WebView); else
 * - `Sec-Fetch-Site: same-origin` or `none` (a typed URL or bookmark); `same-site` and `cross-site` are refused; else
 * - neither header (a browser too old for fetch metadata, e.g. Safari before 16.4): GET and HEAD only. Every browser
 *   sends `Origin` on a write, and no cookie route writes on GET, so a forged write has nothing to ride on.
 */
const SAFE_METHODS = ['GET', 'HEAD']
function cookieRequestFromThisSite (req) {
  if (req.get('Origin')) { return isAllowedOrigin(req) }
  const site = req.get('Sec-Fetch-Site')
  if (site) { return site === 'same-origin' || site === 'none' }
  return SAFE_METHODS.indexOf(req.method) !== -1
}

function sameOriginOnly (req, res, next) {
  if (isAllowedOrigin(req)) { return next() }
  return refuseOrigin(req, res)
}

/** The single refusal, so the middleware and the cookie-auth gate answer identically. */
function refuseOrigin (req, res) {
  log.warn(`refused ${req.method} ${req.originalUrl || ''} from foreign origin ${req.get('Origin')}`)
  return res.status(403).send({ error: 'forbidden_origin', reason: 'This origin may not call this API.' })
}

/**
 * Lets the origins listed in T_CORS_ALLOWED_ORIGINS show a released app in an iframe: swaps helmet's
 * `X-Frame-Options: SAMEORIGIN` for `frame-ancestors 'self' <origins>`. APK origins and any entry that is not a
 * bare origin are left out. With nothing listed the response is untouched.
 */
function allowListedFraming (req, res, next) {
  const origins = allowedOrigins().filter(o => APP_ORIGINS.indexOf(o) === -1 && isBareOrigin(o))
  if (origins.length) {
    res.removeHeader('X-Frame-Options')
    res.setHeader('Content-Security-Policy', `frame-ancestors 'self' ${origins.join(' ')}`)
  }
  next()
}

function isBareOrigin (value) {
  try {
    return typeof value === 'string' && new URL(value).origin === value
  } catch (e) {
    return false
  }
}

module.exports = { APP_ORIGINS, allowedOrigins, isAllowedOrigin, cookieRequestFromThisSite, refuseOrigin, sameOriginOnly, allowListedFraming }
