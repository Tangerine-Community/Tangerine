/**
 * Per-user credential issuer and refresh; trust is read only from the server-only `user-trust:<userProfileId>` store.
 * Precedence: stored admin state, migrated legacy profile trust, then the entry-door hint.
 * The default is 'unconfirmed', never 'trusted': an omitted hint must not grant download.
 */
const PouchDB = require('pouchdb')
const { couchUrl } = require('../util/couch-url.js')
const log = require('tangy-log').log
const { issueDeviceCredential, refreshDeviceAccessToken, verifyDeviceRefreshToken, credentialIsForGroup } = require('../device-credential')
const { createServerOnlyGroupDatabase } = require('../create-group-database.js')
// Only a 404 means missing; any other failure, read or write, is `unavailable` -> 503 (util/couch-docs.js).
const { mutateDoc, isNotFound, getOrNull, unavailable, isUnavailable, sentUnavailable } = require('../util/couch-docs.js')
// Called through the module object, not destructured, so a spec can observe the request.
const reconcileOnSync = require('../reconcile-on-sync')
const { readUserProfiles: readUserProfilesFrom } = require('../util/read-user-profiles.js')
// Finding 100: one definition of a well-formed scope entry, shared with the pull-scope resolver so
// the admin WRITE path and the enforcement READ path cannot disagree on the shape.
const { isWellFormedScopeEntry, defaultSyncCreatedByMe, resolveSyncSettings } = require('../../../shared/sync/resolve-pull-scope.js')
// D71 cross-device central login: consented self-service account provisioning + offer state. These
// are read/write helpers on the SERVER-ONLY `{groupId}-accounts` store (never syncs to a tablet);
// importing them here does NOT touch the SP2 module (see the do-not-touch rule).
const { provisionConsentedAccount, recordAccountOptOut, readAccountConsentState, verifyAccountPassword, changeAccountPassword, normalizeUsername } = require('./group-accounts.js')
const { isServerOwnedId } = require('../security/server-owned-ids.js')
const { effectivePasswordPolicyForGroup } = require('../password-policy.js')

function devicesDb (groupId) {
  return new PouchDB(couchUrl(`${groupId}-devices`))
}

// The group's MAIN data DB (holds the synced user-profile docs). Read-only use here: D66 login reads
// the bound profile so the second device can ADOPT it rather than mint a duplicate.
function groupDb (groupId) {
  return new PouchDB(couchUrl(`${groupId}`))
}

// Ensure the server-only devices/trust store exists with `_admin`-only `_security` before the first
// sensitive write, so only the server superuser connection can reach it. Idempotent; warns rather than throws.
async function ensureDevicesDb (groupId) {
  try {
    await createServerOnlyGroupDatabase(groupId, '-devices')
  } catch (e) {
    log.warn(`ensureDevicesDb(${groupId}) could not pin _security: ${e.message || e}`)
  }
}

// Restrictiveness order for reconciling trust across CONFLICT branches (higher wins). Used only when
// the winning revision has NO defined trust — the client-shadow case (see readLegacyProfileTrust).
const TRUST_PRECEDENCE = { blocked: 4, locked: 3, trusted: 2, unconfirmed: 1 }

function groupsMetaDb () {
  return new PouchDB(couchUrl(`groups`))
}

/**
 * The group's improved-sync config, read from `config.improvedSync` on the group metadata doc.
 * null means no settings saved (open); any other read failure throws, so a busy CouchDB cannot open a closed group.
 */
async function readImprovedSyncConfig (groupId) {
  const g = await getOrNull(groupsMetaDb(), groupId)
  return (g && g.config && g.config.improvedSync) || null
}

/**
 * Decide the entry-door trust hint from the code the device presented plus the group's config; the
 * server decides trust, never the client. Returns `{ hint }`, or `{ reject:true }` when closed mode needs a valid code.
 */
/** True when a reusable entry code is configured AND the presented code matches it (case-insensitive). */
function entryCodeMatches (improvedConfig, entryCode) {
  if (!improvedConfig) { return false }
  const reusable = improvedConfig.reusableEntryCode !== false
  const configuredCode = String(improvedConfig.entryCode || '').trim()
  const presented = String(entryCode || '').trim()
  return !!(reusable && configuredCode && presented &&
    presented.toUpperCase() === configuredCode.toUpperCase())
}

/**
 * A configured reusable entry code is required: a wrong or absent code is refused regardless of the
 * open/closed toggle. Validation is always against the live configured value.
 */
function isCodeRequired (improvedConfig) {
  if (!improvedConfig) { return false }
  const reusable = improvedConfig.reusableEntryCode !== false
  const configuredCode = String(improvedConfig.entryCode || '').trim()
  // Closed registration requires a code whether or not one is configured; the wizard reads this value
  // to decide whether to offer an "I don't have a code" way past the screen.
  if (improvedConfig.registrationMode === 'closed') { return true }
  if (improvedConfig.registrationMode === 'open') { return false }
  return !!(reusable && configuredCode)
}

function resolveEntryDoorHint (improvedConfig, entryCode) {
  if (!improvedConfig) { return { hint: 'unconfirmed' } }
  // A valid group entry code admits only: it lands 'unconfirmed' (upload-only until an admin activates).
  // A group code is a shared secret; trust comes only from a personal code handled in `issue()`.
  // `defaultTrust` can quarantine, never elevate.
  if (entryCodeMatches(improvedConfig, entryCode)) {
    return { hint: 'unconfirmed' }
  }
  // A code is required but not validly presented → registration refused (the lock is on, or the
  // mode is closed).
  if (isCodeRequired(improvedConfig)) {
    return { reject: true }
  }
  // Open, no code configured → code-less lands pending for admin activation.
  return { hint: 'unconfirmed' }
}

// Per-user trust store (server-only): one `user-trust:<userProfileId>` doc per user in `{groupId}-devices`,
// never replicated. The profile-stamped trust field is legacy: read once for migration, never written
// or authoritative (a client push could shadow it).

// Fetching is here; INTERPRETING is in `device-credential-issue-doc-readers.js`, so a caller that
// already holds the document — the device listing opens this whole database with one `allDocs` — can
// read it without fetching it again per user.
const {
  trustDocId, trustDocOwner, TRUST_DOC_PREFIX, sanitizeScope, userTrustFromDoc, userSyncFromDoc, TRUST_STATES, lockoutSignal, applyTrustState
} = require('./device-credential-issue-doc-readers')

/** The authoritative trust for a user, or null when none is on record yet. Throws 503 `trust_lookup_failed` when the store cannot be read. */
async function readUserTrust (groupId, userProfileId) {
  try {
    return userTrustFromDoc(await devicesDb(groupId).get(trustDocId(userProfileId)))
  } catch (e) {
    if (isNotFound(e)) { return null }
    throw unavailable('trust_lookup_failed', e)
  }
}

/** `writeUserTrust` that refuses to report a save that did not land: throws 503 `trust_write_failed`. */
async function saveUserTrust (groupId, userProfileId, state, options) {
  const stored = await writeUserTrust(groupId, userProfileId, state, options)
  if (!stored) { throw unavailable('trust_write_failed', `${userProfileId} in ${groupId}`) }
  return stored
}

/**
 * Change this user's server-only trust doc (four writers share it, each owning its own fields).
 * `mutateDoc` re-applies `change` on a 409, so `change` may run more than once. Returns true when
 * saved; a save that did not land throws 503 `trust_write_failed`.
 */
async function changeTrustDoc (groupId, userProfileId, what, change) {
  await ensureDevicesDb(groupId)
  try {
    await mutateDoc(devicesDb(groupId), trustDocId(userProfileId), change, {
      seed: () => ({ type: 'user-trust', userProfileId })
    })
    return true
  } catch (e) {
    throw unavailable('trust_write_failed', `${what} ${userProfileId} (${groupId}): ${e.message || e}`)
  }
}

/**
 * Upsert the authoritative trust into the server-only store. Throws 503 when the save does not land.
 * `keepShutOut`: the claim and admission doors pass it so a lock or block found inside the write is never
 * overwritten with `trusted`; admin setUserTrust leaves it off (an unlock must win). Returns the state stored.
 */
async function writeUserTrust (groupId, userProfileId, state, { keepShutOut = false } = {}) {
  if (!TRUST_STATES.includes(state)) { return }
  let previous
  let stored
  await changeTrustDoc(groupId, userProfileId, 'user-trust', d => {
    previous = d.syncTrustState
    if (keepShutOut && (previous === 'locked' || previous === 'blocked')) { stored = previous; return }
    stored = state
    applyTrustState(d, state)
  })
  if (stored !== state) { return stored }
  // A new state changes delivery (only `trusted` profiles are listed in `accessUserIds`), so the
  // reconcile request lives in this one trust writer. Debounced per group; an unchanged state asks for nothing.
  if (previous !== state) reconcileOnSync.onSyncSession(groupId)
  return stored
}

/**
 * The group's trust store as sets of profile ids: `trusted`, `blocked`, `stated` (any recorded state).
 * Throws when it cannot read, so `reconcileAll` skips trust steps; a missing devices database means nobody trusted.
 */
async function readUserTrustSets (groupId) {
  const sets = { trusted: new Set(), blocked: new Set(), stated: new Set() }
  let result
  try {
    result = await devicesDb(groupId).allDocs({ include_docs: true, startkey: TRUST_DOC_PREFIX, endkey: `${TRUST_DOC_PREFIX}\ufff0` })
  } catch (e) {
    if (isNotFound(e)) { return sets }
    throw e
  }
  for (const row of (result.rows || [])) {
    const doc = row.doc
    if (!doc || !String(doc._id).startsWith(TRUST_DOC_PREFIX)) { continue }
    const state = userTrustFromDoc(doc)
    if (!state) { continue }
    const id = doc.userProfileId || String(doc._id).slice(TRUST_DOC_PREFIX.length)
    sets.stated.add(id)
    if (state === 'trusted') { sets.trusted.add(id) }
    if (state === 'blocked') { sets.blocked.add(id) }
  }
  return sets
}

/**
 * Trust stamped on a user-profile doc, for the rc-5 backfill only (no runtime path calls it). Reconciled
 * across conflict branches (winner first, else most restrictive). Never writes. Returns the trust string or null.
 */
async function readLegacyProfileTrust (groupId, userProfileId) {
  const gdb = groupDb(groupId)
  let profile = null
  let conflictRevs = []
  try {
    profile = await gdb.get(userProfileId, { conflicts: true })
    conflictRevs = (profile && profile._conflicts) || []
  } catch (e) {
    if (isNotFound(e)) { return null }
    throw unavailable('trust_lookup_failed', e)
  }
  if (!profile.form || profile.form.id !== 'user-profile') { return null }
  if (TRUST_STATES.includes(profile.syncTrustState)) { return profile.syncTrustState }
  const found = []
  for (const rev of conflictRevs) {
    try {
      const c = await gdb.get(userProfileId, { rev })
      if (TRUST_STATES.includes(c.syncTrustState)) { found.push(c.syncTrustState) }
    } catch (e) { /* unreadable branch — skip */ }
  }
  if (!found.length) { return null }
  found.sort((a, b) => TRUST_PRECEDENCE[b] - TRUST_PRECEDENCE[a])
  return found[0]
}

/**
 * Resolve the user's trust from the server-only store; with none on record, `resolveEntryDoorHint`
 * decides and the hint is persisted. Returns `{ trustState, preexisting }` or `{ reject:true }`.
 */
async function resolveUserTrust (groupId, userProfileId, improvedConfig, entryCode) {
  // `preexisting` marks trust this user already had (re-issue must prove the device is hers), as opposed
  // to trust this request grants. See `issue()`.
  // 1. Authoritative store — client-proof.
  const stored = await readUserTrust(groupId, userProfileId)
  if (stored) { return { trustState: stored, preexisting: true } }
  // 2. No trust on record → the entry door decides (new registration).
  const door = resolveEntryDoorHint(improvedConfig, entryCode)
  if (door.reject) { return { reject: true } }
  await saveUserTrust(groupId, userProfileId, door.hint)
  return { trustState: door.hint, preexisting: false }
}

// Claim-by-field (Door C) is single-use by default (the field can be guessable): the first claim burns
// it until an admin re-opens re-use. The consumed flag lives on the server-only `user-trust:<id>` doc, never
// the profile. A group may set `registrationClaimMultiUse` to opt out.

/** Does this device already record a binding for this user? Weak (inventory only); not an authenticator. */
/** Proof of the holding device is a valid refresh token for this device and profile; `authorizedUsers` proves nothing. */
async function holdsRenewalProof (refreshToken, deviceId, userProfileId, groupId) {
  if (typeof refreshToken !== 'string' || refreshToken.length === 0) { return false }
  const payload = verifyDeviceRefreshToken(refreshToken)
  if (!(payload && payload.deviceId === deviceId && payload.userProfileId === userProfileId)) { return false }
  // The proof must come from THIS group: one secret signs for every group, so a refresh token minted
  // in another group used to prove "her device" here too.
  return credentialIsForGroup(payload, groupId, (id) => devicesDb(groupId).get(id))
}

/**
 * One latch for both doors (B and C): has this profile already registered? Either door spending it closes the other.
 * The stored key keeps its historical name (`claimFieldConsumed`) but now means "registered".
 * Re-opened only by an admin: re-minting a token, or `claim-reuse`.
 */
async function readClaimConsumed (groupId, userProfileId) {
  try {
    const d = await devicesDb(groupId).get(trustDocId(userProfileId))
    if (d.claimFieldConsumed === true) { return true }
    // Teachers registered through Door B before the latch existed have a spent token and no latch; reading
    // only the latch would re-open the field door for them. A revoked token also lands here (the safe direction).
    if (d.registrationToken && d.registrationTokenActive === false) { return true }
    return false
  } catch (e) {
    // No trust document: nobody registered this profile yet. Any other failure must not read "unspent".
    if (isNotFound(e)) { return false }
    throw unavailable('trust_lookup_failed', e)
  }
}

async function writeClaimConsumed (groupId, userProfileId, consumed) {
  return changeTrustDoc(groupId, userProfileId, 'claim-consumed', d => {
    d.claimFieldConsumed = consumed === true
    d.updatedAt = Date.now()
  })
}

// Idempotent claims: the tablet sends one random `idempotencyKey` per claim; the server spends the code
// last, in one write recording who spent it. The same device and key inside the window gets the credential
// again; anyone else is refused.
const CLAIM_RETRY_WINDOW_MS = 24 * 60 * 60 * 1000
const SPENT_ELSEWHERE = new Error('claim already spent by another device')

/** A usable key: a non-empty string of sane length. Anything else is "no key". */
function cleanIdempotencyKey (k) {
  return typeof k === 'string' && k.length > 0 && k.length <= 200 ? k : null
}

/** Who spent this profile's claim, or null. Throws 503 `trust_lookup_failed` when the store cannot be read. */
async function readClaimSpend (groupId, userProfileId) {
  try {
    const d = await devicesDb(groupId).get(trustDocId(userProfileId))
    return d.claimConsumedBy || null
  } catch (e) {
    if (isNotFound(e)) { return null }
    throw unavailable('trust_lookup_failed', e)
  }
}

/** Is this request a retry of the SAME device's own spend, with the same key, inside the window? */
function isOwnRecentSpend (spend, deviceId, idempotencyKey, now = Date.now()) {
  return !!(spend && idempotencyKey && spend.deviceId === deviceId && spend.idempotencyKey === idempotencyKey &&
    typeof spend.at === 'number' && now - spend.at < CLAIM_RETRY_WINDOW_MS)
}

/**
 * Spend a claim in one write (retire the token and/or set the latch, record who spent it).
 * Returns 'spent' or 'spent_elsewhere' (another device won the race); throws 503 `trust_write_failed`, leaving the code live.
 */
async function spendClaim (groupId, userProfileId, { token, latch }, { deviceId, idempotencyKey }) {
  await ensureDevicesDb(groupId)
  try {
    return await mutateDoc(devicesDb(groupId), trustDocId(userProfileId), d => {
      const spent = (token && d.registrationTokenActive === false) || (latch && d.claimFieldConsumed === true)
      // Thrown, not returned: mutateDoc saves whatever `change` returns, and there is nothing to save.
      if (spent && !isOwnRecentSpend(d.claimConsumedBy, deviceId, idempotencyKey)) { throw SPENT_ELSEWHERE }
      const now = Date.now()
      if (token) { d.registrationTokenActive = false; d.tokenUpdatedAt = now }
      if (latch) { d.claimFieldConsumed = true }
      d.claimConsumedBy = { deviceId, idempotencyKey: idempotencyKey || null, at: now }
      d.updatedAt = now
      return 'spent'
    }, { seed: () => ({ type: 'user-trust', userProfileId }) })
  } catch (e) {
    if (e === SPENT_ELSEWHERE) { return 'spent_elsewhere' }
    throw unavailable('trust_write_failed', `claim spend for ${userProfileId} in ${groupId}: ${e.message || e}`)
  }
}

// Door-B registration-token store: the personal QR token is auth material, so it lives only on the
// server-only `user-trust:<userProfileId>` doc. Profile fields are legacy: read once to migrate, then
// stripped from the profile.

/**
 * The stored Door-B token record for a user, or null when none is minted. An unreadable store throws
 * 503 `trust_lookup_failed`: read as null, a user-block reported `code: none` and left a live QR live.
 */
async function readUserToken (groupId, userProfileId) {
  let d
  try { d = await getOrNull(devicesDb(groupId), trustDocId(userProfileId)) } catch (e) { throw unavailable('trust_lookup_failed', e) }
  if (!d || !d.registrationToken) { return null }
  return {
    token: String(d.registrationToken).trim(),
    active: d.registrationTokenActive !== false,
    reusable: d.registrationTokenReusable === true,
    revoked: d.registrationTokenRevoked === true
  }
}

/** Upsert Door-B token fields into the server-only store (merges the given keys). Throws 503 when not saved. */
async function writeUserToken (groupId, userProfileId, patch) {
  return changeTrustDoc(groupId, userProfileId, 'user-token', d => {
    if (Object.prototype.hasOwnProperty.call(patch, 'token')) { d.registrationToken = patch.token }
    if (Object.prototype.hasOwnProperty.call(patch, 'active')) { d.registrationTokenActive = patch.active }
    if (Object.prototype.hasOwnProperty.call(patch, 'reusable')) { d.registrationTokenReusable = patch.reusable }
    if (Object.prototype.hasOwnProperty.call(patch, 'revoked')) { d.registrationTokenRevoked = patch.revoked }
    // Activating a token re-opens her registration latch, here so every path that hands out a live code
    // re-opens the same way (else a lost-device recovery QR is refused). Deactivating never clears it.
    if (patch.active === true) { d.claimFieldConsumed = false }
    d.tokenUpdatedAt = Date.now()
  })
}

/**
 * One-time migration: adopt a token still stamped on the group-DB profile into the server-only store
 * and STRIP the fields off the profile so it stops replicating to clients. Returns the migrated
 * record `{ token, active, reusable, revoked }` or null when the profile carries no token.
 */
async function migrateLegacyProfileToken (groupId, userProfileId) {
  const gdb = groupDb(groupId)
  let p
  // Only a missing profile is "no legacy token"; an unreadable one is not a token-less one.
  try { p = await getOrNull(gdb, userProfileId) } catch (e) { throw unavailable('profile_lookup_failed', e) }
  if (!p || !p.registrationToken) { return null }
  const rec = {
    token: String(p.registrationToken).trim(),
    active: p.registrationTokenActive !== false,
    reusable: p.registrationTokenReusable === true,
    revoked: p.registrationTokenRevoked === true
  }
  await writeUserToken(groupId, userProfileId, rec)
  try {
    delete p.registrationToken
    delete p.registrationTokenActive
    delete p.registrationTokenReusable
    delete p.registrationTokenRevoked
    await gdb.put(p)
  } catch (e) { log.warn(`Could not strip legacy token off profile ${userProfileId} (${groupId}): ${e.message || e}`) }
  return rec
}

/** Resolve a Door-B token to `{ userProfileId, active, reusable, revoked }` via the server-only store, or null. */
/** Every `user-profile` doc in the group, off the doc-carrying `userProfiles` view (see `util/read-user-profiles.js`). */
async function readUserProfiles (groupId) {
  return readUserProfilesFrom(groupDb(groupId), groupId)
}

/**
 * A once-per-request reader for the profile set, so one claim never reads every profile twice.
 */
function profileReader (groupId) {
  let pending = null
  return () => (pending || (pending = readUserProfiles(groupId)))
}

/**
 * Has an administrator minted a personal code for this profile? A spent code still counts.
 * Reads one document per candidate profile (matching the typed value), never a scan.
 */
async function profileHasMintedCode (groupId, profile) {
  if (!profile || !profile._id) { return false }
  // Finding 124: the profile's own `registrationToken` is NOT consulted. Trust and minted auth material
  // are read ONLY from the server-only store; a code on the client-writable profile is one a self-
  // registered user can plant. Genuine legacy tokens are moved into the store by `backfillLegacyTokens`.
  try {
    const d = await devicesDb(groupId).get(trustDocId(profile._id))
    return !!String((d && d.registrationToken) || '').trim()
  } catch (e) {
    // A missing trust document means nobody has minted anything for this user yet. Any OTHER read
    // failure stops the claim with 503: neither "minted" (a trusted credential) nor "not minted" (a
    // wrong guess counted against an honest teacher) is known.
    if (isNotFound(e)) { return false }
    throw unavailable('trust_lookup_failed', e)
  }
}

/** The owner shape a trust document describes. One place, so the view and the fallback cannot drift. */
function ownerFromTrustDoc (d) {
  if (!d) { return null }
  return {
    userProfileId: trustDocOwner(d),
    active: d.registrationTokenActive !== false,
    reusable: d.registrationTokenReusable === true,
    revoked: d.registrationTokenRevoked === true
  }
}

/**
 * Who does this token belong to, according to the server-only store? Keyed view first; the full scan
 * is only the 404 fallback (views are not pushed on deploy, so without it QR claims answer `invalid`).
 */
async function ownerFromTokenStore (groupId, t) {
  const db = devicesDb(groupId)
  try {
    const res = await db.query('userTrustByToken', { key: t })
    const row = (res.rows || [])[0]
    return row ? ownerFromTrustDoc(row.value) : null
  } catch (e) {
    if (!e || (e.status !== 404 && e.name !== 'not_found')) { throw e }
    log.warn(`userTrustByToken view missing on ${groupId}-devices -- falling back to the slow scan. Run scripts/push-all-groups-views.js.`)
    const result = await db.allDocs({ include_docs: true })
    for (const row of (result.rows || [])) {
      const d = row.doc
      if (d && d.type === 'user-trust' && String(d.registrationToken || '').trim() === t) {
        return ownerFromTrustDoc(d)
      }
    }
    return null
  }
}

/**
 * Move every legacy profile `registrationToken` in a group into the server-only store and strip it from the
 * profile (the claim path has no lazy fallback). Idempotent. Returns `{ migrated, failed }`.
 */
async function backfillLegacyTokens (groupId) {
  const profiles = await readUserProfiles(groupId)
  let migrated = 0
  let failed = 0
  for (const p of profiles) {
    if (!p || !String(p.registrationToken || '').trim()) { continue }
    try {
      await migrateLegacyProfileToken(groupId, p._id)
      migrated++
    } catch (e) {
      failed++
      log.warn(`backfillLegacyTokens: ${groupId}/${p._id}: ${e.message || e}`)
    }
  }
  return { migrated, failed }
}

async function resolveTokenOwner (groupId, token) {
  const t = String(token || '').trim()
  if (!t) { return null }
  // The server-only store is the sole authority (one keyed `userTrustByToken` lookup). Never read a token
  // off the client-writable profile: a self-registered user could plant one. Old tokens move via `backfillLegacyTokens`.
  try {
    const owner = await ownerFromTokenStore(groupId, t)
    if (owner) { return owner }
  } catch (e) {
    // Not "no such token": an outage would otherwise count a correct code as a wrong guess.
    throw unavailable('claim_lookup_failed', e)
  }
  return null
}

// Per-user sync-scope store: `syncScope` and `syncCreatedByMe` are admin-authored, so they live on the
// server-only `user-trust:<userProfileId>` doc (a client push of the profile could shadow them).
// Profile fields are legacy: read once to migrate; the client uses the scope the server delivers at issue.

// Scope entries with malformed path elements are dropped: they become match-all pull clauses downstream.
/** The stored admin scope for a user, or null; throws 503 `trust_lookup_failed` when unreadable. */
async function readUserSync (groupId, userProfileId) {
  try {
    return userSyncFromDoc(await devicesDb(groupId).get(trustDocId(userProfileId)))
  } catch (e) {
    if (isNotFound(e)) { return null }
    throw unavailable('trust_lookup_failed', e)
  }
}

/** Upsert the admin scope into the server-only store (shares the trust doc). Throws 503 when not saved. */
async function writeUserSync (groupId, userProfileId, syncScope, syncCreatedByMe) {
  await changeTrustDoc(groupId, userProfileId, 'user-sync', d => {
    d.syncScope = sanitizeScope(syncScope)
    // Only an explicit boolean is written; absence means "follow the group posture" at read time.
    // Never coerce with `!== false`: it pins ON and a later upload-only posture could not take effect.
    if (typeof syncCreatedByMe === 'boolean') { d.syncCreatedByMe = syncCreatedByMe }
    d.scopeUpdatedAt = Date.now()
  })
}

// One page of trust documents per round trip (paged so a large group never reads everything at once).
const TRUST_RESET_PAGE = 500

/**
 * Clear every per-user sync override so group settings govern everybody. Leaves `accessUserIds` and trust alone.
 * `syncScope` is emptied, not deleted (absence would fall back to the client-writable profile); `syncCreatedByMe` is deleted.
 * Functional: devices re-onboard (full re-download). Returns users reset; throws on failure (idempotent, safe to re-run).
 */
async function clearAllUserSyncSettings (groupId, { dryRun = false } = {}) {
  await ensureDevicesDb(groupId)
  const db = devicesDb(groupId)
  // What the group posture would give a user who decides nothing. It is what every cleared override
  // falls back to, so it is also what says whether clearing one CHANGES anything for that user.
  const defaultOwn = defaultSyncCreatedByMe(await readImprovedSyncConfig(groupId))
  let startkey = TRUST_DOC_PREFIX
  let reset = 0
  let resyncing = 0
  let reonboarding = 0
  // A cursor that stops advancing re-reads the same page forever. The `last === startkey` check below
  // catches only the degenerate case, so this is the backstop: against a real CouchDB an unbounded
  // loop is a request storm, not a hung test. 2000 pages is 1,000,000 users — far past any real group.
  for (let page_no = 0; page_no < 2000; page_no++) {
    const page = await db.allDocs({ include_docs: true, startkey, endkey: `${TRUST_DOC_PREFIX}\ufff0`, limit: TRUST_RESET_PAGE })
    const rows = page && page.rows ? page.rows : []
    if (rows.length === 0) { break }
    // Only documents that actually carry an override. A user already at the group default is left
    // untouched, so pressing the button twice writes nothing the second time and no device sees a
    // spurious scope change.
    const hasOverride = d => !!d && (
      (Array.isArray(d.syncScope) && d.syncScope.length > 0) ||
      typeof d.syncCreatedByMe === 'boolean'
    )
    const changed = rows.map(row => row.doc).filter(hasOverride)
    for (const d of changed) {
      // Count the blast radius before altering the document: a user whose override already agrees with the
      // group posture gets no re-download, so she is not counted.
      const scopeGoes = Array.isArray(d.syncScope) && d.syncScope.length > 0
      const ownFlagChanges = typeof d.syncCreatedByMe === 'boolean' && d.syncCreatedByMe !== defaultOwn
      // Only `deviceSyncLocations` moving is what a device reads as a scope change, and only that
      // makes it destroy and rebuild its local database.
      if (scopeGoes) { reonboarding++ }
      // Either one changes the pull selector, and the replication checkpoint is an md5 over the
      // selector -- so either one restarts the pull from sequence 0.
      if (scopeGoes || ownFlagChanges) { resyncing++ }
      if (dryRun) { continue }
      d.syncScope = []
      delete d.syncCreatedByMe
      d.scopeResetAt = Date.now()
    }
    if (dryRun) {
      reset += changed.length
    } else if (changed.length > 0) {
      // `bulkDocs` does not throw on a per-document failure: a conflict arrives as `{id, error}` in the
      // result array, so count outcomes, not documents sent.
      const outcomes = await db.bulkDocs(changed)
      const rows = Array.isArray(outcomes) ? outcomes : []
      const failed = rows.filter(row => row && row.error)
      reset += rows.length - failed.length
      if (failed.length > 0 || rows.length !== changed.length) {
        throw new Error(`Could not reset ${failed.length || changed.length} of ${changed.length} user sync settings in ${groupId}` +
          ` (first: ${(failed[0] && failed[0].error) || 'no outcome returned'}). ${reset} were reset; run it again to finish.`)
      }
    }
    if (rows.length < TRUST_RESET_PAGE) { break }
    const last = rows[rows.length - 1].id
    if (!last || last === startkey) { break }
    startkey = `${last}\u0000`
  }
  if (!dryRun) {
    log.info(`Reset per-user sync settings for ${reset} user(s) in ${groupId}` +
      ` (${resyncing} will re-sync, ${reonboarding} will rebuild their local database).`)
  }
  return { reset, resyncing, reonboarding }
}

/** LEGACY read for one-time migration ONLY: the scope previously stamped on the group-DB profile. */
async function readLegacyProfileScope (groupId, userProfileId) {
  try {
    const p = await groupDb(groupId).get(userProfileId)
    const has = Array.isArray(p.syncScope) || typeof p.syncCreatedByMe === 'boolean'
    if (!has) { return null }
    // Undefined when the legacy profile does not decide it, same rule as `userSyncFromDoc`. This value
    // is about to be PINNED into the server-only store, so an invented ON here is an invented ON for
    // the life of the user.
    return {
      syncScope: sanitizeScope(p.syncScope),
      syncCreatedByMe: typeof p.syncCreatedByMe === 'boolean' ? p.syncCreatedByMe : undefined
    }
  } catch (e) { return null }
}

/**
 * Resolve the user's effective admin scope from the server-only store, migrating a legacy profile scope
 * once (rules in shared `resolveSyncSettings`; every door asks here). Returns `{ syncScope, syncCreatedByMe }`. A self-registration's request-body `syncScope` is never
 * adopted: the pull scope is admin-authored, so a self-registrant is own-records-only until an admin sets one.
 */
async function resolveUserSync (groupId, userProfileId, { pin = true } = {}) {
  const read = async (db, id, what) => {
    try { return await db.get(id) } catch (e) {
      if (isNotFound(e)) { return null }
      throw unavailable(what, e)
    }
  }
  return resolveSyncSettings({
    userProfileId,
    getTrustDoc: () => read(devicesDb(groupId), trustDocId(userProfileId), 'trust_lookup_failed'),
    getProfile: () => read(groupDb(groupId), userProfileId, 'profile_lookup_failed'),
    getGroupConfig: () => readImprovedSyncConfig(groupId),
    // `pin: false` is a pure read (the admin screen): same answer, nothing written.
    putTrustDoc: pin ? (doc) => writeUserSync(groupId, userProfileId, doc.syncScope, doc.syncCreatedByMe) : undefined
  })
}

// POST /:groupId/registration/code-precheck   { entryCode? }
//   Validates the code without creating anything; the Register-time check in `issue` stays authoritative.
//   Results: accepted | invalid | code_required (a code is configured, none presented) | pending (no code configured)
async function precheckCode (req, res) {
  const { groupId } = req.params
  const { entryCode } = req.body || {}
  try {
    const improvedConfig = await readImprovedSyncConfig(groupId)
    const presented = String(entryCode || '').trim()
    if (entryCodeMatches(improvedConfig, presented)) {
      // Always 'pending': a group entry code admits, it does not vouch. See `resolveEntryDoorHint`.
      // The wizard's messaging has to match what registration will actually do, or the user is told
      // they are set up and then finds an upload-only account.
      return res.send({ ok: true, result: 'accepted', trust: 'pending' })
    }
    const door = resolveEntryDoorHint(improvedConfig, presented)
    if (door.reject) {
      // Distinguish "typed a wrong code" from "typed nothing" for the wizard's messaging.
      return res.send({ ok: true, result: presented ? 'invalid' : 'code_required' })
    }
    if (presented) { return res.send({ ok: true, result: 'invalid' }) }
    return res.send({ ok: true, result: 'pending' })
  } catch (e) {
    log.error(e)
    res.status(500).send({ error: 'code_precheck_failed' })
  }
}

// GET/POST /:groupId/registration/config
//   The public subset of the group's improved-sync policy, served live to the registration wizard.
//   Never returns `entryCode`. `codeRequired` is the derived lock state. A failed read answers 503, not a guess.
async function registrationConfig (req, res) {
  const { groupId } = req.params
  try {
    const c = await readImprovedSyncConfig(groupId)
    const { passwordPolicy, passwordRecipe } = await effectivePasswordPolicyForGroup(groupId)
    res.send({
      ok: true,
      registrationMode: (c && c.registrationMode === 'open') ? 'open' : (c ? 'closed' : 'open'),
      // Always 'pending'. Self-registration cannot land trusted on any path (owner decision,
      // 2026-08-26), so reporting a configured 'trusted' here would have the wizard promise something
      // registration will not do. Trust arrives with a personal code, which is a different screen.
      defaultTrust: 'pending',
      defaultDirection: (c && c.defaultDirection === 'both') ? 'both' : 'up',
      reusableEntryCode: c ? (c.reusableEntryCode !== false) : true,
      codeRequired: isCodeRequired(c),
      passwordPolicy,
      passwordRecipe
    })
  } catch (e) {
    log.error(e)
    res.status(503).send({ ok: false, error: 'registration_config_unavailable' })
  }
}

/**
 * S3d: read a designated input value off a user-profile doc (for claim-by-field). Profiles keep
 * their fields in `items[].inputs[{name,value}]`; returns the trimmed string value or '' if absent.
 */
function profileFieldValue (profile, fieldName) {
  if (!profile || !fieldName) { return '' }
  try {
    const inputs = (profile.items || []).reduce((acc, it) => acc.concat(it.inputs || []), [])
    const input = inputs.find(i => i && i.name === fieldName)
    if (!input || input.value == null) { return '' }
    return String(input.value).trim()
  } catch (e) { return '' }
}

/**
 * The profiles whose claim field carries exactly this code, by key (`profileByFieldValue`, no profile scan).
 * The 404 fallback is load-bearing (views are not pushed on deploy); other errors rethrow, so a claim reports `error`.
 */
/** Door B is shut when the token is spent (reusable tokens ignore this) or the profile registered. */
async function qrDoorIsClosed (groupId, owner) {
  if (owner.reusable === true) { return false }
  if (owner.active === false) { return true }
  return readClaimConsumed(groupId, owner.userProfileId)
}

async function resolveFieldCandidates (groupId, claimField, code, getProfiles) {
  try {
    const res = await groupDb(groupId).query('profileByFieldValue', { key: [claimField, code] })
    return (res.rows || []).map(row => row.value).filter(Boolean)
  } catch (e) {
    if (!isNotFound(e)) { throw e }
    log.warn(`profileByFieldValue view missing on ${groupId} -- falling back to the full profile read. Run scripts/push-all-groups-views.js.`)
    const profiles = await getProfiles()
    return profiles.filter(p => profileFieldValue(p, claimField) && profileFieldValue(p, claimField) === code)
  }
}

/**
 * Resolve a pre-created profile from a personal QR token (Door B) or a claim-by-field code (Door C).
 * Mutates nothing; trust and token consume happen at credential/issue.
 * Returns `{ result:'ok', profile, door }` | `{ result:'consumed' }` | `{ result:'invalid' }` | `{ result:'error' }`.
 */
async function resolveClaim (groupId, qrToken, claimCode) {
  const token = String(qrToken || '').trim()
  const code = String(claimCode || '').trim()
  if (!token && !code) { return { result: 'invalid' } }
  // ONE profile read for the whole claim, used by Door C, and only if it actually needs it -- a token
  // the store resolves costs no group-DB read at all.
  const getProfiles = profileReader(groupId)
  // Door B: personal token, state read only from the server-only store via `resolveTokenOwner`.
  // The claim endpoint returns the current state so the wizard can react (consumed, revoked).
  if (token) {
    const owner = await resolveTokenOwner(groupId, token)
    if (!owner) { return { result: 'invalid' } }
    // Admin-revoked QR is a lost-device kill switch — dead for everyone, never claimable again.
    if (owner.revoked) { return { result: 'revoked' } }
    // The profile doc is still needed for the wizard's adopt-_id local seed (it is credential-free);
    // only the token STATE moved to the store.
    let match
    try { match = await groupDb(groupId).get(owner.userProfileId) } catch (e) { return { result: 'invalid' } }
    // A once-only token already used stays returnable (with its profile) so `issue` can allow both
    // an idempotent lost-response retry AND a user-confirmed additional device for the SAME person.
    // Reusable tokens never deactivate on use, so they never land here.
    if (await qrDoorIsClosed(groupId, owner)) { return { result: 'consumed', profile: match, door: 'qr', tokenReusable: owner.reusable } }
    return { result: 'ok', profile: match, door: 'qr', tokenReusable: owner.reusable }
  }
  // A typed code is tried as a minted token first, so an admin can replace a guessable claim (staff
  // number) with an unguessable single-use, revocable code without changing the teacher's screen.
  const asToken = await resolveTokenOwner(groupId, code)
  if (asToken) {
    if (asToken.revoked) { return { result: 'revoked' } }
    let match
    try { match = await groupDb(groupId).get(asToken.userProfileId) } catch (e) { return { result: 'invalid' } }
    if (await qrDoorIsClosed(groupId, asToken)) { return { result: 'consumed', profile: match, door: 'qr', tokenReusable: asToken.reusable } }
    return { result: 'ok', profile: match, door: 'qr', tokenReusable: asToken.reusable }
  }

  // Door C: claim-by-field — match the code against the configured PROFILE field (admin-authored
  // profile data, e.g. a staff/national ID — legitimately on the profile, not minted auth material).
  const improvedConfig = await readImprovedSyncConfig(groupId)
  const claimField = improvedConfig && String(improvedConfig.registrationClaimField || '').trim()
  if (!claimField) { return { result: 'invalid' } }
  // An ambiguous code is refused, never resolved to whichever profile is first: the server cannot
  // know which of two people sharing a value is standing there.
  let valueMatches = []
  try {
    valueMatches = await resolveFieldCandidates(groupId, claimField, code, getProfiles)
  } catch (e) {
    log.warn(`S3d claim-by-field lookup failed on ${groupId}: ${e.message || e}`)
    return { result: 'error' }
  }
  // Minting opens this door, not configuring `registrationClaimField` (which only says what teachers
  // type): a claim lands `trusted`, so only profiles an admin minted a code for are candidates.
  // Two minted profiles sharing a value are still refused below.
  const matches = []
  for (const p of valueMatches) {
    if (await profileHasMintedCode(groupId, p)) { matches.push(p) }
  }
  if (matches.length > 1) {
    log.warn(`S3d claim-by-field is ambiguous on ${groupId}: ${matches.length} profiles share this code. Refused.`)
    return { result: 'ambiguous' }
  }
  const match = matches[0]
  if (!match) { return { result: 'invalid' } }
  // Single-use by default (the field may be guessable): a consumed claim is refused until an admin
  // re-opens re-use for this user. `registrationClaimMultiUse` opts the whole group out of single-use.
  const claimMultiUse = improvedConfig && improvedConfig.registrationClaimMultiUse === true
  if (!claimMultiUse && await readClaimConsumed(groupId, match._id)) {
    return { result: 'consumed', profile: match, door: 'field' }
  }
  return { result: 'ok', profile: match, door: 'field' }
}

// POST /:groupId/registration/claim   { qrToken?, claimCode? }
//   Resolves a QR token or claim-by-field code to a pre-created profile so the wizard can adopt its _id.
//   Trust and single-use consume are deferred to credential/issue; returns nothing on no match.
async function claimResolve (req, res) {
  const { groupId } = req.params
  const { qrToken, claimCode } = req.body || {}
  try {
    const claim = await resolveClaim(groupId, qrToken, claimCode)
    // A CONSUMED claim-by-field (Door C) discloses NOTHING — the field may be guessable, so we don't
    // confirm a match or leak the profile; the wizard just tells the user to ask an admin to re-open
    // re-use. (A consumed Door B token still returns the profile for the deliberate second-device flow.)
    if (claim.result === 'consumed' && claim.door === 'field') {
      return res.send({ ok: true, result: 'consumed', door: 'field' })
    }
    // 'ok' (claimable now) and 'consumed' (once-only QR already used) return the profile so the
    // wizard can adopt it — QR 'consumed' only via the deliberate additional-device confirmation.
    // Every other result (invalid / revoked / error) returns the bare result, no profile disclosure.
    if (claim.result !== 'ok' && claim.result !== 'consumed') {
      return res.send({ ok: true, result: claim.result })
    }
    const p = claim.profile
    res.send({
      ok: true,
      result: claim.result,
      door: claim.door || 'qr',
      userProfileId: p._id,
      displayName: profileFieldValue(p, 'display_name'),
      syncScope: Array.isArray(p.syncScope) ? p.syncScope : [],
      reusable: claim.tokenReusable === true,
      profile: p
    })
  } catch (e) {
    log.error(e)
    if (sentUnavailable(res, e)) { return }
    res.status(500).send({ error: 'claim_resolve_failed' })
  }
}

/**
 * Does this id name a real user profile in this group? Bounds every server-only document this route
 * writes: the upload token is one site-wide secret, so writes keyed on a caller-supplied id need this.
 */
async function profileExistsInGroup (groupId, userProfileId) {
  if (!userProfileId) { return false }
  let profile
  // Only a 404 is "no such profile"; an unreadable group database throws 503.
  try { profile = await getOrNull(groupDb(groupId), userProfileId) } catch (e) { throw unavailable('profile_lookup_failed', e) }
  return !!(profile && profile.form && profile.form.id === 'user-profile')
}

/**
 * A per-user cap on failed registration-code attempts (the IP limiter is not a guessing control).
 * Keyed by `userProfileId`, stored in its own server-only document in `{groupId}-devices`, so it cannot
 * collide with a trust write. Failed attempts only; a correct code clears the counter.
 */
const CLAIM_ATTEMPT_MAX = parseInt(process.env.T_CLAIM_ATTEMPT_MAX, 10) || 3
const CLAIM_ATTEMPT_WINDOW_MS = parseInt(process.env.T_CLAIM_ATTEMPT_WINDOW_MS, 10) || 5 * 60 * 1000

function claimThrottleDocId (userProfileId) { return `claim-attempts:${userProfileId}` }

/**
 * The current attempt state for this user: how many failures inside the live window, and when the
 * window began. A window that has expired reads as zero rather than being rewritten, so a read never
 * needs a write.
 */
async function readClaimAttempts (groupId, userProfileId, now) {
  try {
    const doc = await devicesDb(groupId).get(claimThrottleDocId(userProfileId))
    const startedAt = typeof doc.windowStartedAt === 'number' ? doc.windowStartedAt : 0
    if (now - startedAt >= CLAIM_ATTEMPT_WINDOW_MS) { return { count: 0, windowStartedAt: 0, doc } }
    return { count: typeof doc.count === 'number' ? doc.count : 0, windowStartedAt: startedAt, doc }
  } catch (e) {
    return { count: 0, windowStartedAt: 0, doc: null }
  }
}

/** Whether this user is currently locked out, and for how much longer. */
async function claimLockout (groupId, userProfileId, now) {
  const state = await readClaimAttempts(groupId, userProfileId, now)
  if (state.count < CLAIM_ATTEMPT_MAX) {
    return { locked: false, attemptsRemaining: CLAIM_ATTEMPT_MAX - state.count }
  }
  const msLeft = Math.max(0, (state.windowStartedAt + CLAIM_ATTEMPT_WINDOW_MS) - now)
  return { locked: true, attemptsRemaining: 0, retryAfterSeconds: Math.ceil(msLeft / 1000) }
}

/** Count one failed attempt. Returns what is left, so the caller can warn before the door closes. */
async function recordClaimFailure (groupId, userProfileId, now) {
  // Bound: no real profile, no counter document. See profileExistsInGroup.
  try {
    // Inside the try: an unreadable profile throws 503 here and is logged below, never read as "no
    // such profile" in silence.
    if (!(await profileExistsInGroup(groupId, userProfileId))) { return { attemptsRemaining: null } }
    await ensureDevicesDb(groupId)
    const db = devicesDb(groupId)
    const state = await readClaimAttempts(groupId, userProfileId, now)
    const doc = state.doc || { _id: claimThrottleDocId(userProfileId), type: 'claim-attempts', userProfileId }
    // A fresh window starts on the first failure after one expires, so the cap is 3 per 5 minutes
    // rather than 3 per rolling attempt.
    doc.windowStartedAt = state.windowStartedAt || now
    doc.count = state.count + 1
    doc.lastAttemptAt = now
    await db.put(doc)
    return { attemptsRemaining: Math.max(0, CLAIM_ATTEMPT_MAX - doc.count) }
  } catch (e) {
    // A throttle that cannot write must not refuse a legitimate teacher; the IP limiter still applies.
    log.warn(`recordClaimFailure(${groupId}/${userProfileId}) failed: ${e.message || e}`)
    return { attemptsRemaining: null }
  }
}

/** A correct code retires the counter. */
async function clearClaimFailures (groupId, userProfileId) {
  try {
    const db = devicesDb(groupId)
    const doc = await db.get(claimThrottleDocId(userProfileId))
    await db.remove(doc)
  } catch (e) { /* nothing recorded, or already gone */ }
}

// Per-device admission: an admin's Confirm on a device row grants that device a renewal proof. It is keyed
// on the device row (a random UUID), not the profile id, which is not a secret. It is spent by the first
// issue that uses it, and a later lock or block still overrides it.

/**
 * Is there an unspent admin admission for exactly this device and this user?
 *
 * Reads the server-only device inventory, which no client can write. Never throws.
 */
async function readDeviceAdmission (groupId, deviceId, userProfileId) {
  if (!deviceId || !userProfileId) { return false }
  try {
    const device = await devicesDb(groupId).get(deviceId)
    const users = Array.isArray(device.authorizedUsers) ? device.authorizedUsers : []
    const binding = users.find(u => u && u.userProfileId === userProfileId)
    return !!(binding && typeof binding.adminAdmittedAt === 'number' && binding.adminAdmittedAt > 0)
  } catch (e) {
    if (isNotFound(e)) { return false }
    throw unavailable('device_lookup_failed', e)
  }
}

/**
 * Spend the admission. Called only on the path that used it, so a refusal for some other reason
 * leaves the admin's decision standing and the tablet's next retry still works.
 */
async function consumeDeviceAdmission (groupId, deviceId, userProfileId) {
  try {
    const db = devicesDb(groupId)
    const device = await db.get(deviceId)
    const users = Array.isArray(device.authorizedUsers) ? device.authorizedUsers : []
    const idx = users.findIndex(u => u && u.userProfileId === userProfileId)
    if (idx < 0) { return }
    delete users[idx].adminAdmittedAt
    delete users[idx].adminAdmittedBy
    device.authorizedUsers = users
    await db.put(device)
  } catch (e) {
    log.warn(`consumeDeviceAdmission(${groupId}/${deviceId}) failed: ${e.message || e}`)
  }
}

/**
 * Stamp the admission onto an existing device binding; returns true when written.
 * It never creates a row (the deviceId comes from a request body, and the admin must have seen it ask).
 */
async function grantDeviceAdmission (groupId, deviceId, userProfileId, grantedBy) {
  if (!deviceId || !userProfileId) { return false }
  try {
    const db = devicesDb(groupId)
    const device = await db.get(deviceId)
    const users = Array.isArray(device.authorizedUsers) ? device.authorizedUsers : []
    const idx = users.findIndex(u => u && u.userProfileId === userProfileId)
    if (idx < 0) { return false }
    users[idx].adminAdmittedAt = Date.now()
    users[idx].adminAdmittedBy = grantedBy || null
    device.authorizedUsers = users
    await db.put(device)
    return true
  } catch (e) {
    log.warn(`grantDeviceAdmission(${groupId}/${deviceId}) failed: ${e.message || e}`)
    return false
  }
}

/**
 * Record a refused registration attempt so an admin can see the device and approve it (no row, nothing to approve).
 * Grants nothing: it writes the success path's inventory reference plus the refusal reason.
 * Only recorded when `userProfileId` resolves to a real `user-profile` in this group.
 */
async function recordRefusedAttempt (groupId, deviceId, { username, userProfileId, trustState, refusedReason, inventory }) {
  if (!deviceId || !userProfileId) { return }
  try {
    if (!(await profileExistsInGroup(groupId, userProfileId))) { return }
    await ensureDevicesDb(groupId)
    const db = devicesDb(groupId)
    let device
    try { device = await db.get(deviceId) } catch (e) {
      device = { _id: deviceId, deviceId, type: 'improved-device', createdOn: Date.now() }
    }
    const users = Array.isArray(device.authorizedUsers) ? device.authorizedUsers : []
    const idx = users.findIndex(u => u.userProfileId === userProfileId)
    const prior = idx >= 0 ? users[idx] : null
    const now = Date.now()
    // `issuedAt` stays null until a credential is actually issued -- that absence IS the "awaiting
    // approval" signal the listing reads, so it must not be back-filled here.
    const binding = {
      username: normalizeUsername(username) || username,
      userProfileId,
      trustState: trustState || (prior && prior.trustState) || 'unconfirmed',
      issuedAt: (prior && prior.issuedAt) || null,
      lastAccessAt: (prior && prior.lastAccessAt) || null,
      lastAttemptAt: now,
      refusedReason: refusedReason || null
    }
    if (idx >= 0) { users[idx] = binding } else { users.push(binding) }
    device.authorizedUsers = users
    device.inventory = Object.assign({}, device.inventory, {
      androidVersion: (inventory || {}).androidVersion,
      appVersion: (inventory || {}).appVersion,
      browserVersion: (inventory || {}).browserVersion,
      webviewVersion: (inventory || {}).webviewVersion,
      lastSeen: now
    })
    await db.put(device)
  } catch (e) {
    // Never fail a refusal because its bookkeeping failed -- the caller still has to be told no.
    log.warn(`recordRefusedAttempt(${groupId}/${deviceId}) failed: ${e.message || e}`)
  }
}

/**
 * Refuse, and record the attempt first. Every refusal in `issue()` goes through this so a future
 * refusal path cannot forget the bookkeeping and reintroduce the invisible-device deadlock.
 */
async function refuseIssue (res, status, error, context, extra) {
  await recordRefusedAttempt(context.groupId, context.deviceId, {
    username: context.username,
    userProfileId: context.userProfileId,
    trustState: context.trustState,
    refusedReason: error,
    inventory: context.inventory
  })
  // `extra` carries what the CLIENT needs to say something useful — the remaining code attempts, or
  // how long a lockout has left. It never carries anything the caller did not already know.
  return res.status(status).send({ error, ...(extra || {}) })
}

async function issue (req, res) {
  const { groupId, deviceId } = req.params
  // `accountPassword` (present: consent to cross-device login, hashed into `{groupId}-accounts`) and
  // `accountOptOut` (true: declined, stop offering) are both optional.
  const { username, userProfileId, entryCode, claimToken, claimCode, secondDevice, syncScope, syncCreatedByMe, inventory = {}, accountPassword, accountOptOut, accountExternalIdentity, refreshToken } = req.body || {}
  const idempotencyKey = cleanIdempotencyKey((req.body || {}).idempotencyKey)
  if (!username || !userProfileId) {
    return res.status(400).send({ error: 'username_and_userProfileId_required' })
  }
  // run-5 #17: a server-owned id (roster-import-service-account, module-registry, digest:*) is never a
  // user. Refused before any write, and without refuseIssue, which would record a device row for it.
  if (isServerOwnedId(userProfileId)) {
    return res.status(400).send({ error: 'invalid_user_profile_id' })
  }
  // FINDING 52 — what every refusal below records so the device becomes visible to an admin.
  const attempt = { groupId, deviceId, username, userProfileId, inventory }
  try {
    const improvedConfig = await readImprovedSyncConfig(groupId)
    let trustState
    // Whether this profile already had a trust record when the request arrived. Only a profile with
    // NO record may seed its own sync scope below: otherwise whoever first names somebody else's
    // profile id chooses how much of the district she will be able to see.
    let preexistingProfile = false
    // What a successful live claim will spend, once every other write has landed (see spendClaim).
    let pendingSpend = null
    if (claimToken || claimCode) {
      // FINDING 54 — cap failed code attempts per USER before the code is even looked at, so a
      // guesser cannot spend the group's IP budget grinding one teacher's claim-by-field value.
      const now = Date.now()
      const lockout = await claimLockout(groupId, userProfileId, now)
      if (lockout.locked) {
        log.warn(`Refused credential issue for ${username}/${userProfileId} on ${deviceId} (${groupId}): too many failed code attempts.`)
        return refuseIssue(res, 429, 'too_many_code_attempts', attempt, { retryAfterSeconds: lockout.retryAfterSeconds })
      }
      // A personal QR token (Door B) or claim-by-field code (Door C) is an explicit admin grant: it lands
      // 'trusted' and bypasses the entry-code lock, only if it resolves to this very profile.
      // Door B tokens are consumed on this successful issue, not at resolve.
      const claim = await resolveClaim(groupId, claimToken, claimCode)
      const claimForThisProfile = claim.profile && claim.profile._id === userProfileId
      // An ambiguous claim is not a wrong code and must not be reported as one; it is not counted against
      // the per-user guess cap (the value was right). A claim that could not be looked up (CouchDB) is
      // neither a refusal nor a guess.
      if (claim.result === 'error') { throw unavailable('claim_lookup_failed', `claim for ${userProfileId} in ${groupId}`) }
      if (claim.result === 'ambiguous') {
        log.warn(`Refused credential issue for ${username}/${userProfileId} on ${deviceId} (${groupId}): the claim value matches more than one profile. Issue her a personal code.`)
        return refuseIssue(res, 403, 'claim_ambiguous', attempt)
      }
      // A revoked token is a hard stop (admin killed it) regardless of anything else.
      if (claim.result === 'revoked') {
        log.info(`Refused credential issue for ${username}/${userProfileId} on ${deviceId} (${groupId}): the personal QR was revoked.`)
        const revokedTally = await recordClaimFailure(groupId, userProfileId, now)
        return refuseIssue(res, 403, 'invalid_claim', attempt, revokedTally)
      }
      if (claim.result === 'consumed' && claimForThisProfile) {
        // The idempotent retry: this device spent it, with this key, and never got the reply.
        const ownRetry = isOwnRecentSpend(await readClaimSpend(groupId, userProfileId), deviceId, idempotencyKey)
        // Door C (claim-by-field) single-use is a SECURITY control — the field may be guessable, so
        // there is NO self-service second-device path. A consumed field is refused until an admin
        // explicitly re-opens re-use for this user (which clears the store flag ⇒ next claim is 'ok').
        if (claim.door === 'field' && !ownRetry) {
          log.info(`Refused credential issue for ${username}/${userProfileId} on ${deviceId} (${groupId}): claim-by-field already used (admin must allow re-use).`)
          // NOT counted as a guess: the code was RIGHT, it is the re-use that is refused. Counting it
          // would lock out the one user whose code is already known to be correct.
          return refuseIssue(res, 403, 'claim_already_used', attempt)
        }
        // Door B: a once-only token already consumed. A spent code is not a password: never mint a trusted
        // credential for a different device; accept only an idempotent retry from the device that spent it.
        // Additional devices go through the central account. `secondDevice` is accepted but grants nothing.
        const boundHere = ownRetry || await holdsRenewalProof(refreshToken, deviceId, userProfileId, groupId)
        // A retry restores what she had, never more: a lock or block written since her first issue
        // stands, and the lockout check below refuses her (audit run-1 #19).
        const current = boundHere ? await readUserTrust(groupId, userProfileId) : null
        if (boundHere && (current === 'locked' || current === 'blocked')) {
          trustState = current
        } else if (boundHere) {
          trustState = await saveUserTrust(groupId, userProfileId, 'trusted', { keepShutOut: true })
        } else {
          log.info(`Refused credential issue for ${username}/${userProfileId} on ${deviceId} (${groupId}): once-only claim already used; an additional device must sign in with the central account.`)
          // Also not a guess — a correct but spent code. Same reasoning as claim_already_used.
          return refuseIssue(res, 403, 'claim_already_used_sign_in', attempt)
        }
      } else if (claim.result === 'ok' && claimForThisProfile) {
        // A live code is not an admin re-grant: a lock or block must stand here and the lockout check below
        // refuses her. Nothing is consumed; an admin unblocks via setUserTrust.
        const current = await readUserTrust(groupId, userProfileId)
        if (current === 'locked' || current === 'blocked') {
          trustState = current
        } else {
          // A correct code retires the counter, so two mistypes followed by the right code leave nothing
          // hanging over an honest user.
          await clearClaimFailures(groupId, userProfileId)
          // Trust goes to the server-only store (client-proof). Door B: the token-consume stays on the
          // profile where the token lives (once-only burns on first bind; reusable stays active). Door
          // C: the single-use consume is a server-only store flag (client can't shadow it re-open).
          trustState = await saveUserTrust(groupId, userProfileId, 'trusted', { keepShutOut: true })
          // Consume a once-only Door-B token in the server-only store, gated on `door === 'qr'` (never on
          // which field carried it); spent later via `pendingSpend`. One latch, both doors: only a
          // reusable token or `registrationClaimMultiUse` keeps the profile open.
          const doorIsMultiUse = claim.door === 'qr'
            ? claim.tokenReusable === true
            : (improvedConfig && improvedConfig.registrationClaimMultiUse === true)
          if (trustState === 'trusted') {
            pendingSpend = { door: claim.door, token: claim.door === 'qr' && claim.tokenReusable !== true, latch: !doorIsMultiUse }
          }
        }
      } else {
        log.info(`Refused credential issue for ${username}/${userProfileId} on ${deviceId} (${groupId}): invalid or mismatched claim (${claim.result}).`)
        // THE guess case: a code that does not resolve, or resolves to somebody else's profile.
        const tally = await recordClaimFailure(groupId, userProfileId, now)
        return refuseIssue(res, 403, 'invalid_claim', attempt, tally)
      }
    } else {
      // Trust is per user: resolved from the store, else the presented entry code decides per the group config.
      // Did an admin confirm this device row for this user? That stands in for a renewal proof; read it before
      // trust resolution so it can answer both refusals below (registration lock, missing renewal proof).
      const admitted = await readDeviceAdmission(groupId, deviceId, userProfileId)
      const resolved = await resolveUserTrust(groupId, userProfileId, improvedConfig, entryCode)
      if (resolved.reject && !admitted) {
        log.info(`Refused credential issue for ${username}/${userProfileId} on ${deviceId} (${groupId}): a valid entry code is required (the group's registration lock is on).`)
        return refuseIssue(res, 403, 'registration_code_required', attempt)
      }
      // A profile already on record is re-issued only to a device that proves it holds this user's
      // credential (or an admin-admitted one); others claim with a code or use `account/login`.
      // Locked and blocked fall through to the lockout answer below.
      if (resolved.preexisting && resolved.trustState !== 'locked' && resolved.trustState !== 'blocked' && !admitted &&
          !(await holdsRenewalProof(refreshToken, deviceId, userProfileId, groupId))) {
        log.warn(`Refused credential issue for ${username}/${userProfileId} on ${deviceId} (${groupId}): an existing trusted user must claim or sign in on a new device.`)
        return refuseIssue(res, 403, 'sign_in_required', { ...attempt, trustState: resolved.trustState })
      }
      // An admission is a statement about the DEVICE, and it must never outrank a decision about the
      // USER: a locked or blocked teacher stays locked whatever her tablet was once admitted for.
      // The admission is left unspent so an unlock does not also have to be re-confirmed.
      const lockedOut = resolved.trustState === 'locked' || resolved.trustState === 'blocked'
      if (admitted && !lockedOut) {
        // Spend it here, on the path that used it, so a refusal for some other reason leaves the
        // admin's decision standing and the next retry still works.
        trustState = await saveUserTrust(groupId, userProfileId, 'trusted', { keepShutOut: true })
        if (trustState === 'trusted') await consumeDeviceAdmission(groupId, deviceId, userProfileId)
        // An admission says "this tablet is hers", NOT "believe what this tablet sends". Scope stays
        // an admin-authored fact: treating an admitted device as a first-run profile would let it
        // seed its own download scope. See resolveUserSync's `seed`.
        preexistingProfile = true
      } else {
        preexistingProfile = !!resolved.preexisting
        trustState = resolved.trustState
      }
    }

    // Per-user lockout: a 'locked'/'blocked' user is refused a credential so the device goes dark.
    // The client drains (final push) then logs out, and on 'blocked' wipes its local DB. A claim
    // above never lifts a lock or block; only an admin (setUserTrust) does.
    const lockout = lockoutSignal(trustState)
    if (lockout) {
      log.info(`Refused credential issue for ${username}/${userProfileId} on ${deviceId} (${groupId}): user is ${trustState}.`)
      await recordRefusedAttempt(groupId, deviceId, { ...attempt, trustState, refusedReason: lockout.error })
      return res.status(423).send(lockout)
    }

    // Headless device INVENTORY doc — created if missing. The device is NEVER an authenticator
    // (D50); this doc only records inventory + which users appeared on it. It gates nothing here.
    await ensureDevicesDb(groupId)
    const db = devicesDb(groupId)
    // Only a MISSING row is a new device: an unreadable one may be locked.
    let device
    try {
      device = await getOrNull(db, deviceId)
    } catch (e) { throw unavailable('device_lookup_failed', e) }
    if (!device) { device = { _id: deviceId, deviceId, type: 'improved-device', createdOn: Date.now() } }
    // Device lock is a device-level kill switch (§6 gate 1), distinct from per-user trust.
    if (device.locked) {
      return res.status(423).send({ error: 'device_locked' })
    }
    device.inventory = Object.assign({}, device.inventory, {
      androidVersion: inventory.androidVersion,
      appVersion: inventory.appVersion,
      browserVersion: inventory.browserVersion,
      webviewVersion: inventory.webviewVersion,
      lastSeen: Date.now()
    })
    // Record the user in the device's user list: an inventory reference; trust is mirrored only for display.
    const authorizedUsers = Array.isArray(device.authorizedUsers) ? device.authorizedUsers : []
    const existingIdx = authorizedUsers.findIndex(u => u.userProfileId === userProfileId)
    // `issuedAt` = first credential issue (kept from any prior binding); `lastAccessAt` = most recent
    // server contact (issue OR refresh) — the editor's device listing shows it as the per-user "last
    // access". Both are display-only; the device authenticates nothing (D50).
    const prior = existingIdx >= 0 ? authorizedUsers[existingIdx] : null
    const now = Date.now()
    const binding = { username, userProfileId, trustState, issuedAt: (prior && prior.issuedAt) || now, lastAccessAt: now }
    if (existingIdx >= 0) { authorizedUsers[existingIdx] = binding } else { authorizedUsers.push(binding) }
    device.authorizedUsers = authorizedUsers
    await db.put(device)

    // Resolve the user's admin scope from the server-only store; the request body `syncScope` is never adopted.
    // The client caches the delivered scope for the push path.
    const deliveredSync = await resolveUserSync(groupId, userProfileId)

    // SPEND LAST. Every write that can fail has landed, so a failure before this line leaves the code
    // live and a plain retry works; a failure IN this write is 503 and leaves it live too. A reply lost
    // after it is recovered by the same device re-sending the same `idempotencyKey`.
    if (pendingSpend && (pendingSpend.token || pendingSpend.latch)) {
      const spent = await spendClaim(groupId, userProfileId, pendingSpend, { deviceId, idempotencyKey })
      if (spent === 'spent_elsewhere') {
        log.info(`Refused credential issue for ${username}/${userProfileId} on ${deviceId} (${groupId}): another device spent this claim first.`)
        return refuseIssue(res, 403, pendingSpend.door === 'field' ? 'claim_already_used' : 'claim_already_used_sign_in', attempt)
      }
    }

    // Mint the per-user credential carrying the effective trust; the client sets its
    // `improved-download-confirmed-<user>` flag from `trustState` in this response.
    const credential = issueDeviceCredential({ username, userProfileId, deviceId, groupId })
    log.info(`Issued per-user credential for ${username}/${userProfileId} on device ${deviceId} (${groupId}); trust=${trustState}.`)

    // Consent: create (or decline) the cross-device account; the password is stored only as a bcrypt hash in the
    // non-syncing accounts store. Best-effort. `accountProvision` surfaces a username collision to the client.
    let accountProvision
    if (accountPassword) {
      // `trusted` here means proved: the entry door caps at `unconfirmed`, and pre-existing trust needs
      // a renewal proof or an admission (above). Only a proved caller may replace a temp password.
      const r = await provisionConsentedAccount(groupId, userProfileId, username, accountPassword, accountExternalIdentity,
        { mayRotateTempPassword: trustState === 'trusted' })
      // Carry the account's own username, not just ok/reason: the matched account may be under a different
      // name than the one the teacher typed.
      accountProvision = {
        ok: r.ok === true,
        reason: r.reason || null,
        username: r.username || null,
        adopted: r.adopted === true,
        mustChangePassword: r.mustChangePassword === true,
        profileUsername: r.profileUsername || null
      }
      // Finding 121 (b): a clash on a profile claimed with a code is never "was that you?" -- the code
      // proved who she is, so somebody else holds the name. Only the server knows the code was spent.
      if (r.reason === 'username_taken') {
        try { accountProvision.claimed = !!(await readClaimSpend(groupId, userProfileId)) } catch (e) { accountProvision.claimed = false }
      }
      if (!r.ok) { log.warn(`D71 provisionConsentedAccount refused for ${username}/${userProfileId} (${groupId}): ${r.reason}`) }
      else if (r.created) { log.info(`D71 central-login account created for ${username}/${userProfileId} (${groupId}).`) }
    } else if (accountOptOut === true) {
      // Still best-effort for the credential, but not ignored: an opt-out that did not land is logged,
      // and the offer below is withheld anyway -- she declined it in THIS request, and offering it in
      // the same reply because the marker failed to save is the one answer that is certainly wrong.
      const o = await recordAccountOptOut(groupId, userProfileId, username)
      if (!o || o.ok !== true) { log.error(`D71 opt-out NOT recorded for ${username}/${userProfileId} (${groupId}): ${(o && o.reason) || 'unknown'}; the offer will return on a later refresh.`) }
    }

    // Offer cross-device login to a trusted user with no account and no opt-out (read-only; trust gates it).
    let accountProvisioning = { offer: false }
    try {
      const c = await readAccountConsentState(groupId, userProfileId)
      accountProvisioning = { offer: trustState === 'trusted' && !c.hasActiveAccount && !c.optedOut && accountOptOut !== true }
    } catch (e) { log.warn(`D71 offer-state read failed for ${username}/${userProfileId} (${groupId}): ${e.message || e}`) }

    // Refresh token is returned to the device to store in its lockbox; not persisted server-side.
    res.send({ ok: true, trustState, syncScope: deliveredSync.syncScope, syncCreatedByMe: deliveredSync.syncCreatedByMe, accountProvisioning, accountProvision, ...credential })
  } catch (e) {
    if (sentUnavailable(res, e)) { return }
    log.error(e)
    res.status(500).send({ error: 'credential_issue_failed' })
  }
}

// POST /:groupId/device/:deviceId/credential/refresh  { refreshToken }
async function refresh (req, res) {
  const { groupId, deviceId } = req.params
  const { refreshToken } = req.body || {}
  if (!refreshToken) {
    return res.status(400).send({ error: 'refreshToken_required' })
  }
  try {
    // A locked device / account is refused a new access token so it goes dark on its own (§6).
    let device
    try {
      device = await devicesDb(groupId).get(deviceId)
    } catch (e) {
      if (!isNotFound(e)) { throw unavailable('device_lookup_failed', e) }
      throw e
    }
    if (device.locked) {
      return res.status(423).send({ error: 'device_locked', drainAllowed: (device.lock || {}).policy === 'drainThenLock' && (device.lock || {}).drained !== true })
    }
    // Bound to THIS group (a pre-claim token only where this group issued it); the access token it
    // yields names the group either way.
    const presented = verifyDeviceRefreshToken(refreshToken)
    // ...and to the device in the URL, whose lock was checked above (audit run-1 #20). Otherwise a locked
    // tablet's token, sent to an unlocked device's URL, kept minting.
    const forThisDevice = !!presented && typeof presented.deviceId === 'string' && presented.deviceId === deviceId
    const forThisGroup = forThisDevice && await credentialIsForGroup(presented, groupId, (id) => devicesDb(groupId).get(id))
    const refreshed = forThisGroup ? refreshDeviceAccessToken(refreshToken, groupId) : null
    if (!refreshed) {
      // Invalid/expired refresh token ⇒ user must re-authenticate.
      return res.status(401).send({ error: 'refresh_denied' })
    }
    // Per-user lockout on the ongoing refresh path: an already-onboarded device holding a valid
    // refresh token is forced dark the moment its user is locked/blocked (it does not have to wait
    // for a re-issue). Same signal as issue() so the client runs one drain→logout(→wipe) chain.
    try {
      const rp = verifyDeviceRefreshToken(refreshToken)
      const lockout = rp && rp.userProfileId ? lockoutSignal(await readUserTrust(groupId, rp.userProfileId)) : null
      if (lockout) {
        log.info(`Refused credential refresh for ${rp.userProfileId} on ${deviceId} (${groupId}): user is locked/blocked.`)
        return res.status(423).send(lockout)
      }
    } catch (e) {
      // An unreadable trust record must not mint a token for a user who may be locked.
      if (isUnavailable(e)) { throw e }
      log.warn(`refresh: lockout check failed (${groupId}/${deviceId}): ${e.message || e}`)
    }
    // Stamp the user's last access and the device's lastSeen on every refresh; best-effort (the token is already
    // minted). The refresh token identifies the user. Also carries the cross-device-login offer.
    let accountProvisioning = { offer: false }
    try {
      const payload = verifyDeviceRefreshToken(refreshToken)
      const uid = payload && payload.userProfileId
      if (uid) {
        const now = Date.now()
        const users = Array.isArray(device.authorizedUsers) ? device.authorizedUsers : []
        const idx = users.findIndex(u => u.userProfileId === uid)
        if (idx >= 0) {
          users[idx] = { ...users[idx], lastAccessAt: now }
          device.authorizedUsers = users
          device.inventory = Object.assign({}, device.inventory, { lastSeen: now })
          await devicesDb(groupId).put(device)
        }
        // D71 offer: only a trusted user with no active account and no opt-out is prompted. Trust
        // lives in the server-only store; read it directly (the refresh token carries no trust).
        try {
          const trust = await readUserTrust(groupId, uid)
          const c = await readAccountConsentState(groupId, uid)
          accountProvisioning = { offer: trust === 'trusted' && !c.hasActiveAccount && !c.optedOut }
        } catch (e) { log.warn(`refresh: D71 offer-state read failed (${groupId}/${uid}): ${e.message || e}`) }
      }
    } catch (e) { log.warn(`refresh: could not stamp lastAccessAt (${groupId}/${deviceId}): ${e.message || e}`) }
    res.send({ ok: true, accountProvisioning, ...refreshed })
  } catch (e) {
    if (sentUnavailable(res, e)) { return }
    log.error(e)
    res.status(500).send({ error: 'credential_refresh_failed' })
  }
}

// POST /:groupId/device/:deviceId/account/login   { username, password }: returns the bound profile (identity only).
// Shared completion for login and force-change: adopt the profile, resolve trust and scope, mint the
// credential; returns `{ status, body }` (423 when locked).
async function buildAccountSession (groupId, deviceId, username, userProfileId) {
  const uname = normalizeUsername(username)
  // The bound profile the device will ADOPT (its _id + inputs + location). Absent ⇒ still issue the
  // credential; the client falls back to a pull to materialise it.
  let profile = null
  try { profile = await groupDb(groupId).get(userProfileId) } catch (e) { profile = null }
  const trustState = (await readUserTrust(groupId, userProfileId)) || 'unconfirmed'
  // A locked/blocked user cannot re-enter through cross-device account sign-in either — refuse with
  // the same lockout signal so the client runs the drain→logout(→wipe) chain.
  const lockout = lockoutSignal(trustState)
  if (lockout) { return { status: 423, body: lockout } }
  const deliveredSync = await resolveUserSync(groupId, userProfileId)
  await ensureDevicesDb(groupId)
  const db = devicesDb(groupId)
  let device
  try { device = await db.get(deviceId) } catch (e) { device = { _id: deviceId, deviceId, type: 'improved-device', createdOn: Date.now() } }
  if (device.locked) { return { status: 423, body: { error: 'device_locked' } } }
  const authorizedUsers = Array.isArray(device.authorizedUsers) ? device.authorizedUsers : []
  const existingIdx = authorizedUsers.findIndex(u => u.userProfileId === userProfileId)
  const prior = existingIdx >= 0 ? authorizedUsers[existingIdx] : null
  const now = Date.now()
  const binding = { username: uname, userProfileId, trustState, issuedAt: (prior && prior.issuedAt) || now, lastAccessAt: now }
  if (existingIdx >= 0) { authorizedUsers[existingIdx] = binding } else { authorizedUsers.push(binding) }
  device.authorizedUsers = authorizedUsers
  device.inventory = Object.assign({}, device.inventory, { lastSeen: now })
  await db.put(device)
  const credential = issueDeviceCredential({ username: uname, userProfileId, deviceId, groupId })
  return { status: 200, body: { ok: true, userProfileId, profile, trustState, syncScope: deliveredSync.syncScope, syncCreatedByMe: deliveredSync.syncCreatedByMe, ...credential } }
}

async function accountLogin (req, res) {
  const { groupId, deviceId } = req.params
  const { username, password } = req.body || {}
  if (!username || !password) { return res.status(400).send({ error: 'username_and_password_required' }) }
  try {
    const { ok, account } = await verifyAccountPassword(groupId, username, password)
    if (!ok || !account || !account.userProfileId) { return res.status(401).send({ error: 'invalid_credentials' }) }
    const userProfileId = account.userProfileId
    // Admin-provisioned temp password (D66/D67a) ⇒ force a change before proceeding (client screen).
    if (account.mustChangePassword === true) {
      return res.status(409).send({ error: 'must_change_password', userProfileId })
    }
    const session = await buildAccountSession(groupId, deviceId, username, userProfileId)
    if (session.status !== 200) { return res.status(session.status).send(session.body) }
    log.info(`D66 account login for ${normalizeUsername(username)}/${userProfileId} on device ${deviceId} (${groupId}); trust=${session.body.trustState}.`)
    res.send(session.body)
  } catch (e) {
    log.error(e)
    if (sentUnavailable(res, e)) { return }
    res.status(500).send({ error: 'account_login_failed' })
  }
}

// POST /:groupId/device/:deviceId/account/change-password   { username, currentPassword, newPassword }
//   Rotates an admin-set temp password (login refuses with 409 must_change_password), clears the flag,
//   then completes the same session as a normal login. Identity only; trust and scope still gate data.
async function accountChangePassword (req, res) {
  const { groupId, deviceId } = req.params
  const { username, currentPassword, newPassword } = req.body || {}
  if (!username || !currentPassword || !newPassword) {
    return res.status(400).send({ error: 'username_current_and_new_password_required' })
  }
  try {
    const r = await changeAccountPassword(groupId, username, currentPassword, newPassword)
    if (!r.ok) {
      const status = r.reason === 'invalid_credentials' ? 401 : 400
      return res.status(status).send({ error: r.reason })
    }
    const userProfileId = r.account.userProfileId
    const session = await buildAccountSession(groupId, deviceId, username, userProfileId)
    if (session.status !== 200) { return res.status(session.status).send(session.body) }
    log.info(`D67a password change + login for ${normalizeUsername(username)}/${userProfileId} on device ${deviceId} (${groupId}).`)
    res.send(session.body)
  } catch (e) {
    if (sentUnavailable(res, e)) { return }
    log.error(e)
    res.status(500).send({ error: 'account_change_password_failed' })
  }
}

// Exported for the roster teacher import, which must establish the same trust and sync-scope state as a
// device registration (call these, never re-implement the doc shapes).
module.exports = { issue, refresh, resolveClaim, accountLogin, accountChangePassword, precheckCode, registrationConfig, claimResolve, lockoutSignal, readUserTrust, writeUserTrust, readUserTrustSets, readLegacyProfileTrust, readUserSync, writeUserSync, clearAllUserSyncSettings, readLegacyProfileScope, resolveUserSync, readClaimConsumed, writeClaimConsumed, readImprovedSyncConfig, isCodeRequired, readUserToken, writeUserToken, migrateLegacyProfileToken, backfillLegacyTokens, resolveTokenOwner, trustDocId, resolveUserTrust, holdsRenewalProof, sanitizeScope, devicesDb, ensureDevicesDb, grantDeviceAdmission, readDeviceAdmission }
