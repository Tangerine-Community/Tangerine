/**
 * The admin credential for one group's CouchDB database, for the editor's conflict manager.
 * Returned as separate parts (never a `user:password@host` URL, which browsers cannot authenticate with);
 * the client sets `Authorization: Basic` itself.
 */
const { assertSafeGroupId } = require('../util/safe-names.js')

function sessionCredentials ({ protocol, hostName, groupId, username, password }) {
  assertSafeGroupId(groupId)
  return {
    url: `${protocol}://${hostName}/db/${groupId}`,
    username,
    password
  }
}

module.exports = { sessionCredentials }
