/**
 * "Can I close `/db` for this group yet?" Evidence, not a version claim: every in-use device has
 * `inventory.apiSyncLastSeen` newer than `inventory.dbSyncLastSeen` (stamped at `/db` credential mint,
 * see `shouldStampDbSession`). Long-silent devices are listed separately. Reports only; never flips anything.
 */

const STALE_AFTER_MS = 30 * 24 * 60 * 60 * 1000 // a device unseen for a month is not "in use"
const STAMP_THROTTLE_MS = 60 * 60 * 1000        // one write per device per hour, not per request

/**
 * Should a fresh stamp be written for this field? Throttles the hot path; each field has its own clock,
 * so a `/db` fallback right after a proxy stamp is still recorded.
 */
function shouldStamp (device, field, now = Date.now()) {
  const last = device && device.inventory && device.inventory[field]
  if (typeof last !== 'number') { return true }
  return (now - last) > STAMP_THROTTLE_MS
}

function shouldStampApiSync (device, now = Date.now()) {
  return shouldStamp(device, 'apiSyncLastSeen', now)
}

/**
 * Record that this device used a transport. Best-effort by design: a failed stamp must never fail a
 * sync — it only makes the readiness report a little less current.
 */
async function markSeen (field, { getDevice, putDevice, now = Date.now() }) {
  try {
    const device = await getDevice()
    if (!device || !shouldStamp(device, field, now)) { return false }
    device.inventory = Object.assign({}, device.inventory, { [field]: now, lastSeen: now })
    await putDevice(device)
    return true
  } catch (e) {
    return false
  }
}

/** This device replicated through the proxy. */
const markApiSyncSeen = (args) => markSeen('apiSyncLastSeen', args)

/**
 * This device was handed a credentialed `/db` session URL. Called from the mint, which is the only
 * way to reach `/db`, so it is evidence the device is on the OLD transport right now.
 */
const markDbSyncSeen = (args) => markSeen('dbSyncLastSeen', args)

/**
 * Is this mint evidence of `/db` use? A `userProfileId` means a valid improved Bearer credential, so the
 * caller replicates via the proxy; no profile id is the legacy device-token path. Never stamp every mint
 * (it runs on every sync), or a healthy proxy device looks reverted.
 */
function shouldStampDbSession (userProfileId) {
  return !userProfileId
}

/**
 * Turn a group's device docs into the report. `devices` is the raw list from `{groupId}-devices`.
 */
function summarizeTransportReadiness (devices, now = Date.now()) {
  const rows = (Array.isArray(devices) ? devices : [])
    // `type: 'improved-device'` is what `routes/device-credential-issue.js` writes; `collection: 'Device'` is the
    // legacy shape, also accepted. Matching only the legacy shape hid every real device. Exclude all else.
    .filter(d => d && (d.type === 'improved-device' || d.collection === 'Device'))
    .map(d => {
      const inventory = d.inventory || {}
      const lastSeen = typeof inventory.lastSeen === 'number' ? inventory.lastSeen : null
      const apiSyncLastSeen = typeof inventory.apiSyncLastSeen === 'number' ? inventory.apiSyncLastSeen : null
      const dbSyncLastSeen = typeof inventory.dbSyncLastSeen === 'number' ? inventory.dbSyncLastSeen : null
      // A MISSING `/db` stamp is not evidence of a fallback: every device already carrying a proxy
      // stamp predates this field, and treating absence as a revert would report a whole migrated
      // fleet as reverted on the deploy that adds it. Only a `/db` stamp that is NEWER counts.
      const revertedToDb = apiSyncLastSeen !== null && dbSyncLastSeen !== null && dbSyncLastSeen > apiSyncLastSeen
      return {
        deviceId: d._id,
        appVersion: inventory.appVersion || null,
        lastSeen,
        apiSyncLastSeen,
        dbSyncLastSeen,
        // A device is only counted as active if it has been heard from at all.
        active: lastSeen !== null && (now - lastSeen) <= STALE_AFTER_MS,
        revertedToDb,
        // "Migrated" means the proxy is the transport it used MOST RECENTLY, not ever.
        provenApiSync: apiSyncLastSeen !== null && !revertedToDb
      }
    })
  const active = rows.filter(r => r.active)
  const blocking = active.filter(r => !r.provenApiSync)
  const dormant = rows.filter(r => !r.active)
  return {
    total: rows.length,
    active: active.length,
    provenOnApi: active.filter(r => r.provenApiSync).length,
    // The only claim this module makes. False whenever ANY active device has not been seen on the
    // proxy — including when there are no devices at all, because "no evidence" is not "ready".
    safeToCloseDb: active.length > 0 && blocking.length === 0,
    blocking: blocking.map(r => r.deviceId),
    dormant: dormant.map(r => r.deviceId),
    devices: rows
  }
}

module.exports = {
  STALE_AFTER_MS,
  STAMP_THROTTLE_MS,
  shouldStamp,
  shouldStampApiSync,
  markApiSyncSeen,
  markDbSyncSeen,
  shouldStampDbSession,
  summarizeTransportReadiness
}
