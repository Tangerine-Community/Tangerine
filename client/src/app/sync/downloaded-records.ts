/**
 * The sync screen's "Downloaded" total: pulled records still on this device.
 * Ids live in a non-replicating `_local` doc; the count checks each is still present.
 */
export const DOWNLOADED_IDS_DOC = '_local/downloaded-ids'

// ponytail: one id list per user database; split into pages if a scope ever reaches ~50k records.
export async function recordDownloadedIds (db: any, ids: string[]): Promise<void> {
  if (!ids || !ids.length) { return }
  for (let attempt = 0; attempt < 5; attempt++) {
    let doc: any = { _id: DOWNLOADED_IDS_DOC, ids: [] }
    try { doc = await db.get(DOWNLOADED_IDS_DOC) } catch (e) { if (!e || e.status !== 404) { throw e } }
    const merged = new Set<string>(doc.ids || [])
    const before = merged.size
    for (const id of ids) { if (id) { merged.add(id) } }
    if (merged.size === before) { return }
    try {
      await db.put({ ...doc, ids: [...merged] })
      return
    } catch (e) {
      // Two pulls recording at once: re-read and merge again.
      if (!e || e.status !== 409) { throw e }
    }
  }
}

export async function countDownloaded (db: any): Promise<number> {
  let doc: any
  try { doc = await db.get(DOWNLOADED_IDS_DOC) } catch (e) { if (e && e.status === 404) { return 0 } throw e }
  const ids: string[] = doc.ids || []
  if (!ids.length) { return 0 }
  const result = await db.allDocs({ keys: ids })
  return result.rows.filter((row: any) => row.value && !row.value.deleted).length
}
