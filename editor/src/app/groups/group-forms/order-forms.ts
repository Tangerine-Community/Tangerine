/**
 * The freshly re-read forms.json entries, in the dragged order, keeping every key of each (listing copies are stale).
 * Null when the set of forms changed since load; the caller reloads.
 */
export function orderFreshForms(fresh: any[], orderedIds: string[]): any[] | null {
  const byId = new Map((fresh || []).map(f => [f.id, f] as [string, any]));
  if (orderedIds.length !== byId.size || new Set(orderedIds).size !== orderedIds.length) { return null; }
  const out = orderedIds.map(id => byId.get(id));
  return out.every(f => !!f) ? out : null;
}
