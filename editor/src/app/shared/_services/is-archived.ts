/**
 * Archive state of a form response: either `archive` or `archived` hides it, so the editor writes and clears BOTH.
 * Twin of `client/src/app/shared/_services/is-archived.ts` (the editor cannot import client code).
 */
export function isArchived(doc: any): boolean {
  return !!doc && !!(doc.archive || doc.archived);
}

/** Archive a record: BOTH flags. */
export function markArchived(doc: any): void {
  doc.archive = true;
  doc.archived = true;
}

/** Un-archive a record: delete BOTH flags (never write `false` -- two shapes for one state). */
export function clearArchived(doc: any): void {
  delete doc.archive;
  delete doc.archived;
}
