/**
 * The capability broker's decision layer. A module's grant names the databases and ops it may use;
 * a request is allowed only if the grant names that exact db and op, and everything else is denied.
 */

/**
 * @param {object} grant     { moduleId, groupId, capabilities: [{ db, ops:[] }] }
 * @param {object} request   { db, op }
 * @returns {boolean} true only if the grant explicitly permits this db+op.
 */
function authorizeCapability (grant, request) {
  if (!grant || !Array.isArray(grant.capabilities)) return false
  if (!request || !request.db || !request.op) return false
  const cap = grant.capabilities.find(c => c && c.db === request.db)
  if (!cap || !Array.isArray(cap.ops)) return false
  return cap.ops.includes(request.op)
}

module.exports = { authorizeCapability }
