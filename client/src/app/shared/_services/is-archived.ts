/**
 * Whether a record is archived: either `archive` (Teach, roster import) or `archived` (editor, Case, exports) hides it.
 * Server twin: `server/src/access-user-ids/index.js` `isArchived`. The `tangy-class` design-doc maps
 * are serialized to PouchDB so they cannot call this and spell the test inline.
 */
export function isArchived(doc: any): boolean {
  return !!doc && !!(doc.archive || doc.archived);
}

/**
 * Archive a record: BOTH flags, so the tablet hides it (`archive`) and the exports, the Coach digest and
 * every reader of `archived` see it too. Writing both is how the move from `archive` to `archived` starts.
 */
export function markArchived(doc: any): void {
  doc.archive = true;
  doc.archived = true;
}

/** Un-archive a record: delete BOTH flags (never write `false` -- two shapes for one state). */
export function clearArchived(doc: any): void {
  delete doc.archive;
  delete doc.archived;
}
