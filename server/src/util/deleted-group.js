const { isNotFound, getOrNull } = require('./couch-docs.js')

/**
 * Whether an upgrade error comes from the leftover folder of a deleted group.
 * True for a not-found error on a group that has no document in the `groups` database.
 *
 * @param {string} groupId
 * @param {Error} error    the step's error for that group
 * @returns {Promise<boolean>}
 */
async function isDeletedGroupError (groupId, error) {
  if (!isNotFound(error)) { return false }
  const DB = require('../db.js')
  try {
    return await getOrNull(new DB('groups'), groupId) === null
  } catch (e) {
    return false
  }
}

module.exports = { isDeletedGroupError }
