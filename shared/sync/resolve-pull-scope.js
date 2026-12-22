/**
 * Resolve a user's pull axes from their sync scope: the single definition shared by the sync session and the server-side pull route (the enforcing copy).
 * Pure: the caller supplies `getTrustDoc()` (server-only `user-trust:<id>`, authoritative), `getProfile()` (legacy fallback) and optional `putTrustDoc(d)`.
 * The profile is client-writable, so it is read once and migrated into the trust store, never consulted again (a device could pick its own scope).
 */

// The one place that decides the own-record pull default: off only when upload-only (`syncLevel === '1-way'`), else on (missing config too).
function defaultSyncCreatedByMe (improvedSync) {
  return !improvedSync || improvedSync.syncLevel !== '1-way'
}

/**
 * The one decision of a user's `{ syncScope, syncCreatedByMe }`: every door (issue, admin screen, pull proxy, session) calls this.
 * `getProfile` may return null for a missing profile; `syncCreatedByMe` is always a boolean here.
 */
async function resolveSyncSettings ({ userProfileId, getTrustDoc, getProfile, putTrustDoc, getGroupConfig }) {
  let scope = []
  // Posture-driven default. An explicit per-user value (admin set via setUserSync) still wins over it.
  const improvedSync = getGroupConfig ? await getGroupConfig() : null
  const defaultOwn = defaultSyncCreatedByMe(improvedSync)
  let syncCreatedByMe = defaultOwn
  const trustDoc = await getTrustDoc()
  if (trustDoc && (Array.isArray(trustDoc.syncScope) || typeof trustDoc.syncCreatedByMe === 'boolean')) {
    scope = sanitizeScope(trustDoc.syncScope)
    syncCreatedByMe = typeof trustDoc.syncCreatedByMe === 'boolean' ? trustDoc.syncCreatedByMe : defaultOwn
  } else {
    const profile = await getProfile()
    scope = sanitizeScope(profile && profile.syncScope)
    const profileDecidedOwn = !!profile && typeof profile.syncCreatedByMe === 'boolean'
    syncCreatedByMe = profileDecidedOwn ? profile.syncCreatedByMe : defaultOwn
    // Not until she is approved (audit run-1 #21): a self-registrant's trust doc says 'unconfirmed'
    // and carries no scope, so the profile here is the one SHE pushed. Pinning it now would make her
    // own choice the enforced scope. No trust doc at all is a pre-trust-store user: migrate as before.
    const awaitingApproval = !!trustDoc && trustDoc.syncTrustState !== 'trusted'
    // No profile, nothing to migrate: pinning `[]` would shadow a profile created later under this id.
    if (putTrustDoc && profile && !awaitingApproval) {
      // Pin it, so this is the last time the profile is consulted. Best-effort: a failed write costs
      // one more migration attempt next time, which is the pre-existing behaviour rather than a new
      // exposure, and it must never fail the sync in progress.
      const doc = trustDoc || { _id: `user-trust:${userProfileId}`, type: 'user-trust', userProfileId }
      doc.syncScope = scope
      // - Pin only an explicit decision: `syncCreatedByMe` is three-state and absence lets a group-level change cascade.
      // `syncScope` is still written, even when empty: it marks this user migrated, else the client-writable profile is re-read forever.
      if (profileDecidedOwn) { doc.syncCreatedByMe = syncCreatedByMe }
      doc.scopeMigratedAt = Date.now()
      try {
        await putTrustDoc(doc)
      } catch (e) {
        // Deliberately swallowed. See above.
      }
    }
  }
  if (improvedSync && improvedSync.registrationMode === 'open') {
    return { syncScope: [], syncCreatedByMe, assignedRecords: false, storedScope: scope }
  }
  return { syncScope: scope, syncCreatedByMe }
}

/** The pull axes for a resolved `{ syncScope, syncCreatedByMe, assignedRecords? }`. Pure. */
function pullAxesFromSync (userProfileId, { syncScope, syncCreatedByMe, assignedRecords }) {
  const pullCapable = (syncScope || []).filter(e => isWellFormedScopeEntry(e)
    && (e.direction === 'down' || e.direction === 'both'))
  // Qwerty23 fix: an empty pull scope on a trust-confirmed user is an explicit "upload-only ·
  // +own records" decision, NOT "unconfigured". Flagging it keeps the broad per-form clause out of
  // the selector, which is what leaked other users' records collected at the same location node.
  return {
    deviceSyncLocations: pullCapable.map(e => ({ value: e.path })),
    collectedAtLocations: pullCapable.filter(e => e.collectedAt === true).map(e => ({ value: e.path })),
    syncCreatedByMe,
    createdByUserId: userProfileId,
    pullOwnRecordsOnly: pullCapable.length === 0,
    assignedRecords: assignedRecords !== false
  }
}

async function resolvePullScope (args) {
  return pullAxesFromSync(args.userProfileId, await resolveSyncSettings(args))
}

// Fail CLOSED. Anything that goes wrong resolving scope must leave the user with their own records
// and nothing else, never with the broad clause.
function emptyPullScope (userProfileId) {
  return {
    deviceSyncLocations: [],
    collectedAtLocations: [],
    syncCreatedByMe: false,
    createdByUserId: userProfileId,
    pullOwnRecordsOnly: true
  }
}

/**
 * A scope entry's `path` elements must be `{level, value}` with non-empty strings: anything else collapses the pull clause
 * to a match-all `{ "form.id": <form> }` that pulls other users' records, so the shape is a security invariant.
 */
function isWellFormedScopeEntry (e) {
  return !!e && Array.isArray(e.path) && e.path.length > 0
    && e.path.every(el => !!el && typeof el.level === 'string' && el.level.length > 0
      && typeof el.value === 'string' && el.value.length > 0)
}

/**
 * Keep only well-formed entries. A migrated value is about to become the authoritative one, so a
 * malformed entry must be dropped here rather than reappear later as a clause nobody can account for.
 * Mirrors `sanitizeScope` in routes/device-credential-issue.js.
 */
function sanitizeScope (scope) {
  if (!Array.isArray(scope)) { return [] }
  return scope.filter(isWellFormedScopeEntry)
}

module.exports = { resolveSyncSettings, pullAxesFromSync, resolvePullScope, emptyPullScope, sanitizeScope, isWellFormedScopeEntry, defaultSyncCreatedByMe }
