/**
 * Direction-aware push filter: a doc is pushed only if its location matches an entry whose
 * direction allows push (`up` or `both`). Empty scope falls back to pushing everything but `_design`.
 * Dormant: improved push is push-all (buildPushFilter in sync-couchdb.service.ts).
 */
import { EntryDirection, SyncScope, SyncScopeEntry, focusedNode, pushEntries } from './sync-scope.types'

const DESIGN_PREFIX = '_design'

/** True if the doc's location matches this entry's focused node. */
function docMatchesEntry(doc: any, entry: SyncScopeEntry): boolean {
  const node = focusedNode(entry)
  return !!doc.location && doc.location[node.level] === node.value
}

/**
 * Build a PouchDB replication `filter(doc)` for push.
 *
 * @param pushableEntries entries whose direction is `up` or `both` (use `pushEntries()`).
 * @param filterByLocation when false, any push-capable entry means "push all non-design docs". Default true.
 * @param createdByUserId when set, docs created by this user are always pushed, even out of scope.
 */
export function getPushFilter(
  pushableEntries: SyncScopeEntry[],
  filterByLocation = true,
  createdByUserId?: string
): (doc: any) => boolean {
  return function (doc: any): boolean {
    if (typeof doc._id === 'string' && doc._id.substr(0, 7) === DESIGN_PREFIX) {
      return false
    }
    // Own-record push authorization: I can always push what I created, regardless of scope.
    if (createdByUserId && doc.createdBy === createdByUserId) {
      return true
    }
    // Legacy / no-scope: behave exactly like the old filter — push everything.
    if (!pushableEntries || pushableEntries.length === 0) {
      return true
    }
    if (!filterByLocation) {
      return true
    }
    // Docs with no location are pushed (profile/config-type docs are location-agnostic).
    if (!doc.location) {
      return true
    }
    return pushableEntries.some(entry => docMatchesEntry(doc, entry))
  }
}

/** Convenience: build the push filter straight from a full scope. */
export function getPushFilterForScope(scope: SyncScope, filterByLocation = true) {
  return getPushFilter(pushEntries(scope), filterByLocation)
}

/** Re-export so callers can build push scope without a second import. */
export { EntryDirection }
