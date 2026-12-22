/**
 * "Does this group use the roster?": a fixed-id O(1) marker stamped on the first class import, so the
 * on-sync reconcile skips groups without roster data. Older groups self-heal with one probe plus a negative cache.
 */

const { getOrNull } = require('../../../util/couch-docs')

const MARKER_ID = 'roster-active'

// Groups this process has confirmed hold no roster data. Consulted only after an O(1) miss on the marker,
// so a group that imports later (which writes the marker) is never shadowed by a stale negative entry.
const knownEmpty = new Set()

/** Stamp the marker active. Upsert — overwrites a stale negative marker from an earlier self-heal. */
async function markRosterActive (db) {
  const existing = await getOrNull(db, MARKER_ID)
  if (existing && existing.active === true) return { outcome: 'unchanged' }
  const rev = existing && existing._rev
  const doc = { _id: MARKER_ID, type: 'roster-active', active: true }
  if (rev) doc._rev = rev
  await db.put(doc)
  knownEmpty.delete(db.name || '') // in case this process had cached it empty
  return { outcome: rev ? 'updated' : 'created' }
}

/**
 * Whether the on-sync reconcile should run for this group. O(1) on the marker; at most one `rosterClass`
 * probe per group per process on a miss.
 *
 * @param {object} db - a group database (must expose `.name` for the negative cache key)
 * @returns {Promise<boolean>}
 */
async function isRosterActive (db) {
  const marker = await getOrNull(db, MARKER_ID)
  if (marker) return marker.active !== false
  // Marker absent. A group already known empty in this process costs nothing more.
  if (knownEmpty.has(db.name || '')) return false
  // Self-heal: one bounded probe. A hit means this group was imported before the marker existed — record
  // it so the next sync is O(1). A miss caches negative in-process (no document written to a bystander group).
  const probe = await db.find({ selector: { rosterClass: true }, limit: 1 })
  const active = ((probe && probe.docs) || []).length > 0
  if (active) {
    try { await markRosterActive(db) } catch (e) { /* a concurrent run won the write; harmless */ }
    return true
  }
  knownEmpty.add(db.name || '')
  return false
}

module.exports = { markRosterActive, isRosterActive, MARKER_ID, _knownEmpty: knownEmpty }
