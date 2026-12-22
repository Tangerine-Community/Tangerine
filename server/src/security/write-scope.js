/**
 * One write-authority check for routes that write a group database with the ADMIN credential for a caller:
 * runs the roster-guard's own `validateDocUpdateSource` in Node as a non-admin, so no second rule copy exists.
 * Call it with the FINAL and the STORED document before any put; server-internal writers do not call it.
 *
 * @returns {string|null} why the write is refused, or null when it may proceed.
 */
const { validateDocUpdateSource } = require('./validate-doc-update.js')
const { isSafeCallerDocId } = require('../util/safe-names.js')

const guard = validateDocUpdateSource()

function writeRefusal (doc, storedDoc, groupId) {
  const id = doc && doc._id
  if (!isSafeCallerDocId(id)) {
    return 'This document id cannot be written through this route.'
  }
  try {
    guard(doc, storedDoc || null, { roles: [], db: groupId })
  } catch (e) {
    if (e && typeof e.forbidden === 'string') return e.forbidden
    throw e
  }
  // The guard enforces createdBy only for a device identity (`if (!me) return`). These routes carry
  // none, so the "immutable once stamped" half is applied here (owner 2026-11-25: the editor cannot
  // change who created a record). Clearing counts as changing.
  if (storedDoc && storedDoc.createdBy && doc.createdBy !== storedDoc.createdBy) {
    return 'The createdBy stamp on an existing record is immutable.'
  }
  return null
}

module.exports = { writeRefusal }
