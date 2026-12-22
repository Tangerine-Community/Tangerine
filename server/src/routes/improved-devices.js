/**
 * Admin device inventory and per-user trust (see docs/sp1-two-way-sync/DESIGN.md section 2c).
 * `list` returns the `improved-device` docs for display only. Trust is per user and lives in the server-only
 * `user-trust:<userProfileId>` store (never replicated); `setUserTrust` also mirrors it into each device binding.
 */
const PouchDB = require('pouchdb')
const { couchUrl } = require('../util/couch-url.js')
const log = require('tangy-log').log
const { grantDeviceAdmission, readUserTrust, writeUserTrust, writeUserSync, readLegacyProfileScope, resolveUserSync, clearAllUserSyncSettings, readClaimConsumed, writeClaimConsumed, readImprovedSyncConfig, readUserToken, writeUserToken, migrateLegacyProfileToken } = require('./device-credential-issue')
const { sentUnavailable } = require('../util/couch-docs')
const { readSyncStamps } = require('../security/sync-stamp.js')
// Interpret a `user-trust:<id>` document we already hold (the same reading `readUserTrust`/`readUserSync` apply).
const { userTrustFromDoc, userSyncFromDoc, TRUST_STATES, trustDocOwner, isTrustDoc } = require('./device-credential-issue-doc-readers')
const { defaultSyncCreatedByMe } = require('../../../shared/sync/resolve-pull-scope.js')
// Finding 100 part D: validate scope elements against the group's location-list at the write boundary.
const { readList } = require('../modules/roster/services/location-store')
const { flatten, scopeEntryOnList } = require('../modules/roster/services/loc-tree')

// Server-side generation of the Door-B personal token (kept off the client — the editor no longer
// mints it locally). Excludes visually ambiguous characters for QR/manual legibility.
function generateToken () {
  const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
  let token = ''
  for (let i = 0; i < 10; i++) { token += alphabet.charAt(Math.floor(Math.random() * alphabet.length)) }
  return token
}

function devicesDb (groupId) {
  return new PouchDB(couchUrl(`${groupId}-devices`))
}
function groupDb (groupId) {
  return new PouchDB(couchUrl(`${groupId}`))
}

// 'trusted' = two-way; 'unconfirmed' = upload-only; 'locked' = reversible suspend; 'blocked' = permanent off-board.
// locked/blocked are enforced at credential issue/refresh and the sync session (lockoutSignal()).
// The one definition of blocking, shared with the roster import.
const { setTeacherBlocked } = require('../user-block')
// The reconcile the roster module injects into core (core must not require a module).
const { runNow } = require('../reconcile-on-sync')

// GET /app/:groupId/improved-devices
async function list (req, res) {
  const { groupId } = req.params
  try {
    // One read of the devices database serves both the device rows and the `user-trust:<id>` documents,
    // so the scope summary below is an in-memory lookup, not a GET per user.
    const result = await devicesDb(groupId).allDocs({ include_docs: true })
    const rawDevices = []
    const trustDocs = new Map()
    for (const row of result.rows) {
      const d = row && row.doc
      if (!d) { continue }
      if (d.type === 'improved-device') { rawDevices.push(d) } else if (isTrustDoc(d)) {
        trustDocs.set(trustDocOwner(d), d)
      }
    }

    // Enrich each authorized user with a scope summary from the `user-trust:<id>` store, falling back to the
    // legacy profile-stamped scope (the only path that can still cost a round-trip). The raw binding is left intact.
    async function getSync (userProfileId) {
      if (!userProfileId) { return null }
      const s = userSyncFromDoc(trustDocs.get(userProfileId))
      if (s) { return s }
      return readLegacyProfileScope(groupId, userProfileId)
    }

    // Per-user record count via `responsesByUserProfileId` (minus the user's own profile doc), 0 on any error.
    // The slow per-user query, kept only as the fallback below.
    async function getRecordCount (userProfileId) {
      if (!userProfileId) { return 0 }
      try {
        const r = await groupDb(groupId).query('responsesByUserProfileId', { key: userProfileId, reduce: false, include_docs: false })
        return Math.max(0, (r.rows ? r.rows.length : 0) - 1)
      } catch (e) { return 0 }
    }

    // One reduced read (`_count` reduce, `group: true`) for the whole screen. A group whose index lacks the reduce
    // answers 400 `query_parse_error`; keep the slow fallback, since a wrong count is worse than a slow one.
    async function readRecordCounts (ids) {
      if (!ids.length) { return new Map() }
      try {
        const r = await groupDb(groupId).query('responsesByUserProfileId', { group: true, reduce: true })
        const counted = new Map((r.rows || []).map(row => [row.key, row.value]))
        return new Map(ids.map(id => [id, Math.max(0, (counted.get(id) || 0) - 1)]))
      } catch (e) {
        log.warn(`improved-devices: no _count reduce on responsesByUserProfileId for ${groupId} (${e && e.message}) — counting the slow way. Run scripts/push-all-groups-views.js.`)
        const counts = await Promise.all(ids.map(id => getRecordCount(id)))
        return new Map(ids.map((id, i) => [id, counts[i]]))
      }
    }

    // Every user on the screen, once: de-duplicate before the fan-out.
    const userIds = [...new Set(
      rawDevices.flatMap(d => (Array.isArray(d.authorizedUsers) ? d.authorizedUsers : []).map(u => u && u.userProfileId).filter(Boolean))
    )]

    // The own-record default for a not-yet-configured user follows the group's sync posture (as the enforcer and getUserSync do).
    const [syncConfig, syncByUser, countByUser, stampByUser] = await Promise.all([
      readImprovedSyncConfig(groupId),
      Promise.all(userIds.map(id => getSync(id))).then(v => new Map(userIds.map((id, i) => [id, v[i]]))),
      readRecordCounts(userIds),
      readSyncStamps(groupDb(groupId), userIds)
    ])
    const ownDefault = defaultSyncCreatedByMe(syncConfig)
    const openGroup = !!(syncConfig && syncConfig.registrationMode === 'open')

    const devices = rawDevices.map(d => {
      const authorizedUsers = Array.isArray(d.authorizedUsers) ? d.authorizedUsers : []
      return {
        _id: d._id,
        deviceId: d.deviceId || d._id,
        inventory: d.inventory || {},
        authorizedUsers: authorizedUsers.map(u => {
          const sync = syncByUser.get(u.userProfileId) || null
          const syncScope = sync && Array.isArray(sync.syncScope) ? sync.syncScope : []
          // An explicit per-user value wins; otherwise fall back to the posture default.
          const syncCreatedByMe = sync && typeof sync.syncCreatedByMe === 'boolean' ? sync.syncCreatedByMe : ownDefault
          return {
            ...u,
            trustState: userTrustFromDoc(trustDocs.get(u.userProfileId)) || u.trustState,
            syncScope,
            syncScopeCount: syncScope.length,
            syncCreatedByMe,
            openGroup,
            // `lastAccessAt` is on the binding (stamped by issue/refresh); fall back to legacy issuedAt.
            lastAccessAt: u.lastAccessAt || u.issuedAt || null,
            // Per-user last sync (`security/sync-stamp.js`); `inventory.lastSeen` is the device grain.
            lastSync: stampByUser.has(u.userProfileId) ? stampByUser.get(u.userProfileId) : null,
            recordCount: countByUser.get(u.userProfileId) || 0
          }
        }),
        locked: d.locked === true,
        createdOn: d.createdOn || null
      }
    })
    devices.sort((a, b) => (b.inventory.lastSeen || 0) - (a.inventory.lastSeen || 0))
    res.send(devices)
  } catch (e) {
    if (sentUnavailable(res, e)) return
    log.error(e)
    res.status(500).send({ error: 'improved_devices_list_failed' })
  }
}

// POST /app/:groupId/user/:userProfileId/trust  { trustState, deviceId?, syncScope? }
//   `deviceId` admits that device row once (see `grantDeviceAdmission`); no device means no admission.
//   `syncScope` is checked against the location list and written BEFORE the trust; only `trusted` carries one.
async function setUserTrust (req, res) {
  const { groupId, userProfileId } = req.params
  const { trustState, deviceId, syncScope } = req.body || {}
  if (!TRUST_STATES.includes(trustState)) {
    return res.status(400).send({ error: 'invalid_trustState' })
  }
  if (syncScope !== undefined && (trustState !== 'trusted' || !Array.isArray(syncScope))) {
    return res.status(400).send({ error: 'invalid_syncScope' })
  }
  try {
    if (syncScope !== undefined) {
      const unknown = await scopeEntriesNotOnList(groupId, syncScope)
      if (unknown.length > 0) {
        return res.status(400).send({ error: 'unknown_location', unknown })
      }
      await writeUserSync(groupId, userProfileId, syncScope, req.body.syncCreatedByMe)
    }
    // 1) Authoritative write to the server-only trust store. Block/unblock goes through `setTeacherBlocked`,
    // which closes all three doors (code, password, access lists) and writes the trust itself; other transitions write it directly.
    const previous = await readUserTrust(groupId, userProfileId)
    let doors
    if (trustState === 'blocked' || previous === 'blocked') {
      // `trustState` is passed through, so unblocking straight to `trusted` gets `trusted`.
      doors = await setTeacherBlocked(groupId, [userProfileId], trustState === 'blocked', { trustState })
    } else {
      await writeUserTrust(groupId, userProfileId, trustState)
    }
    // Approval is the moment of consent: with no scope sent, freeze the suggested one now (pins only if none is stored).
    if (trustState === 'trusted' && syncScope === undefined) {
      await resolveUserSync(groupId, userProfileId)
    }

    // 2) Mirror into every device binding for this user, so the device listing reflects it now.
    const ddb = devicesDb(groupId)
    const result = await ddb.allDocs({ include_docs: true })
    let devicesUpdated = 0
    for (const row of result.rows) {
      const d = row.doc
      if (!d || d.type !== 'improved-device' || !Array.isArray(d.authorizedUsers)) { continue }
      const idx = d.authorizedUsers.findIndex(u => u.userProfileId === userProfileId)
      if (idx >= 0 && d.authorizedUsers[idx].trustState !== trustState) {
        d.authorizedUsers[idx].trustState = trustState
        try { await ddb.put(d); devicesUpdated++ } catch (e) {
          log.warn(`setUserTrust: device ${d._id} mirror failed: ${e.message || e}`)
        }
      }
    }
    // 3) The admission, only on 'trusted'.
    let deviceAdmitted = false
    if (trustState === 'trusted' && deviceId) {
      const grantedBy = (req.user && req.user.name) || (req.user && req.user.username) || null
      deviceAdmitted = await grantDeviceAdmission(groupId, deviceId, userProfileId, grantedBy)
    }

    // 4) Recompute delivery: any state change alters who is listed in the access lists. Use `runNow` (injected
    //    into core, with its overlap guard), not the roster module. Report `requested`, not `ran`: `runNow` logs
    //    its own errors and may re-arm a trailing pass, so there is no failure branch here.
    let accessReconcile = 'skipped'
    if (doors || previous !== trustState) {
      await runNow(groupId)
      accessReconcile = 'requested'
    }

    res.send({ ok: true, trustState, devicesUpdated, deviceAdmitted, doors, accessReconcile })
  } catch (e) {
    if (sentUnavailable(res, e)) return
    log.error(e)
    res.status(500).send({ error: 'set_user_trust_failed' })
  }
}

// GET /app/:groupId/user/:userProfileId/trust
//   Reads trust from the server-only store; defaults to 'unconfirmed'.
async function getUserTrust (req, res) {
  const { groupId, userProfileId } = req.params
  try {
    const trustState = await readUserTrust(groupId, userProfileId)
    res.send({ ok: true, trustState: trustState || 'unconfirmed' })
  } catch (e) {
    if (sentUnavailable(res, e)) return
    log.error(e)
    res.status(500).send({ error: 'get_user_trust_failed' })
  }
}

// GET /app/:groupId/user/:userProfileId/sync-scope
//   Reads the stored scope (in an open group too, flagged `openGroup`, where it is not enforced); viewing writes nothing.
async function getUserSync (req, res) {
  const { groupId, userProfileId } = req.params
  try {
    const { syncScope, syncCreatedByMe, storedScope } = await resolveUserSync(groupId, userProfileId, { pin: false })
    const openGroup = Array.isArray(storedScope)
    res.send({ ok: true, syncScope: openGroup ? storedScope : syncScope, syncCreatedByMe, openGroup })
  } catch (e) {
    if (sentUnavailable(res, e)) return
    log.error(e)
    res.status(500).send({ error: 'get_user_sync_failed' })
  }
}

// GET /app/:groupId/user-sync/reset-preview
//   A dry run of "Apply these settings to every user" (changed selectors re-pull from sequence 0; a cleared
//   location scope rebuilds the local database), so the admin sees the number before agreeing.
async function userSyncResetPreview (req, res) {
  const { groupId } = req.params
  try {
    res.send({ ok: true, ...(await clearAllUserSyncSettings(groupId, { dryRun: true })) })
  } catch (e) {
    if (sentUnavailable(res, e)) return
    log.error(e)
    res.status(500).send({ error: 'user_sync_reset_preview_failed' })
  }
}

// A scope body is attacker-controlled: every entry must name a `{level, value}` on the group location-list.
// A non-empty scope on a group with no list fails closed; an empty scope needs no list.
async function scopeEntriesNotOnList (groupId, syncScope) {
  if (syncScope.length === 0) return []
  const list = await readList(groupId)
  const flat = list ? flatten(list).locations : []
  return syncScope.filter(e => !scopeEntryOnList(flat, e))
}

// POST /app/:groupId/user/:userProfileId/sync-scope  { syncScope, syncCreatedByMe }
//   The admin scope write: to the server-only store, not the user-profile doc (the client gets it on its next issue).
async function setUserSync (req, res) {
  const { groupId, userProfileId } = req.params
  const { syncScope, syncCreatedByMe } = req.body || {}
  if (!Array.isArray(syncScope)) {
    return res.status(400).send({ error: 'invalid_syncScope' })
  }
  try {
    const unknown = await scopeEntriesNotOnList(groupId, syncScope)
    if (unknown.length > 0) {
      return res.status(400).send({ error: 'unknown_location', unknown })
    }
    await writeUserSync(groupId, userProfileId, syncScope, syncCreatedByMe)
    // Echo what will be enforced, read back from the store: a body omitting the toggle keeps the stored value.
    const { syncCreatedByMe: own } = await resolveUserSync(groupId, userProfileId)
    res.send({ ok: true, syncScope, syncCreatedByMe: own })
  } catch (e) {
    if (sentUnavailable(res, e)) return
    log.error(e)
    res.status(500).send({ error: 'set_user_sync_failed' })
  }
}

// GET /app/:groupId/user/:userProfileId/claim-status
//   Door C admin view: is claim-by-field configured and multi-use, and has this user consumed their claim
//   (read from the server-only store).
async function getClaimStatus (req, res) {
  const { groupId, userProfileId } = req.params
  try {
    const cfg = await readImprovedSyncConfig(groupId)
    const claimFieldEnabled = !!(cfg && String(cfg.registrationClaimField || '').trim())
    const multiUse = !!(cfg && cfg.registrationClaimMultiUse === true)
    const consumed = await readClaimConsumed(groupId, userProfileId)
    res.send({ ok: true, claimFieldEnabled, multiUse, consumed })
  } catch (e) {
    if (sentUnavailable(res, e)) return
    log.error(e)
    res.status(500).send({ error: 'get_claim_status_failed' })
  }
}

// POST /app/:groupId/user/:userProfileId/claim-reuse
//   Admin clears the server-only consume flag so the user's next field claim is accepted (and burns again);
//   the only way a single-use field is re-opened.
async function allowClaimReuse (req, res) {
  const { groupId, userProfileId } = req.params
  try {
    await writeClaimConsumed(groupId, userProfileId, false)
    res.send({ ok: true, consumed: false })
  } catch (e) {
    if (sentUnavailable(res, e)) return
    log.error(e)
    res.status(500).send({ error: 'allow_claim_reuse_failed' })
  }
}

// ─── S3d Door B — personal registration token (server-only store, off the client-synced profile) ──

// GET /app/:groupId/user/:userProfileId/registration-token
//   Reads the Door-B token state from the server-only store; a token still on the legacy profile is
//   migrated into the store and stripped from the profile on first read.
async function getUserToken (req, res) {
  const { groupId, userProfileId } = req.params
  try {
    let tok = await readUserToken(groupId, userProfileId)
    if (!tok) {
      const migrated = await migrateLegacyProfileToken(groupId, userProfileId)
      if (migrated) { tok = migrated }
    }
    res.send({
      ok: true,
      token: (tok && tok.token) || '',
      active: !!(tok && tok.active && !tok.revoked),
      reusable: !!(tok && tok.reusable),
      revoked: !!(tok && tok.revoked)
    })
  } catch (e) {
    if (sentUnavailable(res, e)) return
    log.error(e)
    res.status(500).send({ error: 'get_user_token_failed' })
  }
}

// POST /app/:groupId/user/:userProfileId/registration-token/mint  { reusable }
//   Mint (or re-mint) the personal QR token server-side and return it once. Re-minting rotates the value,
//   re-activates it and clears any revoke, so a lost device's old QR dies.
async function mintUserToken (req, res) {
  const { groupId, userProfileId } = req.params
  const reusable = (req.body || {}).reusable === true
  try {
    const token = generateToken()
    // `writeUserToken` re-opens registration whenever a token is activated, so minting needs no separate clear.
    await writeUserToken(groupId, userProfileId, { token, active: true, reusable, revoked: false })
    res.send({ ok: true, token, active: true, reusable, revoked: false })
  } catch (e) {
    if (sentUnavailable(res, e)) return
    log.error(e)
    res.status(500).send({ error: 'mint_user_token_failed' })
  }
}

// POST /app/:groupId/user/:userProfileId/registration-token/revoke
//   Hard-kill the personal QR (dead for everyone; re-mint to reissue). Server-only store write.
async function revokeUserToken (req, res) {
  const { groupId, userProfileId } = req.params
  try {
    await writeUserToken(groupId, userProfileId, { active: false, revoked: true })
    res.send({ ok: true, active: false, revoked: true })
  } catch (e) {
    if (sentUnavailable(res, e)) return
    log.error(e)
    res.status(500).send({ error: 'revoke_user_token_failed' })
  }
}


/**
 * Users with no device row ("No device assigned"), so trust and scope can be set before their tablet asks.
 * Answers the first UNASSIGNED_LIMIT by username plus the real `total`; `truncated` when total exceeds the limit.
 */
const UNASSIGNED_LIMIT = 50

function inputValue (doc, name) {
  for (const item of (doc.items || [])) {
    for (const input of (item.inputs || [])) {
      if (input && input.name === name) { return input.value }
    }
  }
  return undefined
}

async function unassignedUsers (req, res) {
  const { groupId } = req.params
  try {
    // One read of the devices database serves both the bound-user set and the trust/scope lookups below.
    const bound = new Set()
    const trustDocs = new Map()
    const devices = await devicesDb(groupId).allDocs({ include_docs: true })
    for (const row of devices.rows) {
      const d = row.doc
      if (!d) { continue }
      if (isTrustDoc(d)) {
        trustDocs.set(trustDocOwner(d), d)
        continue
      }
      if (d.type !== 'improved-device' || !Array.isArray(d.authorizedUsers)) { continue }
      for (const u of d.authorizedUsers) { if (u && u.userProfileId) { bound.add(u.userProfileId) } }
    }

    const profiles = ((await groupDb(groupId).query('userProfiles')).rows || [])
      .map(row => row.value)
      .filter(profile => profile && profile._id && !bound.has(profile._id))
    profiles.sort((a, b) => String(inputValue(a, 'username') || a._id).localeCompare(String(inputValue(b, 'username') || b._id)))
    const total = profiles.length
    const considered = profiles.slice(0, UNASSIGNED_LIMIT)

    // The own-records default for anyone without an explicit answer (same rule as the other listings).
    const syncConfig = await readImprovedSyncConfig(groupId)
    const ownDefault = defaultSyncCreatedByMe(syncConfig)
    const openGroup = !!(syncConfig && syncConfig.registrationMode === 'open')

    // The legacy fallbacks fire only for a user the store has never seen, and run together.
    const users = await Promise.all(considered
      .map(async profile => {
        const doc = trustDocs.get(profile._id)
        const trustState = userTrustFromDoc(doc)
        const sync = userSyncFromDoc(doc) || (await readLegacyProfileScope(groupId, profile._id))
        const syncScope = sync && Array.isArray(sync.syncScope) ? sync.syncScope : []
        return {
          userProfileId: profile._id,
          username: inputValue(profile, 'username') || null,
          name: inputValue(profile, 'name') || null,
          trustState: trustState || null,
          syncScope,
          syncScopeCount: syncScope.length,
          // An explicit per-user value wins; otherwise the posture default (as the enforcer does).
          syncCreatedByMe: sync && typeof sync.syncCreatedByMe === 'boolean' ? sync.syncCreatedByMe : ownDefault,
          openGroup
        }
      }))
    res.send({ users, total, limit: UNASSIGNED_LIMIT, truncated: total > UNASSIGNED_LIMIT })
  } catch (e) {
    if (sentUnavailable(res, e)) return
    log.error(e)
    res.status(500).send({ error: 'unassigned_users_list_failed' })
  }
}

module.exports = { list, unassignedUsers, setUserTrust, getUserTrust, getUserSync, setUserSync, userSyncResetPreview, getClaimStatus, allowClaimReuse, getUserToken, mintUserToken, revokeUserToken }
