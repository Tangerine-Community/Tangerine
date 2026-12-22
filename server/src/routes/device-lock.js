/**
 * Device/account lock with graceful drain, enforced server-side and learned on the device's next ping (see middleware/has-device-not-locked).
 * drainThenLock (default) allows one final push-only drain and one lock-screen message; "immediate" skips the grace window.
 * Device doc (`{groupId}-devices`): `locked: true`, `lock: { policy, scope: 'device'|'user', userProfileId?, drained, message?, lockedAt }`. Scaffold: not yet mounted.
 */
const PouchDB = require('pouchdb')
const { couchUrl } = require('../util/couch-url.js')
const log = require('tangy-log').log

function devicesDb(groupId) {
  return new PouchDB(couchUrl(`${groupId}-devices`))
}

// POST /:groupId/device/:deviceId/lock  { scope, userProfileId?, policy? }
async function lockDevice(req, res) {
  const { groupId, deviceId } = req.params
  const { scope = 'device', userProfileId, policy } = req.body || {}
  try {
    const db = devicesDb(groupId)
    const device = await db.get(deviceId)
    device.locked = true
    device.lock = {
      policy: policy || process.env.T_LOCK_POLICY || 'drainThenLock',
      scope,
      userProfileId: scope === 'user' ? userProfileId : undefined,
      drained: false,
      lockedAt: Date.now()
    }
    await db.put(device)
    // TODO(P3): best-effort push so the device shows the locked screen sooner.
    log.info(`Locked ${scope} ${deviceId}${userProfileId ? '/' + userProfileId : ''} in ${groupId}.`)
    res.send({ ok: true })
  } catch (e) {
    log.error(e)
    res.status(500).send({ error: 'lock_failed' })
  }
}

// POST /:groupId/device/:deviceId/unlock
// Admin lifts a lock. Clears the lock flag + lock metadata so the device (or user) may sync
// again on its next ping. Idempotent: unlocking an already-unlocked device is a no-op.
async function unlockDevice(req, res) {
  const { groupId, deviceId } = req.params
  try {
    const db = devicesDb(groupId)
    const device = await db.get(deviceId)
    device.locked = false
    delete device.lock
    await db.put(device)
    log.info(`Unlocked device ${deviceId} in ${groupId}.`)
    res.send({ ok: true })
  } catch (e) {
    log.error(e)
    res.status(500).send({ error: 'unlock_failed' })
  }
}

// GET /:groupId/device/:deviceId/lock-state
// Device polls this (or reads the 423 body). Tells it whether a final drain is still allowed.
async function getLockState(req, res) {
  const { groupId, deviceId } = req.params
  try {
    const device = await devicesDb(groupId).get(deviceId)
    if (!device.locked) { return res.send({ locked: false }) }
    const lock = device.lock || {}
    res.send({
      locked: true,
      scope: lock.scope || 'device',
      userProfileId: lock.userProfileId,
      // drainAllowed true only while policy is drainThenLock and it hasn't drained yet.
      drainAllowed: lock.policy === 'drainThenLock' && lock.drained !== true
    })
  } catch (e) {
    log.error(e)
    res.status(500).send({ error: 'lock_state_failed' })
  }
}

// POST /:groupId/device/:deviceId/lock-drain-complete  { message? }
// Device calls this after its final push-only drain; optionally attaches the one-off message.
async function completeDrain(req, res) {
  const { groupId, deviceId } = req.params
  const { message } = req.body || {}
  try {
    const db = devicesDb(groupId)
    const device = await db.get(deviceId)
    if (device.lock) {
      device.lock.drained = true
      // One-off only: accept a message just once, at drain time.
      if (message && !device.lock.message) {
        device.lock.message = { text: String(message).slice(0, 2000), at: Date.now() }
      }
      await db.put(device)
    }
    res.send({ ok: true })
  } catch (e) {
    log.error(e)
    res.status(500).send({ error: 'lock_drain_failed' })
  }
}

module.exports = { lockDevice, unlockDevice, getLockState, completeDrain }
