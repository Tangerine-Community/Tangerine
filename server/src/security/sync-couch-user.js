/**
 * The per-user CouchDB account the sync proxy authenticates upstream with. It must be the user's own,
 * not the admin's: `_design/roster-guard` reads `userCtx.roles` for `createdBy-<profileId>` (`security/provenance.js`).
 * Created once and reused; the password lives on the server-only `user-trust:<id>` doc in `{groupId}-devices`.
 */
const { v4: UUID } = require('uuid')
const { syncUserRoles } = require('./provenance.js')
const { isConflict } = require('../util/couch-docs.js')
const { trustDocId } = require('../routes/device-credential-issue-doc-readers.js')

// Deliberately NOT `syncUser-`/`adminUser-`: those prefixes are what `session-expiry.js` sweeps
// hourly, and a name it cannot date is EXPIRED rather than kept. A collision here would delete this
// account every hour.
const PROXY_USER_PREFIX = 'apiSyncUser-'
const SAFE_PROFILE_ID = /^[A-Za-z0-9_.-]{1,180}$/

// The group is in the name, so a profile id copied into a second group gets its own `_users` account.
// A credential under the old `apiSyncUser-<profileId>` name is replaced on that user's next sync.
function syncCouchUserName (groupId, userProfileId) {
  for (const part of [groupId, userProfileId]) {
    if (typeof part !== 'string' || !SAFE_PROFILE_ID.test(part)) {
      throw new Error(`Refusing to build a CouchDB account name from ${JSON.stringify(part)}`)
    }
  }
  return `${PROXY_USER_PREFIX}${groupId}-${userProfileId}`
}

function isProxyCouchUser (name) {
  return typeof name === 'string' && name.startsWith(PROXY_USER_PREFIX)
}

/**
 * Return `{name, password}` for this user's upstream account, creating it on first use.
 * Always persisted (a failed save throws); on a 409 the loser adopts the stored credential and rewrites `_users`.
 * `force`: mint a new password, ignoring the stored one (the proxy's answer to an upstream 401).
 */
async function ensureSyncCouchUser ({ groupId, userProfileId, getTrustDoc, putTrustDoc, putCouchUser, force = false }) {
  const name = syncCouchUserName(groupId, userProfileId)
  const storedPassword = (doc) => {
    const stored = doc && doc.apiSyncCredential
    return stored && stored.name === name && stored.password ? stored.password : null
  }
  const writeCouchUser = (password) => putCouchUser({
    _id: `org.couchdb.user:${name}`,
    name,
    // Same two roles a sync session gets: `sync-<groupId>` is MEMBERSHIP (the group database's
    // `_security` grants it) and `createdBy-<profileId>` is IDENTITY for the write guard.
    roles: syncUserRoles(groupId, userProfileId),
    type: 'user',
    password
  })
  const trustDoc = await getTrustDoc()
  if (!force && storedPassword(trustDoc)) {
    return { name, password: storedPassword(trustDoc) }
  }
  const password = UUID()
  await writeCouchUser(password)
  // A document built here carries the credential and no trust state: no record of trust is unconfirmed.
  const doc = trustDoc || { _id: trustDocId(userProfileId), type: 'user-trust', userProfileId }
  doc.apiSyncCredential = { name, password, createdAt: Date.now() }
  try {
    await putTrustDoc(doc)
  } catch (e) {
    if (!isConflict(e)) throw e
    const winner = storedPassword(await getTrustDoc())
    if (!winner) throw e
    await writeCouchUser(winner)
    return { name, password: winner }
  }
  return { name, password }
}

module.exports = { PROXY_USER_PREFIX, syncCouchUserName, isProxyCouchUser, ensureSyncCouchUser }
