/**
 * A CouchDB URL: `T_COUCHDB_ENDPOINT` (carries admin credentials) joined to `path` with exactly
 * one slash. Read at call time, so a changed variable is honoured.
 */
function couchUrl (path) {
  return `${String(process.env.T_COUCHDB_ENDPOINT || '').replace(/\/+$/, '')}/${String(path).replace(/^\/+/, '')}`
}

module.exports = { couchUrl }
