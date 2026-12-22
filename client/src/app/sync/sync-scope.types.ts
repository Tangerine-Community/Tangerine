/**
 * Sync scope model: an array of entries, each pairing a location node with a direction.
 * The device syncs the union of its authorized users' scopes; `toDeviceSyncLocations()` maps back to the legacy pull shape.
 */

/** A single location node in the graph, e.g. { level: 'county', value: 'county-3' }. */
export interface LocationNode {
  level: string
  value: string
}

/** Which way data flows for a given location entry. */
export enum EntryDirection {
  /** Upload only — records made here go up, nothing comes down (legacy SP1 behavior). */
  Up = 'up',
  /**
   * Legacy value, not an option: a device always uploads, so treat it as `Both`.
   * Still accepted on read and pull-capable in `resolvePullScope`.
   */
  Down = 'down',
  /** Full two-way replication for this location. */
  Both = 'both'
}

/** One assignment entry: a location + the direction that applies to it. */
export interface SyncScopeEntry {
  /**
   * The path from root to the focused node. As with legacy LocationConfig, the LAST node
   * is the focused sync point; ancestors provide context for the graph binding.
   */
  path: LocationNode[]
  direction: EntryDirection
}

/** A user's full scope: many entries, potentially with mixed directions. */
export type SyncScope = SyncScopeEntry[]

/** The focused (deepest) node of an entry — the actual filter point. */
export function focusedNode(entry: SyncScopeEntry): LocationNode {
  return entry.path[entry.path.length - 1]
}

/** Entries whose direction allows PULL (down or both). */
export function pullEntries(scope: SyncScope): SyncScopeEntry[] {
  return scope.filter(e => e.direction === EntryDirection.Down || e.direction === EntryDirection.Both)
}

/** Entries whose direction allows PUSH (up or both). */
export function pushEntries(scope: SyncScope): SyncScopeEntry[] {
  return scope.filter(e => e.direction === EntryDirection.Up || e.direction === EntryDirection.Both)
}

/**
 * Merge the scopes of all users authorized on a device into one union scope.
 * When the same focused node appears with different directions, the MORE permissive
 * direction wins (both > up|down; up+down = both), so the device can serve every user.
 */
export function unionScopes(scopes: SyncScope[]): SyncScope {
  const byNode = new Map<string, SyncScopeEntry>()
  for (const scope of scopes) {
    for (const entry of scope) {
      const node = focusedNode(entry)
      const key = `${node.level}:${node.value}`
      const existing = byNode.get(key)
      if (!existing) {
        byNode.set(key, { ...entry })
      } else if (existing.direction !== entry.direction) {
        existing.direction = EntryDirection.Both
      }
    }
  }
  return [...byNode.values()]
}

/**
 * Map scope entries back to the legacy `LocationConfig`-shaped array consumed by the
 * existing pull selector (`getPullSelector`). Only PULL-capable entries are included so
 * download-only and two-way locations pull, while upload-only ones do not.
 */
export function toDeviceSyncLocations(scope: SyncScope): Array<{ value: LocationNode[] }> {
  return pullEntries(scope).map(entry => ({ value: entry.path }))
}
