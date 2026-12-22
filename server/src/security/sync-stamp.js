/**
 * Per-user last-sync stamp: one `sync-stamp:<userProfileId>` document per user in the group database.
 * The id sits under the server-owned `sync-stamp:` prefix (security/server-owned-ids.js).
 * Device-grain stamps live in security/sync-transport-readiness.js.
 */

/**
 * The document id for a user's stamp.
 * @param {string} userProfileId the user profile id
 * @returns {string} the document id
 */
function syncStampId (userProfileId) {
  return `sync-stamp:${userProfileId}`
}

/**
 * Record that this user completed a replication. Best-effort: a failed write never fails a sync.
 * The optional location is the user's own, copied verbatim; the digest reads it to place the stamp
 * at a school node. Both location shapes are stored as given.
 * @param {object} args `userProfileId`, `getDoc`, `putDoc`, an optional `location` and an optional `now`
 * @returns {Promise<boolean>} whether a stamp was written
 */
async function writeSyncStamp ({ userProfileId, location, getDoc, putDoc, now = Date.now() }) {
  if (typeof userProfileId !== 'string' || !userProfileId) { return false }
  try {
    const existing = await getDoc()
    const doc = { _id: syncStampId(userProfileId), type: 'sync-stamp', userProfileId, lastSync: now }
    if (location && typeof location === 'object') { doc.location = location }
    if (existing && existing._rev) { doc._rev = existing._rev }
    await putDoc(doc)
    return true
  } catch (e) {
    return false
  }
}

/**
 * Read the stamps for the given users by id. Keyed, never a range scan.
 * @param {object} db the group database handle
 * @param {Array<string>} userProfileIds the users to read
 * @returns {Promise<Map<string, number|null>>} the epoch per user, null when never stamped
 */
async function readSyncStamps (db, userProfileIds) {
  const ids = (Array.isArray(userProfileIds) ? userProfileIds : []).filter(id => typeof id === 'string' && id)
  const stamps = new Map()
  if (!ids.length) { return stamps }
  try {
    const result = await db.allDocs({ keys: ids.map(syncStampId), include_docs: true })
    const byId = new Map()
    for (const row of (result && result.rows) || []) {
      if (row && row.doc) { byId.set(row.doc._id, row.doc) }
    }
    for (const id of ids) {
      const doc = byId.get(syncStampId(id))
      stamps.set(id, doc && typeof doc.lastSync === 'number' ? doc.lastSync : null)
    }
  } catch (e) {
    return new Map()
  }
  return stamps
}

/**
 * The location a user's stamp is placed by: the profile's top-level location when it has one,
 * else the value of the first location question the user answered (a self-registered profile).
 * @param {object} profile the user-profile document
 * @returns {Array|object|undefined} the location, or undefined when the profile has none
 */
function stampLocationOf (profile) {
  const filled = (v) => v && typeof v === 'object' && Object.keys(v).length > 0
  if (!profile) { return undefined }
  if (filled(profile.location)) { return profile.location }
  for (const item of Array.isArray(profile.items) ? profile.items : []) {
    for (const input of Array.isArray(item && item.inputs) ? item.inputs : []) {
      if (input && input.tagName === 'TANGY-LOCATION' && filled(input.value)) { return input.value }
    }
  }
  return undefined
}

module.exports = { syncStampId, writeSyncStamp, readSyncStamps, stampLocationOf }
