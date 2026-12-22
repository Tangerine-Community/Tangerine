/**
 * Dating and expiring the short-lived `syncUser-*` / `adminUser-*` CouchDB users that sync and editor sessions mint.
 * An unparsable name must EXPIRE, not be retained (a NaN date compares false against the limit and would live forever).
 * Both sweepers read this one module so they cannot disagree about what is stale.
 */

/** The prefixes the platform mints session accounts under. Anything else is a real account. */
const SESSION_USER_PREFIXES = ['syncUser-', 'adminUser-']

/**
 * The issue time encoded in a session user's name, or null if there is none to read.
 *
 * Read as the LAST dash-separated field, because that is where `Date.now()` is appended -- not as a
 * fixed index, which silently breaks if the uuid shape ever changes.
 */
function sessionUserTimestamp (name) {
  if (typeof name !== 'string') { return null }
  const last = name.split('-').pop()
  if (!/^\d+$/.test(last)) { return null }
  const parsed = parseInt(last, 10)
  return Number.isFinite(parsed) ? parsed : null
}

/** True if this `_users` document is a session account that has outlived `limitMs`. */
function isExpiredSessionUser (id, name, now, limitMs) {
  if (typeof id !== 'string' || !id.startsWith('org.couchdb.user:')) { return false }
  if (!SESSION_USER_PREFIXES.some(prefix => typeof name === 'string' && name.startsWith(prefix))) {
    return false
  }
  const issuedAt = sessionUserTimestamp(name)
  // Undatable session account: expire it. See note 2 above -- the old code kept these forever.
  if (issuedAt === null) { return true }
  return (now - issuedAt) > limitMs
}

/**
 * Run each sweep step in turn, awaiting it. A rejection is logged and the next step still runs:
 * called un-awaited from setInterval, a rejection escaped the caller's try/catch and an unhandled
 * rejection ends the Node process.
 */
async function sweepSessions (steps, log) {
  for (const step of steps) {
    try {
      await step()
    } catch (e) {
      log.error(e)
    }
  }
}

module.exports = { SESSION_USER_PREFIXES, sessionUserTimestamp, isExpiredSessionUser, sweepSessions }
