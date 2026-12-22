/**
 * Per-group server-side tablet-user account store (`{groupId}-accounts`), never replicated to tablets.
 * Records are `role:'tablet-user'` (no rights; data still gates on the trust + scope store); hash is bcryptjs cost 10.
 * The DB is created lazily by `ensureAccountsDb` with `_security` pinned `_admin`-only (not `default_security`).
 */
const PouchDB = require('pouchdb')
const { couchUrl } = require('../util/couch-url.js')
const bcrypt = require('bcryptjs')
const log = require('tangy-log').log
const { createServerOnlyGroupDatabase } = require('../create-group-database.js')
const { validatePasswordForGroup } = require('../password-policy.js')
const { validateNewUsername, sanitizeNewUsername, usernameProblemMessage } = require('../username-policy.js')
const { isNotFound, getOrNull, unavailable, isUnavailable, sentUnavailable } = require('../util/couch-docs.js')

function accountsDb (groupId) {
  return new PouchDB(couchUrl(`${groupId}-accounts`))
}

// Improved SP1 — ensure the server-only account store exists with `_admin`-only `_security` before
// the first write. Idempotent (PUT db when absent + PUT `_security`); called from the write paths so
// a fresh group's store is locked down deterministically without any SP2/module involvement.
async function ensureAccountsDb (groupId) {
  try {
    await createServerOnlyGroupDatabase(groupId, '-accounts')
  } catch (e) {
    log.warn(`ensureAccountsDb(${groupId}) could not pin _security: ${e.message || e}`)
  }
}

// Usernames are case-insensitive for login; the doc id normalizes to lowercase so a username is
// unique within the group regardless of case.
function normalizeUsername (username) { return String(username || '').trim().toLowerCase() }

/**
 * The canonical id for an identity, the one thing uniqueness is enforced on.
 * Sanitize (trim, whitespace to underscore, lower-case), not normalize, so reads match writes.
 * Not sufficient alone: legacy ids may hold a space, so `readAccountByUsername` also tries the name as stored.
 */
function accountDocId (username) { return `account:${sanitizeNewUsername(username)}` }

/**
 * The spelling to show her: what she typed, minus surrounding whitespace.
 * Kept alongside the canonical id (the device adopts this name); case is hers to keep, login folds it.
 */
function displayUsername (username) { return String(username || '').trim() }

async function hashPassword (password) {
  const salt = await bcrypt.genSalt(10)
  return bcrypt.hash(password, salt)
}

/**
 * EVERY account document bound to a profile (small DB scan). `[]` only when the store does not exist;
 * any other failure throws 503 `accounts_read_failed` -- an unreadable store is not an empty one.
 * A profile can carry more than one account, so any act on "her login" (a block) must reach all of them.
 */
async function readAccountsByProfile (groupId, userProfileId) {
  try {
    const r = await accountsDb(groupId).allDocs({ include_docs: true })
    return r.rows.map(x => x.doc).filter(d => d && d.type === 'tablet-account' && d.userProfileId === userProfileId)
  } catch (e) {
    if (isNotFound(e)) { return [] }
    throw unavailable('accounts_read_failed', e)
  }
}

/**
 * The first account bound to a profile, or null. Throws 503 when the store cannot be read.
 * For read paths only; anything that writes a decision about her login must use `readAccountsByProfile`.
 */
async function readAccountByProfile (groupId, userProfileId) {
  return (await readAccountsByProfile(groupId, userProfileId))[0] || null
}

/**
 * The account for a username (O(1) by doc id), or null when neither id exists. Any other failure
 * throws 503 `accounts_read_failed`: writers read null as "this name is free", so an outage must not answer null.
 * Tries the canonical id first, then the name as stored (legacy ids can hold a space); both are required.
 */
async function readAccountByUsername (groupId, username) {
  const db = accountsDb(groupId)
  const canonical = accountDocId(username)
  const read = async (id) => {
    try { return await getOrNull(db, id) } catch (e) { throw unavailable('accounts_read_failed', e) }
  }
  const found = await read(canonical)
  if (found) { return found }
  // Not under the canonical id — try as stored.
  const legacy = `account:${normalizeUsername(username)}`
  if (legacy === canonical) { return null }
  return read(legacy)
}

/**
 * Verify a presented password against the stored bcrypt hash. Returns `{ ok, account }`. `ok` is
 * false for a missing/disabled/password-less account. Exported for the later D66 login route; the
 * account being valid still grants NOTHING until trust+scope are resolved separately.
 */
async function verifyAccountPassword (groupId, username, password) {
  const account = await readAccountByUsername(groupId, username)
  if (!account || account.active === false || !account.passwordHash) { return { ok: false, account } }
  try {
    const ok = await bcrypt.compare(String(password || ''), account.passwordHash)
    return { ok, account }
  } catch (e) {
    // Still a refusal -- nothing is proven -- but a stored hash bcrypt cannot read is a damaged
    // account, not a mistyped password, and it must reach the log.
    log.error(`verifyAccountPassword(${groupId}/${account._id}): bcrypt could not check the stored hash: ${e.message || e}`)
    return { ok: false, account }
  }
}

function publicStatus (account) {
  if (!account) { return { exists: false } }
  return {
    exists: true,
    username: account.username,
    userProfileId: account.userProfileId,
    role: account.role || 'tablet-user',
    active: account.active !== false,
    mustChangePassword: account.mustChangePassword === true,
    hasPassword: !!account.passwordHash,
    // D73 identity model — the OPTIONAL external identity (OAuth join key / merge signal). Never the
    // password; `sub`/`email` are safe to surface to an admin view. null when unset (the common case).
    externalIdentity: account.externalIdentity || null
  }
}

// GET /app/:groupId/user/:userProfileId/account
//   Admin view: the tablet-login account bound to this profile (never the hash). exists=false when
//   none is provisioned. Drives the "Central tablet login account" card on the Sync-Scope screen.
async function getAccount (req, res) {
  const { groupId, userProfileId } = req.params
  try {
    const account = await readAccountByProfile(groupId, userProfileId)
    res.send({ ok: true, ...publicStatus(account) })
  } catch (e) {
    if (sentUnavailable(res, e)) { return }
    log.error(e)
    res.status(500).send({ error: 'get_account_failed' })
  }
}

// POST /app/:groupId/user/:userProfileId/account   { username, password }
//   Admin creates (or replaces) the tablet-login account; flagged mustChangePassword (forced change on first login).
//   One account per profile: if the username changes, the old doc is removed (id is keyed on username).
async function upsertAccount (req, res) {
  const { groupId, userProfileId } = req.params
  const { username, password } = req.body || {}
  // A NEW name has to satisfy the character rule; `uname` is the sanitized form (spaces underscored,
  // lower-cased) that everything downstream stores and looks up by.
  const named = validateNewUsername(username)
  // `error` stays the machine reason the editor already switches on; `message` is the sentence a
  // person reads, and it names the character that refused the name (finding 85(b)). Sending it is
  // what stops the editor holding its own copy of the rule in words.
  if (!named.ok) { return res.status(400).send({ error: named.reason, message: usernameProblemMessage(named) }) }
  const uname = named.username
  { const pw = await validatePasswordForGroup(groupId, password); if (!pw.ok) { return res.status(400).send({ error: pw.reason }) } }
  try {
    await ensureAccountsDb(groupId)
    const db = accountsDb(groupId)
    // Username must be free (or already this profile's). RAW name — see `readAccountByUsername`: a
    // pre-sanitized argument cannot reach a legacy account whose id holds a space.
    const existingByName = await readAccountByUsername(groupId, username)
    if (existingByName && existingByName.userProfileId && existingByName.userProfileId !== userProfileId) {
      return res.status(409).send({ error: 'username_taken' })
    }
    // If this profile already has an account under a DIFFERENT username, remove it (rename).
    const existingByProfile = await readAccountByProfile(groupId, userProfileId)
    // THE OLD LOGIN GOES FIRST, AND A FAILED REMOVE STOPS THE RENAME. Writing the new row after a
    // failed remove left two live logins on one profile and answered success. Zero logins after a
    // failed write below is the safe half: the admin presses Save again.
    if (existingByProfile && existingByProfile._id !== accountDocId(uname)) {
      try { await db.remove(existingByProfile) } catch (e) { throw unavailable('account_rename_failed', e) }
    }
    const passwordHash = await hashPassword(String(password))
    const doc = existingByName || { _id: accountDocId(uname), type: 'tablet-account', createdAt: Date.now() }
    doc.username = displayUsername(username)
    doc.userProfileId = userProfileId
    doc.role = 'tablet-user'
    doc.passwordHash = passwordHash
    doc.mustChangePassword = true
    doc.active = true
    doc.updatedAt = Date.now()
    await db.put(doc)
    res.send({ ok: true, ...publicStatus(doc) })
  } catch (e) {
    if (sentUnavailable(res, e)) { return }
    log.error(e)
    res.status(500).send({ error: 'upsert_account_failed' })
  }
}

// POST /app/:groupId/user/:userProfileId/account/reset   { password? }
//   Admin password reset. Sets mustChangePassword; a supplied temporary password replaces the hash,
//   otherwise the current hash stays and the user must set a new one at next login.
async function resetAccountPassword (req, res) {
  const { groupId, userProfileId } = req.params
  const { password } = req.body || {}
  try {
    // Every row, not the first: either account signs her in. The policy check runs once before any write,
    // so a refused password cannot leave half the rows rotated.
    const accounts = await readAccountsByProfile(groupId, userProfileId)
    if (!accounts.length) { return res.status(404).send({ error: 'account_not_found' }) }
    let passwordHash = null
    if (password) {
      const pw = await validatePasswordForGroup(groupId, password); if (!pw.ok) { return res.status(400).send({ error: pw.reason }) }
      passwordHash = await hashPassword(String(password))
    }
    const db = accountsDb(groupId)
    for (const account of accounts) {
      if (passwordHash) { account.passwordHash = passwordHash }
      account.mustChangePassword = true
      account.updatedAt = Date.now()
      await db.put(account)
    }
    res.send({ ok: true, accountsUpdated: accounts.length, ...publicStatus(accounts[0]) })
  } catch (e) {
    if (sentUnavailable(res, e)) { return }
    log.error(e)
    res.status(500).send({ error: 'reset_account_failed' })
  }
}

// POST /app/:groupId/user/:userProfileId/account/set-active   { active }
//   Enable/disable the account (D67 revoke = disable, not delete — history/binding survives and a
//   re-enable needs no password re-entry). A disabled account fails password verification outright.
async function setAccountActive (req, res) {
  const { groupId, userProfileId } = req.params
  const active = (req.body || {}).active !== false
  try {
    // Every row, both directions: disabling or re-enabling only one of her accounts leaves a door open or shut.
    const accounts = await readAccountsByProfile(groupId, userProfileId)
    if (!accounts.length) { return res.status(404).send({ error: 'account_not_found' }) }
    const db = accountsDb(groupId)
    for (const account of accounts) {
      account.active = active
      account.updatedAt = Date.now()
      await db.put(account)
    }
    res.send({ ok: true, accountsUpdated: accounts.length, ...publicStatus(accounts[0]) })
  } catch (e) {
    if (sentUnavailable(res, e)) { return }
    log.error(e)
    res.status(500).send({ error: 'set_account_active_failed' })
  }
}

/**
 * Consented, self-service account provisioning (distinct from admin `upsertAccount`): the password is
 * one the user already knows, so `mustChangePassword:false`. Idempotent: an active account is never clobbered;
 * an opted-out or disabled doc is upgraded. Called from device-credential-issue.js on `accountPassword`.
 */
async function provisionConsentedAccount (groupId, userProfileId, username, password, externalIdentity, { mayRotateTempPassword = false } = {}) {
  // `uname` is the canonical form `accountDocId` builds from. Runs at every login, so a name that
  // predates the character rule must keep resolving: the rule may refuse a new registration, never an existing user.
  const uname = sanitizeNewUsername(username)
  if (!uname || !userProfileId) { return { ok: false, reason: 'missing_identity' } }
  { const pw = await validatePasswordForGroup(groupId, password); if (!pw.ok) { return { ok: false, reason: pw.reason } } }
  try {
    await ensureAccountsDb(groupId)
    const db = accountsDb(groupId)
    // A username taken by a different profile is a hard stop (never rebind someone else's login), but we
    // still report this profile's own account name so the device can adopt it.
    // Pass the raw name, not `uname`: a pre-sanitized argument loses the space that the legacy-id read looks for.
    const existingByName = await readAccountByUsername(groupId, username)
    if (existingByName && existingByName.userProfileId && existingByName.userProfileId !== userProfileId) {
      const own = await readAccountByProfile(groupId, userProfileId)
      return { ok: false, reason: 'username_taken', profileUsername: (own && own.username) || null }
    }
    const existing = existingByName || await readAccountByProfile(groupId, userProfileId)
    // A deactivated account is an admin decision: reactivation is `setAccountActive` only, never re-registration.
    // An opt-out (`optedOut`) also leaves `active:false` but is the user's own act; it carries no hash and reserves nothing.
    if (existing && existing.active === false && existing.passwordHash && existing.optedOut !== true) {
      return { ok: false, reason: 'account_deactivated', profileUsername: existing.username || null }
    }
    if (existing && existing.active !== false && existing.passwordHash) {
      // The profile's existing account may carry a different username than the device registered under:
      // always name the account we matched, never a bare `ok`.
      // A bcrypt exception is not "a different password"; it must not reach the temp-password rotation below.
      let matches = false
      try { matches = await bcrypt.compare(String(password), existing.passwordHash) } catch (e) {
        log.error(`provisionConsentedAccount(${groupId}/${existing._id}): bcrypt could not check the stored hash: ${e.message || e}`)
        return { ok: false, reason: 'password_check_failed', profileUsername: existing.username || null }
      }
      // The presented password IS the stored one: nothing to adopt, and a `mustChangePassword` set by
      // an admin must survive — the user typing the temp password is exactly who that flag is for.
      if (matches) {
        return { ok: true, created: false, adopted: sanitizeNewUsername(existing.username) !== uname, ...publicStatus(existing) }
      }
      // A different password is where an account takeover would live: the caller proves only that it holds the
      // profile, not the account password. Only an admin/import temp password (`mustChangePassword`) may be
      // replaced from here; a self-chosen account is refused (rotate via the force-change screen).
      // run-5 #8: and only by a caller that PROVED the profile (the issue ended `trusted`). A profile id
      // plus the upload token or entry code is not proof; that caller signs in with the temp password.
      if (existing.mustChangePassword === true && mayRotateTempPassword === true) {
        existing.passwordHash = await hashPassword(String(password))
        existing.mustChangePassword = false
        existing.updatedAt = Date.now()
        await db.put(existing)
        return { ok: true, created: false, adopted: sanitizeNewUsername(existing.username) !== uname, rotated: true, ...publicStatus(existing) }
      }
      return { ok: false, reason: 'password_mismatch', profileUsername: existing.username || null }
    }
    // Only a genuinely NEW name is judged. Everything above this line either returned or found a doc
    // that already belongs to this person, and a name already in the field cannot be remedied.
    if (!existing) {
      const named = validateNewUsername(username)
      if (!named.ok) { return { ok: false, reason: named.reason } }
    }
    // Rename guard mirrors upsertAccount: if this profile had a doc under a different username, drop it
    // FIRST, and stop when that fails -- never two live logins on one profile.
    if (existing && existing._id !== accountDocId(uname)) {
      try { await db.remove(existing) } catch (e) { throw unavailable('account_rename_failed', e) }
    }
    const doc = (existing && existing._id === accountDocId(uname)) ? existing : { _id: accountDocId(uname), type: 'tablet-account', createdAt: Date.now() }
    doc.username = displayUsername(username)
    doc.userProfileId = userProfileId
    doc.role = 'tablet-user'
    doc.passwordHash = await hashPassword(String(password))
    doc.mustChangePassword = false     // self-chosen password — no force-change (unlike admin upsert)
    doc.active = true
    doc.optedOut = false
    doc.consentedAt = Date.now()
    // D73: OPTIONAL external identity (OAuth join key / merge signal), stored as data only — no
    // behavior hangs off it yet. Merged, never cleared, so a later OAuth link can add it.
    if (externalIdentity && typeof externalIdentity === 'object') {
      doc.externalIdentity = Object.assign({}, doc.externalIdentity, externalIdentity)
    }
    doc.updatedAt = Date.now()
    await db.put(doc)
    // `adopted:false` is stated, not left undefined — the caller branches on it, and an absent field
    // reads as "no opinion" exactly where a definite "no" is what we mean.
    return { ok: true, created: !(existing && existing.passwordHash), adopted: false, ...publicStatus(doc) }
  } catch (e) {
    log.error(e)
    // The outage code (`accounts_read_failed`, `account_rename_failed`) when there is one, so the
    // device can tell "try again" from a refusal.
    return { ok: false, reason: isUnavailable(e) ? e.code : 'provision_failed' }
  }
}

/**
 * The user changes their own password at a forced change: verifies the current/temp password, replaces it,
 * clears the flag. Returns `{ ok, account, reason }`: `invalid_credentials`, `password_too_short`, `password_unchanged`.
 * Grants nothing on its own; the caller completes the login.
 */
async function changeAccountPassword (groupId, username, currentPassword, newPassword) {
  { const pw = await validatePasswordForGroup(groupId, newPassword); if (!pw.ok) { return { ok: false, reason: pw.reason } } }
  const { ok, account } = await verifyAccountPassword(groupId, username, currentPassword)
  if (!ok || !account) { return { ok: false, reason: 'invalid_credentials' } }
  if (String(currentPassword) === String(newPassword)) { return { ok: false, reason: 'password_unchanged' } }
  try {
    account.passwordHash = await hashPassword(String(newPassword))
    account.mustChangePassword = false
    account.updatedAt = Date.now()
    await accountsDb(groupId).put(account)
    return { ok: true, account }
  } catch (e) {
    log.error(e)
    return { ok: false, reason: 'change_failed' }
  }
}

/**
 * Record that a user opted out of cross-device login: a password-less inactive marker doc (no-op if an
 * active account exists). `provisionConsentedAccount` upgrades it if the user enables later.
 */
async function recordAccountOptOut (groupId, userProfileId, username) {
  const uname = normalizeUsername(username)
  if (!uname || !userProfileId) { return { ok: false } }
  try {
    await ensureAccountsDb(groupId)
    const db = accountsDb(groupId)
    const existing = await readAccountByUsername(groupId, uname) || await readAccountByProfile(groupId, userProfileId)
    if (existing && existing.active !== false && existing.passwordHash) { return { ok: true, noop: true } }
    const doc = (existing && existing._id === accountDocId(uname)) ? existing : { _id: accountDocId(uname), type: 'tablet-account', createdAt: Date.now() }
    doc.username = displayUsername(username)
    doc.userProfileId = userProfileId
    doc.role = 'tablet-user'
    doc.active = false
    doc.optedOut = true
    doc.updatedAt = Date.now()
    await db.put(doc)
    return { ok: true }
  } catch (e) {
    log.warn(`recordAccountOptOut(${groupId}/${userProfileId}) failed: ${e.message || e}`)
    return { ok: false, reason: isUnavailable(e) ? e.code : 'opt_out_failed' }
  }
}

/**
 * D71 — the consent state the credential issuer needs to decide whether to OFFER the migration popup.
 * `{ hasActiveAccount, optedOut }`. Absent DB / doc ⇒ both false ⇒ offer allowed. An unreadable store
 * throws; both callers catch it and withhold the offer.
 */
async function readAccountConsentState (groupId, userProfileId) {
  const account = await readAccountByProfile(groupId, userProfileId)
  return {
    hasActiveAccount: !!(account && account.active !== false && account.passwordHash),
    optedOut: !!(account && account.optedOut === true)
  }
}

// GET /app/:groupId/account/username-available?username=...
//   D66 prerequisite — server-side username uniqueness. Is a username free to REGISTER a NEW account
//   in this group? `available:false` + `hasAccount:true` lets the wizard say "that username is taken
//   — Sign in instead?" and steer a returning user to the D66 login path instead of minting a
//   duplicate profile. Device-facing (upload token). A bare opt-out marker (no passwordHash) does NOT
//   reserve the name. An unreadable store answers 503, never `available:true`.
/**
 * Finding 121: is this name bound on a tablet to ANOTHER profile? A personal-code registration has no
 * account row until her central account exists, but `credential/issue` records the name on the device
 * (`authorizedUsers[]`) at once -- refused attempts too, and those are real people holding the name.
 * Names are stored raw by issue and normalised elsewhere, so both sides are normalised here.
 * ponytail: a full scan of `{group}-devices` per probe; a view keyed on the normalised username is the
 * upgrade if groups grow past a few thousand devices.
 */
async function nameBoundOnDevice (groupId, uname, exceptProfileId) {
  let rows
  try {
    rows = (await new PouchDB(couchUrl(`${groupId}-devices`)).allDocs({ include_docs: true })).rows
  } catch (e) {
    if (isNotFound(e)) { return false }
    throw e
  }
  return rows.some(({ doc }) => doc && doc.type === 'improved-device' && Array.isArray(doc.authorizedUsers) &&
    doc.authorizedUsers.some(u => u && normalizeUsername(u.username) === uname &&
      !(exceptProfileId && u.userProfileId === exceptProfileId)))
}

async function usernameAvailable (req, res) {
  const { groupId } = req.params
  const username = (req.query && req.query.username) || (req.body && req.body.username)
  const uname = normalizeUsername(username)
  if (!uname) { return res.status(400).send({ error: 'username_required' }) }
  try {
    const account = await readAccountByUsername(groupId, uname)
    // `userProfileId` is advisory: it only lets a profile's own second tablet keep its name.
    const exceptProfileId = (req.query && req.query.userProfileId) || (req.body && req.body.userProfileId) || ''
    const taken = !!(account && account.passwordHash) || await nameBoundOnDevice(groupId, uname, exceptProfileId)
    const hasAccount = !!(account && account.active !== false && account.passwordHash)
    res.send({ ok: true, available: !taken, hasAccount })
  } catch (e) {
    if (sentUnavailable(res, e)) { return }
    log.warn(`usernameAvailable(${groupId}/${uname}) failed: ${e.message || e}`)
    res.status(500).send({ error: 'username_available_failed' })
  }
}

// GET /app/:groupId/device/:deviceId/account/status?username=...
//   Device-facing probe: does the account for `username` now require a password change (admin Reset)?
//   Never takes the password or returns the hash. Absent account is exists:false; an unreadable store answers 503.
async function accountStatus (req, res) {
  const { groupId } = req.params
  const username = (req.query && req.query.username) || (req.body && req.body.username)
  const uname = normalizeUsername(username)
  if (!uname) { return res.status(400).send({ error: 'username_required' }) }
  try {
    const account = await readAccountByUsername(groupId, uname)
    if (!account) { return res.send({ ok: true, exists: false }) }
    res.send({
      ok: true,
      exists: true,
      active: account.active !== false,
      mustChangePassword: account.mustChangePassword === true,
      updatedAt: account.updatedAt || account.createdAt || 0
    })
  } catch (e) {
    if (sentUnavailable(res, e)) { return }
    log.warn(`accountStatus(${groupId}/${uname}) failed: ${e.message || e}`)
    res.status(500).send({ error: 'account_status_failed' })
  }
}

module.exports = {
  getAccount, upsertAccount, resetAccountPassword, setAccountActive, usernameAvailable, accountStatus,
  // seams for later slices (D66 login / D67 auto-provision):
  readAccountByProfile, readAccountByUsername, verifyAccountPassword, hashPassword, accountsDb, accountDocId, normalizeUsername,
  // Exported for the roster teacher import. Call before ANY use of `accountsDb` on a group that may lack one:
  // the bare PouchDB constructor (even a read) creates the DB with `default_security`, not the `_admin`-only pin.
  ensureAccountsDb,
  // D71 cross-device central login (consented self-service provisioning):
  readAccountsByProfile,
  provisionConsentedAccount, recordAccountOptOut, readAccountConsentState,
  // D67a device-facing force-change (user rotates an admin-set temp password):
  changeAccountPassword
}
