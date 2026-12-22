/**
 * What a caller holding only the upload token (or survey upload key) may write: the roster-guard rule applied in Node, since those writes use the admin credential.
 * Only a `TangyFormResponse` with a string `form.id` (forms.json is not consulted); never a server-owned id, the roster service account or a roster-owned doc.
 *
 * @param {object} doc        the document as sent
 * @param {object|null} storedDoc  the stored document with that id, or null
 * @param {string} groupId    the group database written to; the guard refuses a NEW user-profile stamped with another group
 * @returns {boolean}
 */
const { isServerOwnedId } = require('./server-owned-ids.js')
const { validateDocUpdateSource } = require('./validate-doc-update.js')

const guard = validateDocUpdateSource()

function tokenMayWrite (doc, storedDoc, groupId) {
  if (!doc || typeof doc !== 'object') return false
  if (doc.collection !== 'TangyFormResponse' || !doc.form || typeof doc.form.id !== 'string') return false
  if (isServerOwnedId(doc._id)) return false
  if (doc.rosterServiceAccount || (storedDoc && storedDoc.rosterServiceAccount)) return false
  if (doc.rosterOwned === true || (storedDoc && storedDoc.rosterOwned === true)) return false
  if (storedDoc && (!storedDoc.form || storedDoc.form.id !== doc.form.id)) return false
  // Audit run-5 #10. The token is no user, so it cannot prove it owns a stored record: it may relay
  // one with its stamp unchanged (a tablet re-upload), never re-attribute, clear or delete it. A
  // body edit that keeps the stamp still passes, as it does for a device relaying a co-teacher's record.
  if (storedDoc && storedDoc.createdBy && (doc.createdBy !== storedDoc.createdBy || doc._deleted)) return false
  try {
    // No name and no createdBy- role: the token is not a user, so the guard enforces no provenance.
    guard(doc, storedDoc || null, { name: null, roles: [], db: groupId })
  } catch (e) {
    return false
  }
  return true
}

module.exports = { tokenMayWrite }
