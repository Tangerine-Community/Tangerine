/**
 * Sign-in codes: bulk registration credentials for a group's tablet users (core, not the roster module).
 * Minted codes are random, single-use and revocable (`codeSource: 'claimField'` reuses the weaker claim value).
 * The code never touches the profile (it replicates): it lives on `user-trust:<id>` in `{groupId}-devices`.
 */

const crypto = require('crypto')
const log = require('tangy-log').log
const DB = require('../db.js')
const {
  readImprovedSyncConfig, devicesDb, ensureDevicesDb, trustDocId, writeUserToken
} = require('./device-credential-issue.js')
const { readUserProfiles } = require('../util/read-user-profiles.js')
const { isTrustDoc, trustDocOwner } = require('./device-credential-issue-doc-readers')

/**
 * The alphabet a code is drawn from: no `0/O`, no `1/I/L` (misreadable off paper), no vowels (no accidental words).
 */
const CODE_ALPHABET = '23456789BCDFGHJKMNPQRSTVWXYZ'

/** How many characters a minted code carries. 28^8 is ~3.8e11 -- unguessable, and one short line on a slip. */
const CODE_LENGTH = 8

/**
 * A short, random, human-typeable code; `crypto.randomInt`, never `Math.random` (predictable codes defeat minting).
 */
function generateCode () {
  let out = ''
  for (let i = 0; i < CODE_LENGTH; i++) {
    out += CODE_ALPHABET[crypto.randomInt(CODE_ALPHABET.length)]
  }
  return out
}

/** One input's value off a stored form response, or undefined. */
function readInput (doc, name) {
  for (const item of ((doc && doc.items) || [])) {
    for (const input of (item.inputs || [])) {
      if (input && input.name === name) { return input.value }
    }
  }
  return undefined
}

/**
 * A display name for the slip; the identity form is per-deployment content, so try the shapes in the wild.
 */
function nameOf (doc) {
  for (const single of ['name', 'display_name', 'full_name']) {
    const value = readInput(doc, single)
    if (typeof value === 'string' && value.trim()) { return value.trim() }
  }
  const parts = [readInput(doc, 'first_name'), readInput(doc, 'last_name')]
    .filter(part => typeof part === 'string' && part.trim())
    .map(part => part.trim())
  return parts.length ? parts.join(' ') : undefined
}

/**
 * The deepest location LABEL, for filing a stack of paper by school.
 *
 * `doc.location` holds routing ids, which tell whoever hands out the slips nothing. The `location` input
 * beside it carries the same path with labels. Falls back to the id -- filed under a code beats unfiled.
 */
function placeOf (doc) {
  const path = readInput(doc, 'location')
  if (Array.isArray(path) && path.length) {
    const deepest = path[path.length - 1]
    if (deepest && deepest.label) { return deepest.label }
  }
  const map = doc && doc.location
  if (map && typeof map === 'object') {
    const values = Object.values(map).filter(Boolean)
    if (values.length) { return values[values.length - 1] }
  }
  return undefined
}

/**
 * A profile that stands for a process rather than a person (the roster import's own account); core reads
 * the marker and does not know who writes it.
 */
function isServiceAccount (doc) {
  return doc.serviceAccount === true || doc.rosterServiceAccount === true
}

/**
 * Every user profile in the group that stands for a person. The read is in `util/read-user-profiles.js`
 * (never `responsesByFormId` + `include_docs`); the service-account filter stays here.
 */
async function readProfiles (db, groupId) {
  const docs = await readUserProfiles(db, groupId)
  return docs.filter(doc => doc && !isServiceAccount(doc))
}

/**
 * The `{groupId}-devices` store, read once: trust docs keyed by profile, and profiles on a registered device
 * (`improved-device.authorizedUsers`; "confirmed" means on a tablet, not "has a code"). Never throws.
 */
async function readDevicesStore (groupId) {
  const trustByProfile = new Map()
  const confirmedUserIds = new Set()
  try {
    const result = await devicesDb(groupId).allDocs({ include_docs: true })
    for (const row of (result.rows || [])) {
      const doc = row.doc
      if (!doc) { continue }
      if (isTrustDoc(doc)) {
        trustByProfile.set(trustDocOwner(doc), doc)
      } else if (doc.type === 'improved-device' && Array.isArray(doc.authorizedUsers)) {
        for (const u of doc.authorizedUsers) { if (u && u.userProfileId) { confirmedUserIds.add(u.userProfileId) } }
      }
    }
  } catch (error) {
    log.warn(`registration-codes: could not read the devices store on ${groupId}: ${error.message || error}`)
  }
  return { trustByProfile, confirmedUserIds }
}

/**
 * What state this user's code is in: `none` (never issued), `issued` (live, unspent), `used` (spent by registering;
 * reusable codes never reach it), `revoked` (needs an explicit re-issue). `used` and `none` must stay distinct.
 *
 * @returns {'none'|'issued'|'used'|'revoked'}
 */
function codeStateOf (trust) {
  if (!trust || !trust.registrationToken) { return 'none' }
  if (trust.registrationTokenRevoked === true) { return 'revoked' }
  if (trust.registrationTokenActive === false) { return 'used' }
  return 'issued'
}

/**
 * Who has a code, who does not, and which claim values collide (the resolver refuses an ambiguous code,
 * so the duplicate report is where an administrator sees it before a teacher cannot register).
 *
 * @returns {Promise<{claimField, users, needing, holding, duplicates}>} `users` carries every profile with
 *   `hasCode` and its claim value; `duplicates` groups the claim values held by more than one user.
 */
async function listRegistrationCodes (db, groupId) {
  const config = await readImprovedSyncConfig(groupId)
  const claimField = config && String(config.registrationClaimField || '').trim()
  const profiles = await readProfiles(db, groupId)
  const { trustByProfile, confirmedUserIds } = await readDevicesStore(groupId)

  const users = profiles.map(doc => {
    const claimValue = claimField ? readInput(doc, claimField) : undefined
    const codeState = codeStateOf(trustByProfile.get(doc._id))
    return {
      userProfileId: doc._id,
      name: nameOf(doc),
      place: placeOf(doc),
      claimValue: claimValue === undefined || claimValue === null ? undefined : String(claimValue),
      codeState,
      // Imported by the roster (stamped `rosterTeacher`), vs. someone who self-registered or was created
      // by hand. Lets a run target only imported people, so a self-registered profile is never handed a
      // code by accident.
      fromRoster: doc.rosterTeacher === true,
      // On a registered device already (listed on an `improved-device`), so they are through the door --
      // as opposed to an imported profile nobody has signed in yet. A column and filter on the screen.
      confirmed: confirmedUserIds.has(doc._id),
      // Every ancestor id from the location map. A location filter matches ANY of these, so picking a
      // district targets every school under it (the map already carries all ancestors -- and-below free).
      locationIds: (doc.location && typeof doc.location === 'object')
        ? Object.values(doc.location).filter(Boolean).map(String) : [],
      // Kept as the older name for anything already reading it: "holds paper that still works".
      hasCode: codeState === 'issued',
      // Filled in below, once every claim value has been seen. A row carries its own verdict so the
      // screen can mark the offending people in the list itself, rather than only in a panel above it.
      duplicateClaimValue: false
    }
  })

  const byClaimValue = new Map()
  for (const user of users) {
    if (!user.claimValue) { continue }
    const seen = byClaimValue.get(user.claimValue) || []
    seen.push(user)
    byClaimValue.set(user.claimValue, seen)
  }
  const duplicates = []
  for (const [claimValue, sharing] of byClaimValue) {
    if (sharing.length > 1) {
      for (const user of sharing) { user.duplicateClaimValue = true }
      duplicates.push({
        claimValue,
        users: sharing.map(user => ({ userProfileId: user.userProfileId, name: user.name, place: user.place }))
      })
    }
  }

  // Distinct location nodes (every level) with labels, so a UI can offer a location filter. The id comes
  // from the location input path; matching it against a user's `locationIds` gives and-below for free.
  const locationCatalog = new Map()
  for (const doc of profiles) {
    const path = readInput(doc, 'location')
    if (!Array.isArray(path)) { continue }
    for (const node of path) {
      if (!node || !node.value) { continue }
      const id = String(node.value)
      const entry = locationCatalog.get(id) || { id, label: node.label || id, count: 0 }
      entry.count++
      locationCatalog.set(id, entry)
    }
  }

  const counting = state => users.filter(user => user.codeState === state).length
  return {
    claimField: claimField || null,
    users,
    locations: [...locationCatalog.values()].sort((a, b) => String(a.label).localeCompare(String(b.label))),
    // "New users only" is this number: whoever was NEVER issued one. A teacher who registered by hand
    // after the last issuing round shows up here and nowhere else. Deliberately NOT "has no live
    // code" -- that would sweep in everyone who already used theirs, which is the opposite of new.
    needing: counting('none'),
    holding: counting('issued'),
    // The evidence half of the screen: who actually walked up to a tablet and registered.
    used: counting('used'),
    revoked: counting('revoked'),
    duplicates
  }
}

/**
 * Mint a code for every user who has none.
 *
 * @param {object} [options]
 * @param {boolean} [options.dryRun=true] - defaults to true: a live run writes secrets that must be printed and handed out.
 * @param {boolean} [options.reusable=false] - a code that keeps working after use (single-use otherwise).
 * @param {string[]} [options.userProfileIds] - restrict to these users; absent, everyone who needs one.
 * @param {boolean} [options.replace=false] - rotate `issued` and `revoked` codes (never a used one; used are reported as skipped).
 * @param {boolean} [options.replaceUsed=false] - second key: also rotate USED codes, re-opening registration for the registered.
 * @param {'minted'|'claimField'} [options.codeSource='minted'] - `claimField` is the weak mode (guessable staff number), never the default.
 * @param {boolean} [options.rosterOnly=false] - mint only for roster-imported profiles (`rosterTeacher`); others reported `not_from_roster`.
 * @param {string} [options.locationId] - restrict to one location node and everything under it; others reported `not_in_location`.
 * @param {string[]} [options.excludeUserProfileIds] - drop these people from the run, reported as `excluded`.
 *
 * @returns {Promise<object>} the listing, plus `codes[]` carrying each value ONCE (existing codes are never read back out).
 */
async function mintRegistrationCodes (db, groupId, {
  dryRun = true, reusable = false, userProfileIds, replace = false, replaceUsed = false, codeSource = 'minted',
  rosterOnly = false, locationId = null, excludeUserProfileIds
} = {}) {
  const listing = await listRegistrationCodes(db, groupId)
  const wanted = Array.isArray(userProfileIds) && userProfileIds.length ? new Set(userProfileIds) : null
  const excluded = Array.isArray(excludeUserProfileIds) && excludeUserProfileIds.length
    ? new Set(excludeUserProfileIds) : null
  const fromClaimField = codeSource === 'claimField'

  // States this run may write over: `none` always; `replace` adds `issued` and `revoked`; `replaceUsed` adds
  // `used` (grants a second registration), kept separate so lost slips never mean "everyone may register again".
  const replaceable = new Set(['none'])
  if (replace === true) { replaceable.add('issued').add('revoked') }
  if (replaceUsed === true) { replaceable.add('used') }

  const inScope = listing.users.filter(user => !wanted || wanted.has(user.userProfileId))
  // `rosterOnly` excludes self-registered / hand-created profiles (no `rosterTeacher` marker), so a
  // bulk mint touches only people the roster imported. `locationId` narrows to one place (and everything
  // under it, since the location map carries all ancestors). Excluded people are reported, never silent.
  const wantLocation = locationId ? String(locationId) : null
  const inLocation = user => !wantLocation || user.locationIds.includes(wantLocation)
  const notExcluded = user => !excluded || !excluded.has(user.userProfileId)
  const isTarget = user => (!rosterOnly || user.fromRoster) && inLocation(user) &&
    notExcluded(user) && replaceable.has(user.codeState)
  const targets = inScope.filter(isTarget)

  // Held-back users are named in the report, not silently omitted (a used code means she already registered).
  const heldBack = inScope
    .filter(user => !isTarget(user))
    .map(user => ({
      userProfileId: user.userProfileId,
      name: user.name,
      reason: (rosterOnly && !user.fromRoster) ? 'not_from_roster'
        : (wantLocation && !inLocation(user)) ? 'not_in_location'
        : !notExcluded(user) ? 'excluded'
        : user.codeState === 'used' ? 'already_used' : `not_replacing_${user.codeState}`
    }))

  const summary = Object.assign({}, listing, {
    dryRun: dryRun !== false,
    codeSource: fromClaimField ? 'claimField' : 'minted',
    replacing: replace === true,
    replacingUsed: replaceUsed === true,
    rosterOnly: rosterOnly === true,
    locationId: wantLocation,
    targeted: targets.length,
    minted: 0,
    failed: 0,
    skipped: [],
    heldBack,
    codes: [],
    // The dry run names everyone who WOULD receive one. A count cannot tell an operator whether it is the
    // right people, and they are the ones who have to carry the paper to them.
    wouldReceive: targets.map(user => ({
      userProfileId: user.userProfileId, name: user.name, place: user.place, claimValue: user.claimValue
    }))
  })
  if (summary.dryRun) { return summary }

  await ensureDevicesDb(groupId)
  // Claim values shared by more than one user, so `claimField` mode can refuse them by name. Minting the
  // same code for two people would make every one of their registrations ambiguous, and the resolver --
  // correctly -- would then refuse BOTH of them.
  const collidingValues = new Set(listing.duplicates.map(entry => entry.claimValue))

  for (const user of targets) {
    let code
    if (fromClaimField) {
      if (!user.claimValue) {
        summary.skipped.push({ userProfileId: user.userProfileId, name: user.name, reason: 'no_claim_value' })
        continue
      }
      if (collidingValues.has(user.claimValue)) {
        summary.skipped.push({ userProfileId: user.userProfileId, name: user.name, reason: 'claim_value_shared' })
        continue
      }
      code = user.claimValue
    } else {
      code = generateCode()
    }
    try {
      await writeUserToken(groupId, user.userProfileId, { token: code, active: true, reusable, revoked: false })
      summary.minted++
      summary.codes.push({
        userProfileId: user.userProfileId,
        name: user.name,
        place: user.place,
        claimValue: user.claimValue,
        code
      })
    } catch (error) {
      // One user's failed mint costs her a slip, not everybody else theirs.
      log.warn(`registration-codes: could not mint for ${user.userProfileId} (${groupId}): ${error.message || error}`)
      summary.failed++
    }
  }
  return summary
}

/**
 * Every live code in the group, PLAINTEXT, for an admin backup (the lookup the mint path refuses to be);
 * gated on `can_access_security`, a separate explicit call, never part of the listing. Live = issued/unspent,
 * or reusable and not revoked; spent single-use codes are omitted.
 */
async function exportLiveCodes (db, groupId) {
  const listing = await listRegistrationCodes(db, groupId)
  const { trustByProfile } = await readDevicesStore(groupId)
  const byId = new Map(listing.users.map(user => [user.userProfileId, user]))
  const codes = []
  for (const [profileId, trust] of trustByProfile) {
    const token = trust && trust.registrationToken
    if (!token) { continue }
    if (trust.registrationTokenRevoked === true) { continue }
    // active === false is a spent single-use code, UNLESS it is reusable (which does not spend on use).
    if (trust.registrationTokenActive === false && trust.registrationTokenReusable !== true) { continue }
    const user = byId.get(profileId) || {}
    codes.push({
      userProfileId: profileId,
      name: user.name,
      place: user.place,
      claimValue: user.claimValue,
      code: String(token),
      reusable: trust.registrationTokenReusable === true
    })
  }
  return { count: codes.length, codes }
}

// GET /app/:groupId/registration-codes/export
//   Live secrets, plaintext, for an admin backup. See exportLiveCodes.
async function exportCodes (req, res) {
  const { groupId } = req.params
  try {
    res.send(Object.assign({ ok: true }, await exportLiveCodes(new DB(groupId), groupId)))
  } catch (error) {
    log.error(error)
    res.status(500).send({ error: 'export_registration_codes_failed' })
  }
}

// GET /app/:groupId/registration-codes
//   Who has a code, who needs one, and which claim values collide.
async function listCodes (req, res) {
  const { groupId } = req.params
  try {
    res.send(Object.assign({ ok: true }, await listRegistrationCodes(new DB(groupId), groupId)))
  } catch (error) {
    log.error(error)
    res.status(500).send({ error: 'list_registration_codes_failed' })
  }
}

// POST /app/:groupId/registration-codes/mint   { dryRun, reusable, userProfileIds }
//   `dryRun` defaults to TRUE: an empty body previews, it does not issue.
async function mintCodes (req, res) {
  const { groupId } = req.params
  const body = req.body || {}
  try {
    const result = await mintRegistrationCodes(new DB(groupId), groupId, {
      dryRun: body.dryRun !== false,
      reusable: body.reusable === true,
      userProfileIds: Array.isArray(body.userProfileIds) ? body.userProfileIds : undefined,
      replace: body.replace === true,
      replaceUsed: body.replaceUsed === true,
      codeSource: body.codeSource === 'claimField' ? 'claimField' : 'minted',
      rosterOnly: body.rosterOnly === true,
      locationId: body.locationId ? String(body.locationId) : null,
      excludeUserProfileIds: Array.isArray(body.excludeUserProfileIds) ? body.excludeUserProfileIds : undefined
    })
    res.send(Object.assign({ ok: true }, result))
  } catch (error) {
    log.error(error)
    res.status(500).send({ error: 'mint_registration_codes_failed' })
  }
}

module.exports = {
  listRegistrationCodes,
  mintRegistrationCodes,
  exportLiveCodes,
  listCodes,
  mintCodes,
  exportCodes,
  // Exported for the tests and for any later consumer that needs the same tolerant reads.
  nameOf,
  placeOf,
  codeStateOf
}
