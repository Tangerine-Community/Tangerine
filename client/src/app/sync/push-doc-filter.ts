/**
 * Which local documents may be offered to the server on push. One refused document fails the whole
 * push (a per-doc `forbidden` inside a 2xx), so keep this a pure predicate; scope or session state belongs in the caller.
 */

const DESIGN_PREFIX = '_design'

/**
 * Push everything except `localPurge` tombstones (replicating one would delete the record on the server)
 * and `rosterOwned` documents (read-only central records the roster guard refuses).
 */
export function isPushableDoc (doc: any): boolean {
  if (!doc || typeof doc._id !== 'string') { return false }
  if (doc._id.substr(0, DESIGN_PREFIX.length) === DESIGN_PREFIX) { return false }
  if (doc.localPurge) { return false }
  if (doc.rosterOwned === true) { return false }
  return true
}

/** Legacy semantics, unchanged: everything but `_design`. */
export function isPushableDocLegacy (doc: any): boolean {
  return !!doc && typeof doc._id === 'string' && doc._id.substr(0, DESIGN_PREFIX.length) !== DESIGN_PREFIX
}
