/**
 * The roster-import service account: one `user-profile` per group so `createdBy` on imported records resolves to a real profile.
 * An identity, not a login: no `{group}-accounts` row, no `user-trust:<id>` document, no password; do not grow it into a credential issuer.
 * Its `_id` is a fixed readable string (idempotent single `get`; its non-hex ending cannot collide with a teacher's short code).
 */

const { getOrNull } = require('../../../util/couch-docs')

const SERVICE_ACCOUNT_ID = 'roster-import-service-account'

/** Shown wherever a profile's name is rendered, so nobody mistakes this for a person. */
const SERVICE_ACCOUNT_LABEL = 'Roster import (service account)'

/**
 * Build the profile document, shaped like `user-profile.class.js` (readers depend on it) but with a fixed `_id`.
 * `rosterOwned: true` puts it behind the write guard (`validate-doc-update.js`), so only the server can write it.
 *
 * @param {string} groupId
 * @param {number} [now] - injectable clock, so the spec is not time-dependent
 */
function buildServiceAccountProfile (groupId, now = Date.now()) {
  return {
    _id: SERVICE_ACCOUNT_ID,
    type: 'response',
    collection: 'TangyFormResponse',
    groupId,
    form: { id: 'user-profile' },
    items: [{
      inputs: [
        { name: 'name', value: SERVICE_ACCOUNT_LABEL },
        // The teacher import will write real usernames; this one has none, and says so rather than
        // leaving an empty input that reads like a half-created account.
        { name: 'username', value: '' }
      ]
    }],
    location: {},
    // Self-attributed, which is the honest answer to "who wrote this": it is created by the import
    // machinery, and the import machinery is this account.
    createdBy: SERVICE_ACCOUNT_ID,
    rosterOwned: true,
    // The one field consumers filter on. `form.id === 'user-profile'` cannot distinguish a service
    // account from a teacher, and any listing of "users" that shows this row is misleading.
    rosterServiceAccount: true,
    startDatetime: (new Date(now)).toLocaleString(),
    startUnixtime: now
  }
}

/**
 * Fields that must match for an existing service account to be left alone. Deliberately short: never include
 * `startUnixtime` or churn the `_rev`, since live records' `createdBy` points here.
 */
const HEALED_FIELDS = ['rosterOwned', 'rosterServiceAccount', 'createdBy', 'groupId']

/**
 * Create the service account, or confirm the existing one is intact. Idempotent (hook, heal route, upgrade script), like `installGuard`.
 *
 * @param {object} db - a `server/src/db.js` instance for the group
 * @param {string} groupId
 * @returns {Promise<{_id: string, outcome: 'created'|'updated'|'unchanged'}>}
 */
async function ensureServiceAccount (db, groupId) {
  const wanted = buildServiceAccountProfile(groupId)

  // Anything other than "not there" is a real failure and must not be mistaken for a fresh group.
  const existing = await getOrNull(db, SERVICE_ACCOUNT_ID)

  if (!existing) {
    await db.put(wanted)
    return { _id: SERVICE_ACCOUNT_ID, outcome: 'created' }
  }

  const drifted = HEALED_FIELDS.filter(field => existing[field] !== wanted[field])
  if (drifted.length === 0) {
    return { _id: SERVICE_ACCOUNT_ID, outcome: 'unchanged' }
  }

  // Patch onto the existing document rather than replacing it: whatever else it accumulated (a label an
  // operator corrected, inputs added by a later phase) is not ours to discard.
  const healed = Object.assign({}, existing)
  for (const field of drifted) healed[field] = wanted[field]
  await db.put(healed)
  return { _id: SERVICE_ACCOUNT_ID, outcome: 'updated', healed: drifted }
}

/**
 * Read the service account's `_id`, or throw, so no import stamps a `createdBy` that resolves to nothing.
 */
async function requireServiceAccountId (db) {
  const doc = await getOrNull(db, SERVICE_ACCOUNT_ID)
  if (!doc) {
    throw new Error(
      'This group has no roster-import service account, so imported records cannot be attributed. ' +
      'Install it with POST /api/:group/roster/service-account and import again.'
    )
  }
  return doc._id
}

module.exports = {
  SERVICE_ACCOUNT_ID,
  SERVICE_ACCOUNT_LABEL,
  HEALED_FIELDS,
  buildServiceAccountProfile,
  ensureServiceAccount,
  requireServiceAccountId
}
