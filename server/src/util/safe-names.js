const pathPosix = require('path').posix

/**
 * Allow-list validators for values that reach a filesystem path, a shell, or a SQL identifier
 * (allow-list, not escaping). Nothing mutates its input, and `safeUploadFilename` always returns a usable name.
 */

// Group ids: letters, digits, dash, underscore (no `.`, `/`, `\` or shell metacharacters); a leading `_`
// is excluded because every `_` database is a CouchDB system database.
const GROUP_ID = /^(?!_)[A-Za-z0-9_-]{1,128}$/

// Every group has companion databases named `<groupId>-<suffix>`. A group id ending in one of these
// suffixes names a companion, not a group, and a route that opens `new DB(groupId)` would open it.
const COMPANION_DB = /-(reporting|devices|accounts|log|logstash|conflict-revs|csv-templates|integration|mysql|synapse|rshiny|sanitized)$/

// The site databases (app.service.ts install, plus csv_datasets) pass the character rule but are not
// groups: `users` holds every login and its password hash. Audit run-3 #19.
const SITE_DATABASES = ['users', 'groups', 'app', 'csv_datasets']

// MySQL identifiers the reporting modules build from a group id, with the dashes stripped.
const SQL_IDENTIFIER = /^[A-Za-z0-9_]{1,64}$/

const FILENAME_MAX = 128

// A caller-supplied CouchDB document id headed into a URL. No `/` or `..` (Express decodes `%2F`, so traversal
// arrives as a real path) and no leading `_` (no `_design`, `_all_docs`). `+` is admitted (Teach ids carry a timezone offset).
const CALLER_DOC_ID = /^(?!_)[A-Za-z0-9_.:+-]{1,255}$/


function isSafeGroupId (value) {
  return typeof value === 'string' && GROUP_ID.test(value) && !COMPANION_DB.test(value) && !SITE_DATABASES.includes(value)
}

function assertSafeGroupId (value) {
  if (!isSafeGroupId(value)) {
    throw new Error(`Unsafe group id: ${JSON.stringify(value)}`)
  }
  return value
}

function isSafeSqlIdentifier (value) {
  return typeof value === 'string' && SQL_IDENTIFIER.test(value)
}

function assertSafeSqlIdentifier (value) {
  if (!isSafeSqlIdentifier(value)) {
    throw new Error(`Unsafe SQL identifier: ${JSON.stringify(value)}`)
  }
  return value
}

/**
 * Reduce an uploaded filename to something that can only ever name a file inside the directory
 * the caller already chose. Directory components are discarded rather than escaped, because a
 * client has no business choosing a destination at all.
 */
function safeUploadFilename (value) {
  const raw = typeof value === 'string' ? value : ''
  // Drop any directory component, POSIX or Windows style, then any remaining separators.
  const base = raw.split(/[/\\]/).pop() || ''
  const cleaned = base
    .replace(/[\x00-\x1f\x7f]/g, '')              // control characters, incl. newlines
    .replace(/[^A-Za-z0-9._ -]/g, '_')            // everything outside the allow-list
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/^[.\s]+/, '')                        // never a dotfile, never `..`
    .trim()
  const named = cleaned.length > 0 ? cleaned : 'upload'
  if (named.length <= FILENAME_MAX) { return named }
  // Keep the extension when trimming, so content type survives a long name.
  const dot = named.lastIndexOf('.')
  const ext = dot > 0 && named.length - dot <= 12 ? named.slice(dot) : ''
  return named.slice(0, FILENAME_MAX - ext.length) + ext
}

/**
 * Join a request-supplied path onto a server-chosen directory, refusing anything not strictly inside it (POSIX rules on purpose).
 *
 * @throws {Error} if the path is unusable, or resolves anywhere but strictly inside `baseDir`.
 */
/**
 * Is this a document id a caller may put in a URL? See CALLER_DOC_ID.
 * Callers that interpolate must ALSO encode it; this check makes a traversal a visible 400, not a mangled 404.
 */
function isSafeCallerDocId (value) {
  return typeof value === 'string' && CALLER_DOC_ID.test(value) && !value.includes('..')
}

function containedPath (baseDir, relativePath) {
  if (typeof relativePath !== 'string' || relativePath.length === 0) {
    throw new Error(`Invalid path: ${JSON.stringify(relativePath)}`)
  }
  if (relativePath.indexOf('\u0000') !== -1) {
    // A NUL truncates the name inside the filesystem call, so what is checked is not what is written.
    throw new Error(`Invalid path: ${JSON.stringify(relativePath)}`)
  }
  const base = pathPosix.resolve(baseDir)
  const resolved = pathPosix.resolve(base, relativePath)
  // The separator is load-bearing: without it `<base>-evil/x` passes as "inside <base>".
  if (!resolved.startsWith(base + pathPosix.sep)) {
    throw new Error(`Path resolves outside ${base}: ${JSON.stringify(relativePath)}`)
  }
  return resolved
}

/**
 * The authoring path for a group's client directory — the destination of every editor file write.
 * Governs BOTH segments, because these callers take their group id from a body or a query string,
 * where `app.param('groupId', …)` has never looked at it.
 */
function groupClientPath (groupId, filePath) {
  assertSafeGroupId(groupId)
  return containedPath(`/tangerine/groups/${groupId}/client`, filePath)
}

/**
 * A caller-supplied search term as a regex literal, for Mango `$regex` selectors.
 * Escape, do not validate: legacy usernames hold characters the creation rule refuses and must stay searchable.
 */
function escapeRegExp (term) {
  return String(term === undefined || term === null ? '' : term).replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

module.exports = {
  escapeRegExp,
  containedPath,
  groupClientPath,
  isSafeGroupId,
  isSafeCallerDocId,
  assertSafeGroupId,
  isSafeSqlIdentifier,
  assertSafeSqlIdentifier,
  safeUploadFilename
}
