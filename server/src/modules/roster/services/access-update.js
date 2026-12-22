/**
 * The access update an applied import runs after it has answered: projection, access recompute and
 * departure acts. One per group, held in memory, readable while it runs and after.
 */

const log = require('tangy-log').log

// ponytail: in-process Map like the import jobs in routes.js; a restart forgets an update in flight.
const updates = new Map()

const reportsFailure = result => Object.values(result || {}).some(step => step && step.failed)

/**
 * Start `work` without waiting for it.
 *
 * @param {string} groupId
 * @param {function(): Promise<object>} work  resolves to the after-import step results
 * @returns {{status: 'running', startedAt: number}}
 */
function startAccessUpdate (groupId, work) {
  const entry = { status: 'running', startedAt: Date.now() }
  updates.set(groupId, entry)
  new Promise(resolve => resolve(work()))
    .then(result => {
      Object.assign(entry, { status: reportsFailure(result) ? 'failed' : 'done', result, finishedAt: Date.now() })
    }, error => {
      log.error(`roster: access update failed for ${groupId}: ${error.message}`)
      Object.assign(entry, { status: 'failed', message: error.message, finishedAt: Date.now() })
    })
  return { status: entry.status, startedAt: entry.startedAt }
}

/**
 * @param {string} groupId
 * @returns {object} the group's last access update, or `{status: 'none'}`
 */
function accessUpdateOf (groupId) {
  return updates.get(groupId) || { status: 'none' }
}

/** @returns {boolean} true while the group's access update is running */
function isAccessUpdating (groupId) {
  return accessUpdateOf(groupId).status === 'running'
}

module.exports = { startAccessUpdate, accessUpdateOf, isAccessUpdating }
