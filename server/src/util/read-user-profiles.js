/**
 * Every `user-profile` doc in a group, read off the doc-carrying `userProfiles` view.
 * Never `include_docs` on a view that emits a key: CouchDB fetches each document individually (30s for ~531 profiles).
 * Shared by `device-credential-issue.js` and `registration-codes.js`; depends only on the logger so specs can require it for real.
 *
 * @param {object} db      an open group database handle
 * @param {string} label   the group id, for the warning line only
 * @returns {Promise<object[]>} the profile documents
 */

const log = require('tangy-log').log
const { isNotFound } = require('./couch-docs.js')

async function readUserProfiles (db, label) {
  try {
    const res = await db.query('userProfiles')
    return (res.rows || []).map(r => r.value).filter(Boolean)
  } catch (e) {
    // A missing view must not look like an empty roster (every claim would resolve `invalid`): slow beats locked out.
    // Views are pushed only on group creation and by `scripts/push-all-groups-views.js`. Remove once every group has it.
    if (isNotFound(e)) {
      log.warn(`userProfiles view missing on ${label} -- falling back to the slow read. Run scripts/push-all-groups-views.js.`)
      const res = await db.query('responsesByFormId', { key: 'user-profile', include_docs: true })
      return (res.rows || []).map(r => r.doc).filter(Boolean)
    }
    throw e
  }
}

module.exports = { readUserProfiles }
