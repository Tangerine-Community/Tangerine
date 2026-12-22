/**
 * The one server-side device-lock check (credential issue/refresh, sync, app update), reading `locked` off the `{groupId}-devices` doc.
 * Passes through when the devices DB or doc is missing; only an explicit `locked === true` blocks.
 */
const PouchDB = require('pouchdb')
const { couchUrl } = require('../util/couch-url.js')
const log = require('tangy-log').log

module.exports = async function (req, res, next) {
  const groupId = req.header('groupId')
  const deviceId = req.header('deviceId')

  // No device identity on the request → nothing to lock (e.g. admin/upload-token paths).
  if (!groupId || !deviceId) {
    return next()
  }

  let device
  try {
    const groupDevicesDb = new PouchDB(couchUrl(`${groupId}-devices`))
    device = await groupDevicesDb.get(deviceId)
  } catch (e) {
    // Missing DB or doc → legacy group / unknown device. Do not block here; other
    // middleware (token check) is responsible for authenticating. Fail open.
    return next()
  }

  if (device && device.locked === true) {
    // Drain-then-lock grace: one final push-only drain (`x-final-drain` header) while policy is
    // drainThenLock and the device has not yet drained.
    const lock = device.lock || {}
    const drainAllowed = lock.policy === 'drainThenLock' && lock.drained !== true
    if (drainAllowed && req.header('x-final-drain') === 'true') {
      return next()
    }
    const msg = `Device ${deviceId} is locked in group ${groupId}. Access denied at ${req.url}.`
    log.warn(msg)
    return res.status(423).send({ error: 'device_locked', message: msg, drainAllowed })
  }

  return next()
}
