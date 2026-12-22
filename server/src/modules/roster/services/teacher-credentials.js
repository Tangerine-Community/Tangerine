/**
 * The credential half of the teacher import: the `{group}-accounts` login row and the `user-trust:<profileId>` trust document (all IO, `_admin`-only databases).
 * No cross-database atomicity: write profile, then trust, then account (last, so no orphaned login). Nothing here is best-effort.
 */

const log = require('tangy-log').log

const {
  hashPassword, accountsDb, accountDocId, readAccountByUsername, readAccountByProfile, normalizeUsername,
  ensureAccountsDb
} = require('../../../routes/group-accounts.js')
const { trustDocId, devicesDb, ensureDevicesDb } = require('../../../routes/device-credential-issue.js')
const { sanitizeScope, applyTrustState, userTrustFromDoc, trustStateNeedsRepair } = require('../../../routes/device-credential-issue-doc-readers.js')
const { nextScope } = require('./teacher-scope')
const { getOrNull, mutateDoc } = require('../../../util/couch-docs')

/**
 * Trust states an IMPORT may set.
 *
 * `blocked` is deliberately absent: a bulk file must not be a way to lock people out.
 * An import may onboard someone (`unconfirmed`) or vouch for them (`trusted`).
 */
const IMPORTABLE_TRUST_STATES = ['unconfirmed', 'trusted']

/**
 * The default is `trusted` (the file vouches for the teachers); an operator wanting confirmation sends `unconfirmed`.
 * It decides only for teachers with no trust yet; existing trust is kept by `ensureTrust` except as described there.
 */
const DEFAULT_TRUST_STATE = 'trusted'

/**
 * Does a row the file says is active move this teacher's settled trust to the import's?
 * `blocked`, `locked` and `unconfirmed` move; `trusted` never does. Shared by the planner and `ensureTrust` so dry run matches apply.
 */
const LIFTABLE_TRUST_STATES = ['blocked', 'locked', 'unconfirmed']
function importLiftsTrust (settledState, trustState) {
  return LIFTABLE_TRUST_STATES.includes(settledState) && settledState !== trustState
}

/**
 * Is this username free to be bound to this profile?
 *
 * Free means: nothing holds it, or the thing holding it is this same profile. A row that resolves to a
 * username belonging to somebody else is refused -- rebinding it would hand one person's login to another.
 *
 * @returns {Promise<{free: boolean, heldBy: string|null}>}
 */
async function usernameAvailability (groupId, username, userProfileId) {
  // Pin before the read: `accountsDb()` creates the remote database with default security, not the `_admin`-only pin.
  await ensureAccountsDb(groupId)
  const account = await readAccountByUsername(groupId, username)
  if (!account) return { free: true, heldBy: null }
  const owner = account.userProfileId || null
  if (userProfileId && owner === userProfileId) return { free: true, heldBy: owner }
  // A marker doc with no password reserves nothing (`usernameAvailable` in group-accounts.js agrees).
  if (!account.passwordHash && !owner) return { free: true, heldBy: null }
  return { free: false, heldBy: owner }
}

/** The account already bound to a profile, or null. */
async function existingAccountFor (groupId, userProfileId) {
  await ensureAccountsDb(groupId)
  return readAccountByProfile(groupId, userProfileId)
}

/**
 * The `user-profile` an existing login belongs to, or null; the only way a self-registered teacher (no `sisId`) is adopted, not duplicated.
 * The `form.id` check matters: an account may be bound to any document, and teacher fields must not land on it.
 */
async function profileForUsername (db, groupId, username) {
  const account = await readAccountByUsername(groupId, normalizeUsername(username))
  if (!account || !account.userProfileId) return null
  try {
    const profile = await db.get(account.userProfileId)
    return (profile && profile.form && profile.form.id === 'user-profile') ? profile : null
  } catch (error) {
    return null
  }
}

/**
 * The scope entry an import stamps for a teacher, from the school her row resolved to.
 * `direction: 'up'` is deliberate: a `down` entry would move her onto the location axis and hand her every record in the school.
 * Root-first whole path with `subtree: true`; roster nodes `{level, id, label}` become scope nodes `{level, value, label}`.
 *
 * @param {Array<{level: string, id: string, label: string}>} locationPath
 * @returns {object|null} null when the row named no school -- there is nothing to record
 */
function scopeEntryFrom (locationPath = [], locationListId = 'location-list') {
  if (!locationPath.length) return null
  return {
    locationListId,
    path: locationPath.map(node => ({ level: node.level, value: node.id, label: node.label })),
    direction: 'up',
    subtree: true,
    collectedAt: false
  }
}

/**
 * The trust document as it stands, or null.
 * Read during planning too: an unchanged profile may still lack its trust document or scope, and apply only sees rows the plan kept.
 */
async function readTrust (groupId, userProfileId) {
  await ensureDevicesDb(groupId)
  return getOrNull(devicesDb(groupId), trustDocId(userProfileId))
}

/**
 * Write the trust document for a freshly imported teacher and record the place she was imported into.
 * Idempotent and never downgrades; the one exception is a `blocked` user whose row says active, who is restored to the configured `trustState`.
 * `archived` must be exactly `false` to lift a block, and the scope is checked separately from trust (`nextScope` decides what it becomes).
 *
 * @param {object} [options]
 * @param {Array} [options.locationPath] - the resolved school path; omitted, nothing is scoped
 * @param {Array<Array>} [options.locationPaths] - several schools for one person; wins over locationPath
 * @param {'default'|'assignment'|'location'} [options.syncMode] - see teacher-scope.js
 * @param {boolean} [options.addLocations] - true adds the schools, false (default) replaces them
 * @param {string} [options.locationListId] - the geographic list's own id
 * @param {boolean} [options.archived] - the profile's resulting status; exactly `false` lifts a block
 * @returns {Promise<{outcome: string, trustState: string, scope: string, redownload: boolean}>}
 */
async function ensureTrust (groupId, userProfileId, trustState = DEFAULT_TRUST_STATE, {
  locationPath = [], locationPaths, locationListId, archived, syncMode = 'default', addLocations = false
} = {}) {
  if (!IMPORTABLE_TRUST_STATES.includes(trustState)) {
    throw new Error(`roster: an import may set trust to ${IMPORTABLE_TRUST_STATES.join(' or ')}, not "${trustState}"`)
  }
  await ensureDevicesDb(groupId)
  const db = devicesDb(groupId)

  const id = trustDocId(userProfileId)
  // Decided against the document as read. The trust document has other writers (the access reconcile's
  // `accessRevision`, credential issue, the admin doors), so the write goes through `mutateDoc`, which
  // re-reads and decides again on a 409 instead of failing the row or overwriting their field.
  const first = planTrust(await getOrNull(db, id))
  if (!first.wanted) return first.result
  let seeded = false // mutateDoc calls `seed` only when the document is absent, then `change` at once
  return mutateDoc(db, id, (doc) => {
    const { wanted, result } = planTrust(seeded ? null : doc)
    seeded = false
    if (wanted) Object.assign(doc, wanted)
    return result
  }, { seed: () => { seeded = true; return {} }, label: 'the trust document' })

  function planTrust (doc) {
  // Anything already on record wins, per field. Re-importing must be safe to do at any time, and it is
  // only safe if it cannot revoke or re-grant what an administrator decided after the last run.
  const settledState = userTrustFromDoc(doc)
  const repair = trustStateNeedsRepair(doc)
  // The scope is decided by `nextScope` (teacher-scope.js), the same rule the dry-run preview used.
  const settledScope = Boolean(doc) && Array.isArray(doc.syncScope) && doc.syncScope.length > 0
  const paths = locationPaths || (locationPath.length ? [locationPath] : [])
  const fileEntries = paths.map(path => scopeEntryFrom(path, locationListId)).filter(Boolean)
  const next = nextScope({ existing: settledScope ? doc.syncScope : [], fileEntries, syncMode, addLocations })
  const writeScope = next.changed

  // THE LIFT. The single case in which a settled state does NOT win -- see `importLiftsTrust`. `=== false`
  // rather than `!archived`, so an omitted argument lifts nothing.
  const liftBlock = archived === false && importLiftsTrust(settledState, trustState)

  const scope = writeScope ? (settledScope ? 'changed' : 'stamped') : (settledScope ? 'preserved' : 'none')
  const redownload = writeScope && next.redownload
  if (settledState && !writeScope && !liftBlock && !repair) return { wanted: null, result: { outcome: 'preserved', trustState: settledState, scope, redownload } }

  const wanted = doc || { _id: trustDocId(userProfileId), type: 'user-trust', userProfileId }
  // The same state setter as `writeUserTrust`: a lift also clears the lockout's spent final drain.
  if (!settledState || liftBlock) { applyTrustState(wanted, trustState) } else if (repair) { applyTrustState(wanted, settledState) }
  if (writeScope) {
    wanted.syncScope = sanitizeScope(next.scope)
    // `syncCreatedByMe` is deliberately not written: a pinned value beats the group's sync posture
    // (`defaultSyncCreatedByMe`) forever. Nothing downstream needs it; `syncScope` is written right here.
    wanted.scopeUpdatedAt = Date.now()
  }
  return {
    wanted,
    result: {
      outcome: liftBlock ? 'unblocked' : (settledState ? 'preserved' : (doc ? 'unchanged' : 'created')),
      trustState: liftBlock ? trustState : (settledState || trustState),
      scope,
      redownload
    }
  }
  }
}

/**
 * Create the login account for a profile.
 * `mustChangePassword` is always `true` (the first password is a delivery mechanism). Never rotates an existing password.
 *
 * @returns {Promise<{outcome: 'created'|'exists', username: string, password: string|null}>} `password` only for a newly created account; never stored beyond the bcrypt hash or audited.
 */
async function ensureAccount (groupId, userProfileId, username, password) {
  const uname = normalizeUsername(username)
  const existing = await existingAccountFor(groupId, userProfileId)
  if (existing && existing.passwordHash && existing.active !== false) {
    return { outcome: 'exists', username: existing.username, password: null }
  }

  const { free, heldBy } = await usernameAvailability(groupId, uname, userProfileId)
  if (!free) {
    const error = new Error(`The username "${uname}" already belongs to another profile (${heldBy}).`)
    error.code = 'USERNAME_TAKEN'
    throw error
  }

  await ensureAccountsDb(groupId)
  const db = accountsDb(groupId)
  const doc = Object.assign(
    (existing && existing._id === accountDocId(uname)) ? existing
      : { _id: accountDocId(uname), type: 'tablet-account', createdAt: Date.now() },
    {
      username: uname,
      userProfileId,
      role: 'tablet-user',
      passwordHash: await hashPassword(String(password)),
      // Not a parameter. See above.
      mustChangePassword: true,
      active: true,
      optedOut: false,
      updatedAt: Date.now()
    }
  )

  // A previous doc under a DIFFERENT username for this same profile would be an orphan. It can only exist
  // if a username was changed outside this import path, which the import refuses to do -- so it is removed
  // rather than left, and said out loud in the log because it means something wrote a rename somewhere.
  if (existing && existing._id !== doc._id) {
    log.warn(`roster: removing a stale account row ${existing._id} for profile ${userProfileId} (${groupId})`)
    try { await db.remove(existing) } catch (error) {
      log.warn(`roster: could not remove ${existing._id}: ${error.message || error}`)
    }
  }

  await db.put(doc)
  return { outcome: 'created', username: uname, password: String(password) }
}

module.exports = {
  IMPORTABLE_TRUST_STATES,
  DEFAULT_TRUST_STATE,
  importLiftsTrust,
  usernameAvailability,
  existingAccountFor,
  profileForUsername,
  scopeEntryFrom,
  readTrust,
  ensureTrust,
  ensureAccount
}
