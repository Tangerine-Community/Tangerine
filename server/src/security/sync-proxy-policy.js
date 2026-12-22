/**
 * The allow-list for proxied replication: default refuse. Unbounded reads stay refused; bounded reads are permitted and scope-filtered.
 * `filterResponse` marks responses re-checked against the pull scope; `requiresIncludeDocs` marks requests rewritten to include bodies.
 */

/**
 * An upper bound on ids per keyed `_all_docs`: a request-size bound, not the scope control (`filterAllDocsBody` is).
 * The client batch is 200 (`sync-couchdb.service.ts`), so 5000 leaves headroom; do not size it off the old 1000 that timed out the proxy.
 */
const MAX_ALL_DOCS_KEYS = 5000

/**
 * `keys` must be a non-empty list of plain strings. An absent or empty `keys` is the unbounded
 * whole-group read; a non-string entry is how a JSON body smuggles a Mango operator into a place that
 * expected an id.
 */
function hasBoundedKeys (body) {
  const keys = body && body.keys
  if (!Array.isArray(keys)) { return false }
  if (keys.length === 0 || keys.length > MAX_ALL_DOCS_KEYS) { return false }
  return keys.every(key => typeof key === 'string')
}

const RULES = [
  // Handshake. PouchDB reads db_name/update_seq before it replicates either way.
  { method: 'GET', match: /^\/?$/, filterResponse: false },
  // Pull.
  { method: 'GET', match: /^\/_changes$/, filterResponse: true, requiresIncludeDocs: true },
  { method: 'POST', match: /^\/_changes$/, filterResponse: true, requiresIncludeDocs: true },
  { method: 'POST', match: /^\/_bulk_get$/, filterResponse: true },
  // `_all_docs`, only in its keyed form (bounded by ids the caller holds, like `_bulk_get`, and scope-filtered on the way out).
  // Needed: pouchdb-replication fetches generation-1 docs this way before `_bulk_get`, so without it no device finishes a first pull.
  // See routes/sync-proxy-replication.spec.js.
  { method: 'POST', match: /^\/_all_docs$/, filterResponse: true, requiresIncludeDocs: true, keyedAllDocs: true, bodyGuard: hasBoundedKeys },
  // One document by id, scope-filtered (PouchDB falls back to per-document reads when `_bulk_get` errors).
  // The pattern excludes a leading `_` and `/`, so it never reaches `_all_docs`, `_find`, `_security`, `_purge` or design documents.
  { method: 'GET', match: /^\/[^_/][^/]*$/, filterResponse: true, singleDoc: true },
  // Push. Write integrity is enforced upstream by `_design/roster-guard`
  // (`security/provenance.js`), which is why the proxy authenticates to CouchDB as the user's own
  // sync account and never as an admin.
  { method: 'POST', match: /^\/_revs_diff$/, filterResponse: false },
  { method: 'POST', match: /^\/_bulk_docs$/, filterResponse: false },
  { method: 'POST', match: /^\/_ensure_full_commit$/, filterResponse: false },
  // Checkpoints: `_local/*` never replicates. `+` and `=` are allowed (base64 digest ids); `/` stays excluded (it would add a path segment).
  { method: 'GET', match: /^\/_local\/[A-Za-z0-9_.~+=-]+$/, filterResponse: false },
  { method: 'PUT', match: /^\/_local\/[A-Za-z0-9_.~+=-]+$/, filterResponse: false }
]

/**
 * Split a proxied request into the path CouchDB would see and its query string, and refuse anything
 * that could climb out of the database. Percent-encoded traversal is decoded first: `..%2F` reaches
 * CouchDB as `../`, so matching on the raw string alone would miss it.
 */
function normalize (rawPath) {
  const path = String(rawPath == null ? '' : rawPath)
  const withoutQuery = path.split('?')[0]
  let decoded = withoutQuery
  try {
    decoded = decodeURIComponent(withoutQuery)
  } catch (e) {
    // A malformed escape is not something the replicator sends.
    return null
  }
  if (decoded.indexOf('\\') !== -1) { return null }
  // `..` is traversal only as a whole path segment; refusing it anywhere would break base64 checkpoint ids that contain `..`.
  if (decoded.split('/').some(segment => segment === '..')) { return null }
  return decoded.startsWith('/') || decoded === '' ? decoded : `/${decoded}`
}

function classifySyncRequest (method, rawPath, body) {
  const path = normalize(rawPath)
  if (path === null) { return { allowed: false } }
  const verb = String(method || '').toUpperCase()
  const rule = RULES.find(r => r.method === verb && r.match.test(path))
  if (!rule) { return { allowed: false } }
  // A rule may additionally require something of the BODY. `_all_docs` is permitted only in its
  // keyed form, so the path alone cannot decide it.
  if (rule.bodyGuard && !rule.bodyGuard(body)) { return { allowed: false } }
  return {
    allowed: true,
    path,
    filterResponse: !!rule.filterResponse,
    requiresIncludeDocs: !!rule.requiresIncludeDocs,
    singleDoc: !!rule.singleDoc,
    keyedAllDocs: !!rule.keyedAllDocs
  }
}

module.exports = { classifySyncRequest, MAX_ALL_DOCS_KEYS }
