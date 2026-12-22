const DB = require('../db.js')
const { memo } = require('./hot-path-cache.js')
const { isNotFound } = require('../util/couch-docs.js')

/**
 * Is `groupId` an entry in the `groups` database? A safe-looking name that is not a group must not be
 * opened with the admin endpoint. Only a yes is cached (60 s); a 404 becomes `false`, other errors propagate.
 */
const TTL_MS = 60 * 1000

async function groupExists (groupId) {
  try {
    return await memo(`group-exists:${groupId}`, TTL_MS, () => new DB('groups').get(groupId).then(() => true))
  } catch (err) {
    if (isNotFound(err)) { return false }
    throw err
  }
}

/** The upload-token branch of every gate: admit only a group that exists. */
async function admitUploadTokenToGroup (req, res, next) {
  const groupId = req.params && (req.params.groupId || req.params.group)
  try {
    if (await groupExists(groupId)) { return next() }
  } catch (err) {
    return res.status(503).send({ error: 'group_lookup_failed' })
  }
  return res.status(404).send({ error: 'unknown_group' })
}

module.exports = { groupExists, admitUploadTokenToGroup }
