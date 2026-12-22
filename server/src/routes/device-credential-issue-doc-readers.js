/**
 * The pure rules of a `user-trust:<userProfileId>` document: what it says (trust, sync scope), the refusal
 * each state earns, and how a state is set on it. Fetching and saving stay with the callers.
 */
const { isWellFormedScopeEntry } = require('../../../shared/sync/resolve-pull-scope.js')

const TRUST_STATES = ['trusted', 'unconfirmed', 'locked', 'blocked']

// A trust document is identified by its ID PREFIX, not by a `type` field — so anything that walks
// them keys on this, and it is defined once beside the id builder rather than spelled out again at
// each `allDocs` range.
const TRUST_DOC_PREFIX = 'user-trust:'

/** The id of the server-only trust/scope document for a user. */
function trustDocId (userProfileId) { return `${TRUST_DOC_PREFIX}${userProfileId}` }

/** Is this a trust document? Known by its id prefix, never by `type`, which older documents lack. */
function isTrustDoc (doc) { return !!doc && typeof doc._id === 'string' && doc._id.startsWith(TRUST_DOC_PREFIX) }

/** The user a trust document belongs to: its `userProfileId`, else the id after the prefix. */
function trustDocOwner (doc) { return doc.userProfileId || String(doc._id).slice(TRUST_DOC_PREFIX.length) }

/**
 * Finding 100: an element that is not `{level, value}` with non-empty strings becomes a match-all
 * pull clause downstream, so it must never survive a read — whichever way the document arrived.
 */
function sanitizeScope (raw) { return Array.isArray(raw) ? raw.filter(isWellFormedScopeEntry) : [] }

/** Does the document record a trust state at all (any value, known or not)? */
function hasStoredTrustState (doc) {
  return !!doc && doc.syncTrustState !== undefined && doc.syncTrustState !== null && doc.syncTrustState !== ''
}

/**
 * The one reading of a stored trust state, for every door. A state it does not know reads as
 * `unconfirmed`: still on record, never trusted.
 * @param {object} doc a `user-trust:<id>` document, or null/undefined
 * @returns {'trusted'|'unconfirmed'|'locked'|'blocked'|null} null when the document records no state
 */
function userTrustFromDoc (doc) {
  if (!hasStoredTrustState(doc)) { return null }
  return TRUST_STATES.includes(doc.syncTrustState) ? doc.syncTrustState : 'unconfirmed'
}

/** True when the stored trust state is one `userTrustFromDoc` does not know. */
function trustStateNeedsRepair (doc) {
  return hasStoredTrustState(doc) && !TRUST_STATES.includes(doc.syncTrustState)
}

/**
 * @param {object} doc a `user-trust:<id>` document, or null/undefined
 * @returns {{syncScope:Array, syncCreatedByMe:(boolean|undefined)}|null} null when the document
 *   carries no scope AND no own-records flag, so the caller can fall back rather than read an empty
 *   scope as a decision. `syncCreatedByMe` is undefined when the document does not decide it.
 */
function userSyncFromDoc (doc) {
  if (!doc) { return null }
  const has = Array.isArray(doc.syncScope) || typeof doc.syncCreatedByMe === 'boolean'
  if (!has) { return null }
  // `syncCreatedByMe` is undefined when the document lacks it, never coerced to a boolean: coercing
  // invents an ON nobody chose and makes the callers' `defaultSyncCreatedByMe` fallback unreachable.
  return {
    syncScope: sanitizeScope(doc.syncScope),
    syncCreatedByMe: typeof doc.syncCreatedByMe === 'boolean' ? doc.syncCreatedByMe : undefined
  }
}

/**
 * The per-user lockout signal for a locked or blocked user; null for any other state.
 * @param {string|null} trustState
 * @returns {{error:string, drainAllowed:false, wipe:boolean}|null}
 */
function lockoutSignal (trustState) {
  if (trustState === 'locked') { return { error: 'user_locked', drainAllowed: false, wipe: false } }
  if (trustState === 'blocked') { return { error: 'user_blocked', drainAllowed: false, wipe: true } }
  return null
}

/**
 * The refusal a sync gate answers for a user's trust: null for trusted, 423 with the lockout signal for
 * locked or blocked, else 401 `user_not_trusted` (no record and an unknown state count as unconfirmed).
 * @param {string|null|undefined} trustState - as `userTrustFromDoc` reads it
 * @returns {{status:number, body:object}|null}
 */
function trustRefusal (trustState) {
  if (trustState === 'trusted') { return null }
  const lockout = lockoutSignal(trustState)
  if (lockout) { return { status: 423, body: lockout } }
  return { status: 401, body: { error: 'user_not_trusted', trustState: 'unconfirmed' } }
}

/**
 * Set a trust state on a trust document in place. A return to trusted or unconfirmed ends the lockout,
 * so its spent final drain is cleared and a later lock grants a fresh one.
 * @param {object} doc - the `user-trust:<id>` document being written
 * @param {string} state - one of TRUST_STATES
 * @param {number} [now]
 */
function applyTrustState (doc, state, now = Date.now()) {
  doc.syncTrustState = state
  doc.updatedAt = now
  if (state === 'trusted' || state === 'unconfirmed') { delete doc.drained; delete doc.drainedAt }
  return doc
}

module.exports = {
  trustDocId, trustDocOwner, isTrustDoc, TRUST_DOC_PREFIX, sanitizeScope, userTrustFromDoc, trustStateNeedsRepair, userSyncFromDoc, TRUST_STATES,
  lockoutSignal, trustRefusal, applyTrustState
}
