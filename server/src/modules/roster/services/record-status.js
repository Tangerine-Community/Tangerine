/**
 * Active/inactive for roster records: translates OneRoster `status` to and from `doc.archive`
 * (no separate field). Archiving hides but does not revoke; period close revokes.
 */

// The archived test is CORE's, so the roster and delivery cannot disagree about it.
const { isArchived } = require('../../../access-user-ids/index')

const ACTIVE = 'active'
const INACTIVE = 'tobedeleted'

/**
 * The tokens a file may spell each state with.
 *
 * OneRoster's own two, plus what spreadsheets actually contain. An unlisted token is REFUSED rather than
 * read as active (see `parseStatus`).
 */
const INACTIVE_TOKENS = ['tobedeleted', 'inactive', 'archived', 'archive', 'deleted', 'false', '0', 'no']
const ACTIVE_TOKENS = ['active', 'true', '1', 'yes']

/**
 * What a row says about status.
 * @returns {{wanted: string|null, unrecognised: string|null}} `wanted` is ACTIVE, INACTIVE, or null
 *   (file said nothing: no column, or unknown token with `unrecognised` set); a blank cell is ACTIVE.
 */
function parseStatus (row = {}) {
  if (!('status' in row)) return { wanted: null, unrecognised: null }
  const raw = row.status
  if (raw === undefined || raw === null || String(raw).trim() === '') return { wanted: ACTIVE, unrecognised: null }
  const token = String(raw).trim().toLowerCase()
  if (INACTIVE_TOKENS.includes(token)) return { wanted: INACTIVE, unrecognised: null }
  if (ACTIVE_TOKENS.includes(token)) return { wanted: ACTIVE, unrecognised: null }
  return { wanted: null, unrecognised: String(raw).trim() }
}

/**
 * A document's current state in the interchange's vocabulary. Only a literal `true` archives;
 * either `archive` (Teach) or `archived` (platform) counts, and `applyStatus` writes both.
 */
function statusOf (doc = {}) {
  return isArchived(doc) ? INACTIVE : ACTIVE
}

/**
 * The diff entry for a status change, or null when nothing changes.
 *
 * Reported like any other field so it lands in the dry run: archiving forty children is exactly the kind of
 * thing that must be visible BEFORE Apply, and un-archiving is more consequential still.
 */
function statusDiff (existingDoc, wanted) {
  if (!wanted) return null
  const from = statusOf(existingDoc)
  if (from === wanted) return null
  return { field: 'status', from, to: wanted }
}

/**
 * Write the state onto a document. Active deletes both flags (like `enableDoc`), never writes `false`.
 * @returns {boolean} whether the document changed, so the caller can leave `_rev` untouched.
 */
function applyStatus (doc, wanted) {
  if (!wanted) return false
  if (wanted === INACTIVE) {
    // Both flags, so the tablet hides her AND the exports and digests treat her as archived.
    if (doc.archive === true && doc.archived === true) return false
    doc.archive = true
    doc.archived = true
    return true
  }
  if (!('archive' in doc) && !('archived' in doc)) return false
  delete doc.archive
  delete doc.archived
  return true
}

module.exports = { ACTIVE, INACTIVE, ACTIVE_TOKENS, INACTIVE_TOKENS, parseStatus, statusOf, statusDiff, applyStatus }
