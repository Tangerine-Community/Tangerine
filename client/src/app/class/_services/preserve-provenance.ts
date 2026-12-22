/**
 * Carries createdBy/collectedAt over an upsert; writers that rebuild the doc keep only _rev.
 * Never overwrites: an explicit incoming value wins, and another user's stamp is kept.
 * Lives here so every writer is covered (the server refuses a changed createdBy stamp).
 */
export async function preserveProvenance (doc: any, db: { get: (id: string) => Promise<any> }): Promise<any> {
  if (!doc || !doc._rev || (doc.createdBy && doc.collectedAt)) { return doc }
  try {
    const prior: any = await db.get(doc._id)
    if (!doc.createdBy && prior.createdBy) { doc.createdBy = prior.createdBy }
    if (!doc.collectedAt && prior.collectedAt) { doc.collectedAt = prior.collectedAt }
  } catch (e) { /* no prior doc; nothing to preserve */ }
  return doc
}
