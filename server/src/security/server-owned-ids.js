/**
 * Group-database documents the server reads by a fixed id and trusts as-is; only the server (admin credential) may write them.
 * `_design/roster-guard` runs inside CouchDB and carries an inlined copy; server-owned-ids.spec.js keeps them equal.
 */
const SERVER_OWNED_IDS = ['module-registry', 'roster-active', 'integration-pipeline', 'roster-import-service-account']
const SERVER_OWNED_PREFIXES = ['roster-template:', 'digest:', 'sync-stamp:']

function isServerOwnedId (id) {
  if (typeof id !== 'string') return false
  return SERVER_OWNED_IDS.includes(id) || SERVER_OWNED_PREFIXES.some(p => id.startsWith(p))
}

module.exports = { SERVER_OWNED_IDS, SERVER_OWNED_PREFIXES, isServerOwnedId }
