/**
 * The `uploadDatetime` stamp, written BEFORE an upload and rolled back if the upload fails.
 * Stamping after the upload makes device-only revisions that conflict across tablets.
 * An edit clears the stamp (`UserDatabase.put/post`), which queues the record again.
 */
type StampDb = { upsert: (id: string, diff: (doc: any) => any) => Promise<any> }

/**
 * @param failed answers true to roll back every id, or the ids to roll back
 */
export async function uploadWithStamp<T> (db: StampDb, docIds: string[], upload: () => Promise<T>, failed: (result: T) => boolean | string[] | Promise<boolean | string[]> = () => false, now = Date.now()): Promise<T> {
  await Promise.all(docIds.map(id => db.upsert(id, doc => stamp(doc, now))))
  let result: T
  try {
    result = await upload()
  } catch (error) {
    await rollback(db, docIds, now)
    throw error
  }
  const verdict = await failed(result)
  const back = Array.isArray(verdict) ? docIds.filter(id => verdict.includes(id)) : verdict ? docIds : []
  if (back.length) { await rollback(db, back, now) }
  return result
}

// Returning false from an upsert diff writes nothing.
function stamp (doc: any, now: number): any {
  // `_rev` absent: upsert handed us a document that does not exist. Stamping would create it.
  if (!doc || !doc._rev) { return false }
  // NEVER write to a roster-owned document. It is a central record the device holds read-only; a
  // local revision is one the server's roster guard refuses, and CouchDB reports that refusal as a
  // per-document `forbidden` inside a 2xx `_bulk_docs` body, which fails the whole push, for good.
  if (doc.rosterOwned === true) { return false }
  return { ...doc, uploadDatetime: now }
}

function rollback (db: StampDb, docIds: string[], now: number): Promise<any> {
  // Only where OUR stamp is still there: a record edited during the upload has already had its
  // stamp cleared by the edit, and must not be written over.
  return Promise.all(docIds.map(id => db.upsert(id, doc => doc && doc._rev && doc.uploadDatetime === now ? { ...doc, uploadDatetime: '' } : false)))
}
