/**
 * Content-Security-Policy for the editor shell (see editor-csp.spec.js). 'unsafe-eval': tangy-form evaluates form logic.
 * 'unsafe-hashes' + hashes: only the two inline handlers the editor ships; a new inline on*= handler needs its exact text added here.
 */
const crypto = require('crypto')

const ALLOWED_INLINE_HANDLERS = [
  "this.media='all'",              // Angular critical-CSS loader in the built index.html
  'window.calculateDownSyncSize()' // legacy Devices screen button (group-devices.component.ts)
]

const sha = s => `'sha256-${crypto.createHash('sha256').update(s).digest('base64')}'`

const EDITOR_CSP = [
  `script-src 'self' 'unsafe-eval' 'unsafe-hashes' ${ALLOWED_INLINE_HANDLERS.map(sha).join(' ')}`,
  // Ace (form editor code fields) starts its syntax-check worker from a blob: URL. Without this,
  // workers fall back to script-src and Ace silently loses its error markers.
  "worker-src 'self' blob:",
  // fetch/XHR/sendBeacon/WebSocket to our own server only: a form script can no longer send what it
  // reads to an outside host. It does not stop same-origin requests made as the viewer.
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'self'"
].join('; ')

/** express.static setHeaders hook: the policy goes on the editor's HTML documents only. */
function setEditorCsp(res, filePath) {
  if (filePath.endsWith('.html')) res.setHeader('Content-Security-Policy', EDITOR_CSP)
}

module.exports = { EDITOR_CSP, setEditorCsp }
