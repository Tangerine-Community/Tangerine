/**
 * The readiness report answering "can `/db` be closed for this group?"; every default leans to "not ready"
 * (an optimistic error strands devices holding unsynced records).
 */
const {
  shouldStampApiSync,
  markApiSyncSeen,
  markDbSyncSeen,
  shouldStampDbSession,
  summarizeTransportReadiness,
  STALE_AFTER_MS,
  STAMP_THROTTLE_MS
} = require('./sync-transport-readiness.js')

const NOW = 1787579045393
const device = (over = {}) => ({ _id: 'device-1', collection: 'Device', ...over })

describe('shouldStampApiSync', () => {
  it('stamps a device that has never been seen on the proxy', () => {
    expect(shouldStampApiSync(device(), NOW)).toBe(true)
    expect(shouldStampApiSync(device({ inventory: {} }), NOW)).toBe(true)
    expect(shouldStampApiSync(null, NOW)).toBe(true)
  })

  it('does not write on every request', () => {
    const fresh = device({ inventory: { apiSyncLastSeen: NOW - 60 * 1000 } })
    expect(shouldStampApiSync(fresh, NOW)).toBe(false)
  })

  it('stamps again once the throttle window has passed', () => {
    const old = device({ inventory: { apiSyncLastSeen: NOW - STAMP_THROTTLE_MS - 1 } })
    expect(shouldStampApiSync(old, NOW)).toBe(true)
  })

  it('ignores a non-numeric stamp rather than trusting it', () => {
    expect(shouldStampApiSync(device({ inventory: { apiSyncLastSeen: 'yesterday' } }), NOW)).toBe(true)
  })
})

describe('markApiSyncSeen', () => {
  it('records the stamp without losing the rest of the inventory', async () => {
    let saved = null
    const written = await markApiSyncSeen({
      getDevice: async () => device({ inventory: { appVersion: 'release-uuid', androidVersion: '11' } }),
      putDevice: async (d) => { saved = d },
      now: NOW
    })
    expect(written).toBe(true)
    expect(saved.inventory.apiSyncLastSeen).toBe(NOW)
    expect(saved.inventory.appVersion).toBe('release-uuid')
    expect(saved.inventory.androidVersion).toBe('11')
  })

  it('never throws, and never fails a sync, when the write fails', async () => {
    const written = await markApiSyncSeen({
      getDevice: async () => device(),
      putDevice: async () => { throw new Error('conflict') },
      now: NOW
    })
    expect(written).toBe(false)
  })

  it('never throws when the device cannot be read', async () => {
    const written = await markApiSyncSeen({
      getDevice: async () => { throw new Error('404') },
      putDevice: async () => {},
      now: NOW
    })
    expect(written).toBe(false)
  })
})

describe('markDbSyncSeen — the other half of the evidence', () => {
  /**
   * Stamping both transports turns "ever used the proxy" into "most recently": a device whose token
   * refresh fails reverts to `/db` but keeps its `apiSyncLastSeen`.
   */
  it('records the /db stamp without disturbing the proxy stamp', async () => {
    let saved = null
    const written = await markDbSyncSeen({
      getDevice: async () => device({ inventory: { apiSyncLastSeen: NOW - 5000, appVersion: 'release-uuid' } }),
      putDevice: async (d) => { saved = d },
      now: NOW
    })
    expect(written).toBe(true)
    expect(saved.inventory.dbSyncLastSeen).toBe(NOW)
    expect(saved.inventory.apiSyncLastSeen).toBe(NOW - 5000)
    expect(saved.inventory.appVersion).toBe('release-uuid')
  })

  it('is throttled on its own clock, not the proxy stamp', async () => {
    // A device stamped on the proxy an instant ago must still record a FRESH /db stamp: the whole
    // point is to catch the fallback, and reusing the proxy throttle would hide it.
    let saved = null
    const written = await markDbSyncSeen({
      getDevice: async () => device({ inventory: { apiSyncLastSeen: NOW } }),
      putDevice: async (d) => { saved = d },
      now: NOW
    })
    expect(written).toBe(true)
    expect(saved.inventory.dbSyncLastSeen).toBe(NOW)
  })

  it('does not write again inside the throttle window', async () => {
    let wrote = false
    const written = await markDbSyncSeen({
      getDevice: async () => device({ inventory: { dbSyncLastSeen: NOW - 1000 } }),
      putDevice: async () => { wrote = true },
      now: NOW
    })
    expect(written).toBe(false)
    expect(wrote).toBe(false)
  })

  it('writes again once the window has passed', async () => {
    const written = await markDbSyncSeen({
      getDevice: async () => device({ inventory: { dbSyncLastSeen: NOW - STAMP_THROTTLE_MS - 1 } }),
      putDevice: async () => {},
      now: NOW
    })
    expect(written).toBe(true)
  })

  it('never throws, and never fails a sync, when the write fails', async () => {
    const written = await markDbSyncSeen({
      getDevice: async () => device(),
      putDevice: async () => { throw new Error('conflict') },
      now: NOW
    })
    expect(written).toBe(false)
  })

  it('never throws when the device cannot be read', async () => {
    const written = await markDbSyncSeen({
      getDevice: async () => { throw new Error('404') },
      putDevice: async () => {},
      now: NOW
    })
    expect(written).toBe(false)
  })
})

describe('shouldStampDbSession — only stamp when /db is really the transport', () => {
  /**
   * The mint runs on every sync and always returns a `/db` URL, so stamping every mint would mark proxy
   * devices as `/db` users. A user profile id on the mint means the improved (proxy) path; none means legacy `/db`.
   */
  it('does not stamp the improved (per-user) mint', () => {
    expect(shouldStampDbSession('user-profile-1')).toBe(false)
  })

  it('stamps the legacy device mint', () => {
    expect(shouldStampDbSession(undefined)).toBe(true)
  })

  it('treats an empty profile id as legacy rather than improved', () => {
    expect(shouldStampDbSession('')).toBe(true)
    expect(shouldStampDbSession(null)).toBe(true)
  })
})

describe('readiness is "most recently", not "ever"', () => {
  const both = (over) => device({ _id: 'device-1', type: 'improved-device', inventory: Object.assign({ lastSeen: NOW - 1000 }, over) })

  it('does not count a device that used /db AFTER its last proxy sync', () => {
    const report = summarizeTransportReadiness([
      both({ apiSyncLastSeen: NOW - 60000, dbSyncLastSeen: NOW - 1000 })
    ], NOW)
    expect(report.provenOnApi).toBe(0)
    expect(report.blocking).toEqual(['device-1'])
    expect(report.safeToCloseDb).toBe(false)
    expect(report.devices[0].revertedToDb).toBe(true)
  })

  it('counts a device whose proxy sync is the more recent of the two', () => {
    const report = summarizeTransportReadiness([
      both({ apiSyncLastSeen: NOW - 1000, dbSyncLastSeen: NOW - 60000 })
    ], NOW)
    expect(report.provenOnApi).toBe(1)
    expect(report.blocking).toEqual([])
    expect(report.safeToCloseDb).toBe(true)
    expect(report.devices[0].revertedToDb).toBe(false)
  })

  it('still counts a device stamped before this field existed', () => {
    // Back-compat: every device already carrying a proxy stamp predates `dbSyncLastSeen`. Treating a
    // missing /db stamp as a fallback would report a whole fleet as reverted on the deploy that adds
    // the field.
    const report = summarizeTransportReadiness([both({ apiSyncLastSeen: NOW - 1000 })], NOW)
    expect(report.provenOnApi).toBe(1)
    expect(report.safeToCloseDb).toBe(true)
  })

  it('blocks a device seen only on /db', () => {
    const report = summarizeTransportReadiness([both({ dbSyncLastSeen: NOW - 1000 })], NOW)
    expect(report.blocking).toEqual(['device-1'])
    expect(report.safeToCloseDb).toBe(false)
  })

  it('reports both timestamps so an administrator can see the fallback', () => {
    const report = summarizeTransportReadiness([
      both({ apiSyncLastSeen: NOW - 60000, dbSyncLastSeen: NOW - 1000 })
    ], NOW)
    expect(report.devices[0].apiSyncLastSeen).toBe(NOW - 60000)
    expect(report.devices[0].dbSyncLastSeen).toBe(NOW - 1000)
  })

  it('ignores a non-numeric /db stamp rather than reading it as newer', () => {
    const report = summarizeTransportReadiness([
      both({ apiSyncLastSeen: NOW - 1000, dbSyncLastSeen: 'yesterday' })
    ], NOW)
    expect(report.provenOnApi).toBe(1)
    expect(report.devices[0].dbSyncLastSeen).toBe(null)
  })
})

describe('summarizeTransportReadiness', () => {
  const seen = (id, ago, apiAgo) => device({
    _id: id,
    inventory: {
      lastSeen: NOW - ago,
      ...(apiAgo === undefined ? {} : { apiSyncLastSeen: NOW - apiAgo })
    }
  })

  it('is NOT ready while any active device has never used the proxy', () => {
    const out = summarizeTransportReadiness([
      seen('device-a', 1000, 1000),
      seen('device-b', 1000)
    ], NOW)
    expect(out.safeToCloseDb).toBe(false)
    expect(out.blocking).toEqual(['device-b'])
  })

  it('is ready when every active device has demonstrably replicated through the proxy', () => {
    const out = summarizeTransportReadiness([
      seen('device-a', 1000, 1000),
      seen('device-b', 5000, 6000)
    ], NOW)
    expect(out.safeToCloseDb).toBe(true)
    expect(out.blocking).toEqual([])
    expect(out.provenOnApi).toBe(2)
  })

  it('does not let a device in a drawer hold the group hostage', () => {
    const out = summarizeTransportReadiness([
      seen('device-a', 1000, 1000),
      seen('forgotten', STALE_AFTER_MS + 1)
    ], NOW)
    expect(out.safeToCloseDb).toBe(true)
    expect(out.dormant).toEqual(['forgotten'])
    expect(out.blocking).toEqual([])
  })

  it('is NOT ready when there is no evidence at all', () => {
    // No devices, or none ever heard from: "no evidence" is not "ready". The alternative would tell
    // an administrator to close /db on a group whose devices simply have not synced yet.
    expect(summarizeTransportReadiness([], NOW).safeToCloseDb).toBe(false)
    expect(summarizeTransportReadiness([device()], NOW).safeToCloseDb).toBe(false)
  })

  it('ignores documents that are not devices', () => {
    const out = summarizeTransportReadiness([
      seen('device-a', 1000, 1000),
      { _id: 'user-trust:someone', syncTrustState: 'trusted' },
      { _id: '_design/x' },
      null
    ], NOW)
    expect(out.total).toBe(1)
    expect(out.safeToCloseDb).toBe(true)
  })

  it('reports the app version it has, without pretending it can be ordered', () => {
    // `appVersion` is a release UUID. It is shown so an administrator can recognise a build, never
    // compared — which is exactly why readiness is evidence-based instead.
    const out = summarizeTransportReadiness([device({ inventory: { lastSeen: NOW, appVersion: 'abc-uuid' } })], NOW)
    expect(out.devices[0].appVersion).toBe('abc-uuid')
  })
})

describe('the shape of a real device document', () => {
  // Live `{groupId}-devices` documents are `type: 'improved-device'` (device-credential-issue.js);
  // `collection: 'Device'` belongs to the legacy client-written store.
  const real = (over = {}) => ({ _id: 'device-1', deviceId: 'device-1', type: 'improved-device', ...over })

  it('counts an improved-device inventory document', () => {
    const out = summarizeTransportReadiness([real({ inventory: { lastSeen: 1000, apiSyncLastSeen: 1000 } })], 1000)
    expect(out.total).toBe(1)
    expect(out.active).toBe(1)
    expect(out.provenOnApi).toBe(1)
    expect(out.safeToCloseDb).toBe(true)
  })

  it('still counts a legacy collection:Device document', () => {
    const out = summarizeTransportReadiness([{ _id: 'd', collection: 'Device', inventory: { lastSeen: 1000, apiSyncLastSeen: 1000 } }], 1000)
    expect(out.total).toBe(1)
  })

  it('ignores the other documents that share the store', () => {
    // `{groupId}-devices` also holds one `user-trust:<id>` per user — 287 of them against 14 devices
    // on the rig. Counting those as devices would make every group permanently unsafe to close.
    const out = summarizeTransportReadiness([
      real({ inventory: { lastSeen: 1000, apiSyncLastSeen: 1000 } }),
      { _id: 'user-trust:me', type: 'user-trust', syncTrustState: 'trusted' }
    ], 1000)
    expect(out.total).toBe(1)
  })
})
