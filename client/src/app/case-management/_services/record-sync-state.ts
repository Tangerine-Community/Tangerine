/**
 * Whether a response on the tablet matches its uploaded copy: uploaded and not changed since.
 * @param doc a TangyFormResponse
 * @returns `synced` with the upload time, or `unsynced` with `syncedOn: null`
 */
export function recordSyncState(doc: any): { status: 'synced' | 'unsynced', syncedOn: number | null } {
  const modifiedOn = doc.tangerineModifiedOn || doc.lastModified || doc.startUnixtime || 0
  const synced = !!doc.uploadDatetime && doc.uploadDatetime > modifiedOn
  return { status: synced ? 'synced' : 'unsynced', syncedOn: synced ? doc.uploadDatetime : null }
}
