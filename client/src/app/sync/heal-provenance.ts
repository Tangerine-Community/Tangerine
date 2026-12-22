/**
 * Repairs local records whose `createdBy` diverged from the server's: when a push is refused for
 * that reason, read the server's stamp and adopt it (the local edit is kept).
 * The read is a `readServerDoc` function, not a PouchDB handle: `get()` and `bulkGet()` are refused by the sync proxy.
 */

const IMMUTABLE_STAMP = 'createdBy stamp on an existing record is immutable'

export function isImmutableStampError (error: any): boolean {
  const reason = error && (error.reason || error.message || '')
  return typeof reason === 'string' && reason.indexOf(IMMUTABLE_STAMP) > -1
}

/**
 * @param readServerDoc reads one document by id from the server, or resolves null when it is not
 *   readable (out of scope, absent, offline).
 * @returns the number of local documents corrected.
 */
export async function healImmutableStampErrors (
  errors: Array<any>,
  localDb: any,
  readServerDoc: (id: string) => Promise<any>
): Promise<number> {
  if (!Array.isArray(errors) || !localDb || typeof readServerDoc !== 'function') { return 0 }
  const ids = errors
    .filter(isImmutableStampError)
    .map(error => error && (error.id || error.docId))
    .filter(id => !!id)
  if (ids.length === 0) { return 0 }

  let healed = 0
  for (const id of ids) {
    try {
      const server = await readServerDoc(id)
      // No server stamp means the refusal came from something else, or the record is not readable
      // by this user. Either way there is nothing to adopt.
      if (!server || !server.createdBy) { continue }
      const local: any = await localDb.get(id)
      if (local.createdBy === server.createdBy) { continue }
      await localDb.put({ ...local, createdBy: server.createdBy })
      healed++
      console.log(`Sync repair: adopted the server's createdBy on ${id}.`)
    } catch (e) {
      console.log(`Sync repair: could not repair ${id}: ${e && e.message || e}`)
    }
  }
  return healed
}
