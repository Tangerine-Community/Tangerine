const { readImprovedSyncConfig, isCodeRequired, readUserTrust } = require('./device-credential-issue.js')
const { verifyDeviceAccessToken, credentialIsForGroup } = require('../device-credential')
const DB = require('../db.js')

/**
 * The legacy upload routes check the author: `locked` or `blocked` is always refused; in a group requiring a
 * code so is anyone the server never admitted. Returns the first non-admitted author (`'(no author)'`), or null.
 * Throws when group settings cannot be read, so a failed read is never taken for an open group.
 */
const ADMITTED_STATES = ['trusted', 'unconfirmed']
const CLOSED_ADMITTED_STATES = ['trusted']
// Out of the group whatever its registration mode: refused on open groups and legacy groups too.
const SHUT_OUT_STATES = ['locked', 'blocked']

/**
 * @param {object} doc an uploaded document
 * @returns {string[]} its authors: the last `userProfileId` input, and the doc itself when it is a user-profile
 */
function authorsOf (doc) {
  const inputs = ((doc && doc.items) || []).reduce((acc, item) => acc.concat((item && item.inputs) || []), [])
  const stamps = inputs.filter(input => input && input.name === 'userProfileId' && input.value)
  const authors = stamps.length ? [String(stamps[stamps.length - 1].value)] : []
  if (doc && doc.form && doc.form.id === 'user-profile' && doc._id) { authors.push(String(doc._id)) }
  return authors
}

async function unadmittedAuthor (groupId, doc) {
  const config = await readImprovedSyncConfig(groupId)
  const codeRequired = isCodeRequired(config)
  const authors = authorsOf(doc)
  const closed = codeRequired && config.registrationMode === 'closed'
  if (!authors.length && closed) { return '(no author)' }
  const admitted = closed ? CLOSED_ADMITTED_STATES : ADMITTED_STATES
  for (const id of new Set(authors)) {
    const state = await readUserTrust(groupId, id)
    if (SHUT_OUT_STATES.includes(state)) { return id }
    if (codeRequired && !admitted.includes(state)) { return id }
  }
  return null
}

/**
 * The trust stamp on an uploaded user-profile is the server's, never the client's: the stored doc's value
 * wins, or the field is dropped when the server holds none. Everything else (`syncScope` included) is left alone. Mutates `doc`.
 */
async function keepServerTrustStamp (db, doc) {
  if (!doc || !doc._id || !doc.form || doc.form.id !== 'user-profile') { return }
  let current = null
  try {
    current = await db.get(doc._id)
  } catch (e) {
    if (!e || e.status !== 404) { throw e }
  }
  if (current && current.syncTrustState !== undefined) {
    doc.syncTrustState = current.syncTrustState
  } else {
    delete doc.syncTrustState
  }
}

/**
 * In an improved-sync group the upload must carry the tablet's device credential (`x-device-credential`): every author
 * is the credential's user, a new doc's `createdBy` is that user, a stored doc's `createdBy` is never added or changed
 * (dropping a stored one is refused by `tokenMayWrite`). Legacy groups pass.
 * @param {object} req the upload request
 * @param {string} groupId the group from the route
 * @param {object} doc the uploaded document
 * @param {object|null} stored the stored document with the same id, or null
 * @returns {Promise<{status:number, error:string}|null>} the refusal, or null to admit
 */
async function callerRefusal (req, groupId, doc, stored) {
  const config = await readImprovedSyncConfig(groupId)
  if (!config || config.mode !== 'improved') { return unstampedRecordRefusal(doc, stored) }
  const caller = await credentialCaller(req, groupId)
  if (caller.refusal) { return caller.refusal }
  const me = caller.me
  if (authorsOf(doc).some(author => author !== me)) { return { status: 403, error: 'author_not_caller' } }
  if (stored) {
    if (doc.createdBy !== undefined && doc.createdBy !== stored.createdBy) { return { status: 403, error: 'created_by_changed' } }
  } else if (doc.createdBy !== undefined && doc.createdBy !== me) {
    return { status: 403, error: 'created_by_not_caller' }
  }
  return null
}

/**
 * A caller with no proven identity may relay a stored record that has no `createdBy` unchanged, never stamp or
 * delete it. Profiles carry no `createdBy` and are left to the other checks.
 * @param {object} doc the uploaded document
 * @param {object|null} stored the stored document with the same id, or null
 * @returns {{status:number, error:string}|null} the refusal, or null to admit
 */
function unstampedRecordRefusal (doc, stored) {
  if (!stored || stored.createdBy || (stored.form && stored.form.id === 'user-profile')) { return null }
  if (doc._deleted) { return { status: 403, error: 'unstamped_record_delete' } }
  if (doc.createdBy !== undefined) { return { status: 403, error: 'created_by_changed' } }
  return null
}

/**
 * Checks the `x-device-credential` header: verifiable, issued for this group, on a tablet that is not locked.
 * @param {object} req the request
 * @param {string} groupId the group from the route
 * @returns {Promise<{me?:string, refusal?:{status:number, error:string}}>} the caller's userProfileId, or the refusal
 */
async function credentialCaller (req, groupId) {
  const token = String(req.header('x-device-credential') || '').replace(/^Bearer\s+/i, '').trim()
  let payload = null
  try { payload = token ? verifyDeviceAccessToken(token) : null } catch (e) { payload = null }
  if (!payload || !payload.userProfileId) { return { refusal: { status: 403, error: 'device_credential_required' } } }
  const devices = new DB(`${groupId}-devices`)
  if (!await credentialIsForGroup(payload, groupId, (id) => devices.get(id))) { return { refusal: { status: 403, error: 'credential_not_for_group' } } }
  if (payload.deviceId) {
    const device = await devices.get(payload.deviceId).catch((e) => { if (e && e.status === 404) { return null } throw e })
    if (device && device.locked === true) { return { refusal: { status: 423, error: 'device_locked' } } }
  }
  return { me: String(payload.userProfileId) }
}

/**
 * Express middleware for the media upload: in an improved-sync group the caller's own credential is required and the
 * user must be admitted (`unadmittedAuthor` rules). Legacy groups pass. Runs before the multipart parser.
 */
async function requireMediaCredential (req, res, next) {
  try {
    const groupId = req.params.groupId || req.params.group
    const config = await readImprovedSyncConfig(groupId)
    if (!config || config.mode !== 'improved') { return next() }
    const caller = await credentialCaller(req, groupId)
    if (caller.refusal) { return res.status(caller.refusal.status).send({ error: caller.refusal.error }) }
    const doc = { items: [{ inputs: [{ name: 'userProfileId', value: caller.me }] }] }
    if (await unadmittedAuthor(groupId, doc)) { return res.status(403).send({ error: 'user_not_admitted' }) }
    return next()
  } catch (e) {
    return res.status(500).send({ error: 'media_credential_check_failed' })
  }
}

module.exports = { unadmittedAuthor, keepServerTrustStamp, callerRefusal, requireMediaCredential }
