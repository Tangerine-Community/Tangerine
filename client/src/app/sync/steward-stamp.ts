/**
 * The provenance stamp as pure functions. `doc.location` is the steward's profile location (overwritten
 * every sync); `doc.collectedAt` is where the data came from, chosen on the form (set once, never rewritten).
 * They are different questions and must not be copies of each other.
 */

/** A location map: `{Region: 'TZ54', District: 'TZ540112', School: '12210518'}`. */
export interface LocationMap { [level: string]: string }

/**
 * The location a form asked for, as a map of every ancestor level (same shape as `doc.location`).
 * Returns null, not an empty map, when it asked for none: only "did not ask" may fall back to the steward.
 */
export function formSelectedLocation (doc: any): LocationMap | null {
  if (!doc || !Array.isArray(doc.items)) { return null }
  for (const item of doc.items) {
    for (const input of ((item && item.inputs) || [])) {
      if (!input || input.type !== 'tangy-location') { continue }
      const value = input.value
      if (!Array.isArray(value)) { continue }
      const map: LocationMap = {}
      for (const node of value) {
        if (node && node.level && node.value) { map[node.level] = String(node.value) }
      }
      // An input present but unanswered is not a location. Keep looking: a form may carry more
      // than one, and a later answered one is better evidence than an earlier blank.
      if (Object.keys(map).length) { return map }
    }
  }
  return null
}

/**
 * What `collectedAt` should be for a record: what the form asked for, else the collector's location.
 */
export function collectedAtFor (doc: any, stewardLocation: LocationMap): LocationMap | null {
  const asked = formSelectedLocation(doc)
  if (asked) { return asked }
  return stewardLocation && Object.keys(stewardLocation).length ? { ...stewardLocation } : null
}

/**
 * Whether this document takes the provenance stamp: anything created on this tablet with a `form`,
 * except the profile and a roster-owned record. Not gated on `couchdbSyncSettings` (those are pull settings, not stamp rules).
 */
export function isStampable (doc: any): boolean {
  if (!doc || !doc.form || !doc.form.id) { return false }
  if (doc.form.id === 'user-profile') { return false }
  if (doc.rosterOwned === true) { return false }
  return true
}

/**
 * The stamp for one document, or null when nothing would change.
 * The caller must already have established the record is ours; never restamp another user's record.
 */
export function stampFor (
  doc: any,
  { stewardLocation, userId }: { stewardLocation: LocationMap, userId: string }
): any | null {
  if (!isStampable(doc)) { return null }
  const hasLocation = !!(stewardLocation && Object.keys(stewardLocation).length)
  const next = { ...doc }
  let changed = false

  if (userId && !next.createdBy) { next.createdBy = userId; changed = true }

  // Set once. The steward may move; where the data came from does not.
  if (!next.collectedAt) {
    const collectedAt = collectedAtFor(doc, stewardLocation)
    if (collectedAt) { next.collectedAt = collectedAt; changed = true }
  }

  // Steward-authoritative: the assigned location wins over whatever the document says.
  if (hasLocation && JSON.stringify(next.location || {}) !== JSON.stringify(stewardLocation)) {
    next.location = { ...stewardLocation }
    changed = true
  }

  return changed ? next : null
}
