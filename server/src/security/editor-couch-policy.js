/**
 * Allow-list for the editor's CouchDB access, separate from device sync: it filters databases and
 * operations, not documents (the permission is the authorization). Only the group database,
 * its `-log` and its `-conflict-revs`.
 */
const { isSafeGroupId } = require('../util/safe-names.js')

const SUFFIXES = ['', '-log', '-conflict-revs']
const METHODS = ['GET', 'PUT', 'POST', 'DELETE']

// Paths that would change the shape of a database rather than its contents, or read the security
// object. An operator who needs these has server access; a browser session should not carry them.
const REFUSED = [/^\/_security$/, /^\/_purge$/, /^\/_compact/, /^\/_revs_limit$/, /^\/_shards/]

function normalize (rawPath) {
  const path = String(rawPath == null ? '' : rawPath).split('?')[0]
  let decoded = path
  try {
    decoded = decodeURIComponent(path)
  } catch (e) {
    return null
  }
  if (decoded.indexOf('..') !== -1 || decoded.indexOf('\\') !== -1) { return null }
  // The decoded path is interpolated into the upstream URL as-is, so anything still percent-encoded
  // here gets decoded AGAIN upstream: a triple-encoded `%25252e%25252e` reached CouchDB as `..` and
  // escaped this database (audit run-1 #11). No Tangerine document id contains `%`; refuse it.
  if (decoded.indexOf('%') !== -1) { return null }
  // The checked path must be the path CouchDB receives (audit run-3 #12). The URL parser strips
  // tab/CR/LF (`.\t.` became `..` and reached _users), resolves `.`, and ends the path at `#` or `?`.
  if (/[\u0000-\u001f\u007f#?]/.test(decoded)) { return null }
  const out = decoded.startsWith('/') || decoded === '' ? decoded : `/${decoded}`
  if (out !== '' && out !== '/' && out.slice(1).split('/').some(s => s === '' || s === '.')) { return null }
  return out
}

/**
 * `db` is the database segment as the caller named it; it must be the group database or one of its
 * two companions, for THIS group. Anything else — another group, `_users`, a bare name — is refused.
 */
function classifyEditorCouchRequest (method, groupId, db, rawPath) {
  if (!isSafeGroupId(groupId)) { return { allowed: false } }
  const path = normalize(rawPath)
  if (path === null) { return { allowed: false } }
  const verb = String(method || '').toUpperCase()
  if (!METHODS.includes(verb)) { return { allowed: false } }
  if (!SUFFIXES.some(suffix => db === `${groupId}${suffix}`)) { return { allowed: false } }
  if (REFUSED.some(re => re.test(path))) { return { allowed: false } }
  // A root `PUT` creates the database: allowed on `-log` and `-conflict-revs` (conflict manager),
  // refused on the group database, which always exists.
  if (verb === 'PUT' && (path === '' || path === '/') && db === groupId) { return { allowed: false } }
  // `DELETE` is allowed on a document only (conflict resolution needs it); a root DELETE drops the
  // database and underscore paths are design docs or checkpoints, so both are refused.
  if (verb === 'DELETE' && (path === '' || path === '/' || path.startsWith('/_'))) {
    return { allowed: false }
  }
  return { allowed: true, db, path }
}

module.exports = { classifyEditorCouchRequest }
