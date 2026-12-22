/**
 * Backend-approved password reset: `approveReset` (POST) flags the device doc `passwordResetApproved`;
 * `getResetState` (GET, polled by the device) reports it and the server-recovery key material.
 * Scaffold: router wiring, push transport and credential-gated auth are not done; only touches the `-devices` DB.
 */
const PouchDB = require('pouchdb')
const { couchUrl } = require('../util/couch-url.js')
const log = require('tangy-log').log

function devicesDb(groupId) {
  return new PouchDB(couchUrl(`${groupId}-devices`))
}

// POST /:groupId/device/:deviceId/reset-approve  { userProfileId }
async function approveReset(req, res) {
  const { groupId, deviceId } = req.params
  const { userProfileId } = req.body || {}
  try {
    const db = devicesDb(groupId)
    const device = await db.get(deviceId)
    device.passwordResetApproved = {
      userProfileId,
      approvedAt: Date.now(),
      // Set false; device flips to true once it has completed its re-wrap.
      consumed: false
    }
    await db.put(device)
    // Best-effort push; device also learns of this on next getResetState() contact.
    try {
      // TODO(P3): dispatch push notification via PushNotification transport.
      log.info(`Password reset approved for ${userProfileId} on device ${deviceId} (${groupId}).`)
    } catch (pushErr) {
      log.warn(`Reset push failed (fallback flag set) for ${deviceId}: ${pushErr}`)
    }
    res.send({ ok: true })
  } catch (e) {
    log.error(e)
    res.status(500).send({ error: 'reset_approve_failed' })
  }
}

// GET /:groupId/device/:deviceId/reset-state
async function getResetState(req, res) {
  const { groupId, deviceId } = req.params
  try {
    const db = devicesDb(groupId)
    const device = await db.get(deviceId)
    const approval = device.passwordResetApproved
    if (approval && approval.consumed !== true) {
      res.send({
        approved: true,
        userProfileId: approval.userProfileId,
        // Only present when T_RECOVERY_ESCROW is enabled; device uses it to unwrap the vault.
        serverRecovery: process.env.T_RECOVERY_ESCROW === 'true'
          ? { keyId: device.recoveryKeyId || null }
          : null
      })
    } else {
      res.send({ approved: false })
    }
  } catch (e) {
    log.error(e)
    res.status(500).send({ error: 'reset_state_failed' })
  }
}

// POST /:groupId/device/:deviceId/reset-acknowledge
// Device confirms it has completed its re-wrap; clear the flag so it is not re-served.
async function acknowledgeReset(req, res) {
  const { groupId, deviceId } = req.params
  try {
    const db = devicesDb(groupId)
    const device = await db.get(deviceId)
    if (device.passwordResetApproved) {
      device.passwordResetApproved.consumed = true
      await db.put(device)
    }
    res.send({ ok: true })
  } catch (e) {
    log.error(e)
    res.status(500).send({ error: 'reset_acknowledge_failed' })
  }
}

module.exports = { approveReset, getResetState, acknowledgeReset }
