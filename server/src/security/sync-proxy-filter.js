/**
 * Scope-filtering for proxied replication responses that carry documents (`_changes`, `_bulk_get`, keyed `_all_docs`, single read).
 * All fail closed: a body that cannot be parsed becomes an empty body, never an unfiltered one.
 */
const { docInPullScope } = require('./pull-scope.js')

function inScope (doc, syncDetails) {
  if (!syncDetails) { return false }
  return docInPullScope(doc, syncDetails)
}

/**
 * `_changes`: `last_seq` and `pending` pass through unchanged (lowering `last_seq` would make the device re-walk the same range).
 * The document is stripped off every surviving row (the device never asked for it). Deletions are dropped:
 * a tombstone carries no selector fields, so it cannot be scope-checked and would leak an id.
 */
function filterChangesBody (body, syncDetails) {
  const results = body && Array.isArray(body.results) ? body.results : []
  const kept = results
    .filter(change => change && !change.deleted && change.doc && inScope(change.doc, syncDetails))
    .map(({ doc, ...row }) => row)
  return {
    ...(body && typeof body === 'object' ? body : {}),
    results: kept
  }
}

/**
 * `_bulk_get`. The replicator asked for each id by name, so every id keeps an entry — an out-of-scope
 * document is replaced by CouchDB's own "not found" shape rather than removed, so the replicator sees
 * a well-formed answer and moves on. No part of the document survives the substitution.
 */
function filterBulkGetBody (body, syncDetails) {
  const results = body && Array.isArray(body.results) ? body.results : []
  return {
    ...(body && typeof body === 'object' ? body : {}),
    results: results.map(result => {
      const docs = result && Array.isArray(result.docs) ? result.docs : []
      return {
        ...result,
        docs: docs.map(entry => {
          if (!entry || !entry.ok) { return entry }
          if (inScope(entry.ok, syncDetails)) { return entry }
          return {
            error: {
              id: entry.ok._id,
              rev: entry.ok._rev,
              error: 'not_found',
              reason: 'missing'
            }
          }
        })
      }
    })
  }
}

/**
 * Keyed `_all_docs` (the replicator's generation-1 fetch): same decision as `filterBulkGetBody`, with `rows` carrying the doc under `doc`.
 * An out-of-scope row becomes `{key, error:'not_found'}` so row count and order are unchanged; `total_rows` is rewritten (upstream it is the whole group's count).
 */
function filterAllDocsBody (body, syncDetails) {
  const rows = body && Array.isArray(body.rows) ? body.rows : []
  const kept = rows.map(row => {
    if (!row || typeof row !== 'object') { return { key: null, error: 'not_found' } }
    // No document body means nothing to evaluate the scope against — including the case where the
    // caller never asked for one. Fail closed rather than pass a bare rev through.
    if (!row.doc) { return { key: row.key, error: 'not_found' } }
    if (!inScope(row.doc, syncDetails)) { return { key: row.key, error: 'not_found' } }
    return row
  })
  return {
    ...(body && typeof body === 'object' ? body : {}),
    total_rows: kept.length,
    rows: kept
  }
}

/**
 * One document, read by id. Out of scope answers exactly as CouchDB would for a document that is not
 * there — the caller must not be able to tell "you may not read this" from "this does not exist",
 * and the replicator already knows how to handle a 404 body.
 */
function filterSingleDocBody (body, syncDetails) {
  if (!body || typeof body !== 'object' || !body._id) { return { error: 'not_found', reason: 'missing' } }
  return inScope(body, syncDetails) ? body : { error: 'not_found', reason: 'missing' }
}

module.exports = { filterChangesBody, filterBulkGetBody, filterSingleDocBody, filterAllDocsBody }
