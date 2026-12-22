/**
 * Provenance identity: the sync user's roles carry the connecting `userProfileId` so `validate_doc_update`
 * can refuse a forged `createdBy` (the client never chooses the role; the server writes it into `_users`).
 * The legacy device path deliberately gets no such role: absent, not guessed.
 */

/** Prefix that marks a sync user's role as carrying the connecting profile id. */
const CREATED_BY_ROLE_PREFIX = 'createdBy-'

/**
 * Roles for a sync session's CouchDB user. `sync-<groupId>` comes first and is unconditional: the
 * group database's `_security` grants membership on it.
 *
 * @param {string} groupId
 * @param {string} [userProfileId] present on the improved path only.
 */
function syncUserRoles (groupId, userProfileId) {
  const roles = [`sync-${groupId}`]
  if (userProfileId) { roles.push(`${CREATED_BY_ROLE_PREFIX}${userProfileId}`) }
  return roles
}

/**
 * The inverse: read the connecting profile id back out of a `userCtx.roles` array.
 * The sandboxed CouchDB validator inlines the same logic in ES5; this copy exists for unit tests.
 *
 * @returns {string|null} null when the session carried no identity.
 */
function createdByFromRoles (roles) {
  if (!Array.isArray(roles)) { return null }
  for (const role of roles) {
    if (typeof role === 'string' && role.indexOf(CREATED_BY_ROLE_PREFIX) === 0) {
      return role.substr(CREATED_BY_ROLE_PREFIX.length)
    }
  }
  return null
}

module.exports = { CREATED_BY_ROLE_PREFIX, syncUserRoles, createdByFromRoles }
