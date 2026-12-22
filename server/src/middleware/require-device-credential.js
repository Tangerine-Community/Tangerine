/**
 * Gate for server-mediated sync routes: identity comes only from the signed device credential (never body, query or device id).
 * Trust is re-read every request from the server-only `user-trust:<id>` doc in `{groupId}-devices`; no record means refuse.
 */
const DB = require('../db.js')
const log = require('tangy-log').log
const { verifyDeviceAccessToken, credentialIsForGroup } = require('../device-credential')
const { isSafeGroupId } = require('../util/safe-names.js')
const { classifySyncRequest } = require('../security/sync-proxy-policy.js')
const { trustDocId, userTrustFromDoc, trustRefusal } = require('../routes/device-credential-issue-doc-readers.js')

const { definePolicy } = require('../security/policy.js');

module.exports = definePolicy({ name: 'device-in-group', scope: 'group-from-route', proof: 'middleware/require-device-credential.spec.js',
  describe: 'A signed device credential naming this group, plus a trusted device record in THIS group. Stricter than membership.' },
async function requireDeviceCredential (req, res, next) {
  const groupId = req.params.groupId || req.params.group
  if (!isSafeGroupId(groupId)) { return res.status(400).send({ error: 'invalid_group' }) }

  const auth = (req.header && req.header('authorization')) || (req.headers && req.headers.authorization) || ''
  const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length).trim() : null
  if (!token) { return res.status(401).send({ error: 'missing_credential' }) }

  let payload = null
  try {
    payload = verifyDeviceAccessToken(token)
  } catch (e) {
    payload = null
  }
  if (!payload || !payload.userProfileId) {
    return res.status(401).send({ error: 'invalid_credential' })
  }

  // The credential must have been issued for THIS group. One secret signs for every group, so a
  // token from group A used to pass here wherever its profile id was trusted -- and trust can be
  // planted. A pre-claim token passes only where this group's device row shows it issued it.
  const devices = new DB(`${groupId}-devices`)
  // The device row is read once per request and shared with credentialIsForGroup. Deliberately not
  // memoised in hot-path-cache: an 'immediate' lock is for a stolen tablet and must bite on the next
  // request, not a TTL later. A missing row means "no lock", as at sync-session start.
  let deviceRead = null
  const readDevice = (id) => {
    if (id !== payload.deviceId) { return devices.get(id) }
    if (!deviceRead) { deviceRead = devices.get(id) }
    return deviceRead
  }
  let forGroup
  try {
    forGroup = await credentialIsForGroup(payload, groupId, readDevice)
  } catch (e) {
    log.warn(`requireDeviceCredential: could not read device ${payload.deviceId} in ${groupId}: ${e.message || e}`)
    return res.status(503).send({ error: 'device_lookup_failed' })
  }
  if (!forGroup) {
    return res.status(401).send({ error: 'credential_not_for_group' })
  }

  // Per-request device-lock gate for tokens minted before the lock; same 423 and drain rule as refresh().
  // The drain grace allows only requests that carry no document back to the device (never a read or the manifest).
  let device = null
  if (payload.deviceId) {
    try {
      device = await readDevice(payload.deviceId)
    } catch (e) {
      if (!e || e.status !== 404) {
        log.warn(`requireDeviceCredential: could not read device ${payload.deviceId} in ${groupId}`)
        return res.status(503).send({ error: 'device_lookup_failed' })
      }
    }
  }
  if (device && device.locked === true) {
    const lock = device.lock || {}
    const drainAllowed = lock.policy === 'drainThenLock' && lock.drained !== true
    const dbPath = /^\/api\/[^/]+\/sync\/db(\/.*)?$/.exec(req.path || '')
    const verdict = dbPath ? classifySyncRequest(req.method, dbPath[1] || '/', req.body) : null
    if (!(drainAllowed && verdict && verdict.allowed && !verdict.filterResponse)) {
      return res.status(423).send({ error: 'device_locked', drainAllowed })
    }
  }

  let trustState = null
  try {
    trustState = userTrustFromDoc(await devices.get(trustDocId(payload.userProfileId)))
  } catch (e) {
    // Only a missing record is "not trusted". An unreadable one is 503 (as at sync-session start): a 401
    // here makes the tablet treat a working credential as invalid during an outage.
    if (!e || (e.status !== 404 && e.statusCode !== 404)) {
      log.warn(`requireDeviceCredential: could not read trust for ${payload.userProfileId} in ${groupId}: ${(e && e.message) || e}`)
      return res.status(503).send({ error: 'trust_lookup_failed' })
    }
  }
  // The same refusal as sync-session start. A locked or blocked user has no final drain, not even a push.
  const refusal = trustRefusal(trustState)
  if (refusal) { return res.status(refusal.status).send(refusal.body) }

  req.deviceCredential = payload
  req.userProfileId = payload.userProfileId
  next()
}
);
