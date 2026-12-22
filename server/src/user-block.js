/**
 * Blocking a user and letting her back in: one function, two directions (`setTeacherBlocked(group, ids, blocked)`). Core, not roster.
 * Doors move in order: trust block, then registration code, then password login; every door is closed.
 * A never-minted code is not revoked and a revoked code is never resurrected; per user, never per device.
 */

const log = require('tangy-log').log
const { readUserToken, writeUserToken, readUserTrust, writeUserTrust } = require('./routes/device-credential-issue')
const { readAccountsByProfile, accountsDb, ensureAccountsDb } = require('./routes/group-accounts')

/**
 * What an unblock restores trust to when the caller names nothing (callers should name it);
 * the default exists only so an unnamed caller cannot accidentally grant trust.
 */
const TRUST_WHEN_UNBLOCKED = 'unconfirmed'

/**
 * Move every door for each of `profileIds`, in one direction. Best-effort per teacher: one failure never
 * stops the rest (the import already committed) and is recorded against its teacher.
 *
 * @param {string} groupId
 * @param {string[]} profileIds - the affected teachers' `user-profile` ids
 * @param {boolean} blocked - true shuts every door, false opens the ones that open
 * @param {object} [options]
 * @param {boolean} [options.dryRun=false] - report what would move, write nothing
 * @param {string} [options.trustState] - what an UNBLOCK restores trust to; ignored when blocking
 * @returns {Promise<{blocked:boolean, checked:number, trustChanged:number, codesRevoked:number,
 *   loginsChanged:number, teachers:Array, note:string|undefined}>}
 */
async function setTeacherBlocked (groupId, profileIds, blocked, { dryRun = false, trustState } = {}) {
  // A programmer error, not a data error, so it throws rather than reporting: `writeUserTrust` ignores a
  // state it does not recognise, so an unblock that named nonsense would silently leave her blocked and
  // report success. And an "unblock" to `blocked` is not an unblock.
  const wantedTrust = blocked ? 'blocked' : (trustState || TRUST_WHEN_UNBLOCKED)
  if (!blocked && wantedTrust === 'blocked') {
    throw new Error('user-block: setTeacherBlocked(false) cannot restore trust to "blocked"')
  }

  const teachers = []
  let trustChanged = 0
  let codesRevoked = 0
  let loginsChanged = 0

  for (const userProfileId of [...new Set(profileIds || [])].filter(Boolean)) {
    const entry = { userProfileId, trust: 'none', code: 'none', login: 'none' }

    // Door one: the per-user `syncTrustState`, read before write (`already_blocked` vs `blocked`).
    // Blocking: a teacher with no trust on record is still blocked (`writeUserTrust` upserts).
    // Unblocking: only from `blocked`; never overwrite `locked` or `unconfirmed`, never promote a never-blocked teacher.
    try {
      const current = await readUserTrust(groupId, userProfileId)
      if (blocked && current === 'blocked') entry.trust = 'already_blocked'
      else if (!blocked && current !== 'blocked') entry.trust = 'not_blocked'
      else {
        entry.trust = wantedTrust
        if (!dryRun) await writeUserTrust(groupId, userProfileId, wantedTrust)
        trustChanged++
      }
    } catch (error) {
      entry.trust = 'failed'
      entry.trustError = error.message
      log.error(`user-block: could not set trust for ${userProfileId} in ${groupId}: ${error.message}`)
    }

    // DOOR TWO: the registration code. Revoked on the way out and NEVER restored on the way back -- see
    // the header. A code already revoked, or already spent (`active === false`), is left as it is: its
    // state is a record of how it ended and overwriting it would lose that.
    try {
      const token = await readUserToken(groupId, userProfileId)
      if (!token) entry.code = 'none'
      else if (!blocked) entry.code = token.revoked ? 'left_revoked' : 'untouched'
      else if (token.revoked) entry.code = 'already_revoked'
      else if (!token.active) entry.code = 'already_used'
      else {
        entry.code = 'revoked'
        if (!dryRun) await writeUserToken(groupId, userProfileId, { active: false, revoked: true })
        codesRevoked++
      }
    } catch (error) {
      entry.code = 'failed'
      entry.codeError = error.message
      log.error(`user-block: could not read or revoke the registration code for ${userProfileId} in ${groupId}: ${error.message}`)
    }

    // Door three: the password login. `active: false` is what `authenticateAccount` refuses on; a password-less
    // opt-out marker is reported `none`. Unblock sets `active: true`; the password hash is untouched either way.
    // Every row bound to the profile, not the first found: a profile can hold several account rows.
    try {
      await ensureAccountsDb(groupId)
      // A password-less marker document (an account opt-out) is not a login: it is a record that she
      // declined one, so it is neither counted nor rewritten.
      const accounts = (await readAccountsByProfile(groupId, userProfileId)).filter(a => a && a.passwordHash)
      const toChange = accounts.filter(a => (a.active === false) !== blocked)
      entry.logins = accounts.length
      if (!accounts.length) entry.login = 'none'
      else if (!toChange.length) entry.login = blocked ? 'already_disabled' : 'already_enabled'
      else {
        // Any live door closed is a change, even when a sibling row was already shut. Reporting
        // `already_disabled` off the first row would say the block did nothing while it did.
        entry.login = blocked ? 'disabled' : 'enabled'
        if (!dryRun) {
          for (const account of toChange) {
            await accountsDb(groupId).put(Object.assign({}, account, { active: !blocked, updatedAt: Date.now() }))
          }
        }
        loginsChanged++
      }
    } catch (error) {
      entry.login = 'failed'
      entry.loginError = error.message
      log.error(`user-block: could not change the login for ${userProfileId} in ${groupId}: ${error.message}`)
    }

    teachers.push(entry)
  }

  return {
    blocked,
    checked: teachers.length,
    trustChanged,
    codesRevoked,
    loginsChanged,
    teachers,
    // Said out loud because the halves come back differently and an operator will assume they do not.
    note: noteFor(blocked, codesRevoked, teachers)
  }
}

/**
 * The one asymmetry, stated in the report rather than left to be discovered on a tablet.
 *
 * Blocking revokes a code; unblocking does not bring it back. Both directions say so, and only when it
 * is true of somebody in this run -- a note that is always on is read as decoration and then not read.
 */
function noteFor (blocked, codesRevoked, teachers) {
  if (blocked) {
    return codesRevoked > 0
      ? 'Re-activating a teacher unblocks her and re-enables her login. It does NOT restore a revoked ' +
        'registration code -- that has to be re-minted, or she is confirmed from the Devices screen.'
      : undefined
  }
  return teachers.some(teacher => teacher.code === 'left_revoked')
    ? 'A registration code revoked when she left is NOT restored. She needs a freshly minted code, or ' +
      'confirmation from the Devices screen; until one of those she uploads only.'
    : undefined
}

module.exports = { setTeacherBlocked, TRUST_WHEN_UNBLOCKED }
