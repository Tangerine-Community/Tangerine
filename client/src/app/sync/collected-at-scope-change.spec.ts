// FIRST, AND FOR ITS SIDE EFFECT ONLY — the UserService import cycle; see user-lockout.spec.ts.
import '../app.module'
import { SyncCouchdbService } from './sync-couchdb.service'

/**
 * A change to the "collected here" locations is a scope change like any other:
 * upload first, rebuild, download from zero.
 */
describe('SyncCouchdbService — a "collected here" change is a scope change (finding 122)', () => {
  const SYNC_DETAILS: any = { username: 'u1', groupId: 'g1', deviceId: 'd1', deviceToken: 'improved',
    serverUrl: 'http://x/', improvedAccessToken: 'bearer-abc' }
  const KIZ = { value: [{ level: 'school', value: '12210559' }], showLevels: ['school'] }
  const OTHER = { value: [{ level: 'school', value: '99999999' }], showLevels: ['school'] }

  function makeService(opts: { previousCollected: any, currentCollected: any, rebuildOk?: boolean }) {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    const store = new Map<string, any>()
    const key = (k: string) => svc.scopedVarKey(k, SYNC_DETAILS)
    store.set(key('previousDeviceSyncLocations'), [KIZ])
    store.set(key('previousAccessRevision'), 3)
    store.set(key('sync-pull-last_seq'), '900-old')
    if (opts.previousCollected !== undefined) { store.set(key('previousCollectedAtLocations'), opts.previousCollected) }
    svc.variableService = {
      get: (k: string) => Promise.resolve(store.get(k)),
      set: (k: string, v: any) => { store.set(k, v); return Promise.resolve() },
    }
    svc.appConfigService = { getAppConfig: () => Promise.resolve({ syncCompatibilityMode: 'improved' }) }
    svc.syncMessage$ = { next: () => {} }
    svc.startSyncSession = () => Promise.resolve({ deviceSyncLocations: [KIZ], collectedAtLocations: opts.currentCollected, accessRevision: 3 })
    svc.remoteDbFor = () => ({})
    const order: string[] = []
    svc.push = () => { order.push('push'); return Promise.resolve({ info: { docs_written: 0, doc_write_failures: 0, last_seq: 1 } }) }
    svc.reOnboardUser = () => { order.push('rebuild'); return Promise.resolve(opts.rebuildOk === false ? null : { fresh: true }) }
    svc.pullViaManifest = () => Promise.resolve({ used: false })
    const pullSince: any[] = []
    svc.pull = (_db: any, _remote: any, _details: any, since: any) => { order.push('pull'); pullSince.push(since); return Promise.resolve({ info: { last_seq: 'head' } }) }
    svc.pullFormResponses = () => Promise.resolve({})
    return { svc, order, pullSince, stored: () => store.get(key('previousCollectedAtLocations')) }
  }

  it('adding "collected here" to an unchanged location scope rebuilds and downloads from zero', async () => {
    const { svc, order, pullSince, stored } = makeService({ previousCollected: [], currentCollected: [KIZ] })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(order).toContain('rebuild')
    expect(pullSince).toEqual([0])
    expect(stored()).toEqual([KIZ])
  })

  it('removing "collected here" is a scope change too', async () => {
    const { svc, order, pullSince } = makeService({ previousCollected: [KIZ], currentCollected: [] })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(order).toContain('rebuild')
    expect(pullSince).toEqual([0])
  })

  it('moving "collected here" to another location is a scope change', async () => {
    const { svc, order } = makeService({ previousCollected: [KIZ], currentCollected: [OTHER] })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(order).toContain('rebuild')
  })

  it('a rebuild that aborts leaves the new collected-here unrecorded, so the next sync retries', async () => {
    const { svc, stored } = makeService({ previousCollected: [], currentCollected: [KIZ], rebuildOk: false })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(stored()).toEqual([])
  })

  it('ADMIT: an unchanged collected-here keeps the cursor and does not rebuild', async () => {
    const { svc, order, pullSince } = makeService({ previousCollected: [KIZ], currentCollected: [KIZ] })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(order).not.toContain('rebuild')
    expect(pullSince).toEqual(['900-old'])
  })

  it('ADMIT: absent on the server and never recorded is no change (an older server)', async () => {
    const { svc, order, pullSince } = makeService({ previousCollected: [], currentCollected: undefined })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(order).not.toContain('rebuild')
    expect(pullSince).toEqual(['900-old'])
  })

  it('an upgraded tablet with "collected here" ON and nothing recorded rebuilds (it may have missed records)', async () => {
    const { svc, order, pullSince, stored } = makeService({ previousCollected: undefined, currentCollected: [KIZ] })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(order).toContain('rebuild')
    expect(pullSince).toEqual([0])
    expect(stored()).toEqual([KIZ])
  })

  it('...and if that rebuild aborts, nothing is recorded, so the next sync retries', async () => {
    const { svc, stored } = makeService({ previousCollected: undefined, currentCollected: [KIZ], rebuildOk: false })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(stored()).toBeUndefined()
  })

  it('ADMIT: an upgraded tablet with "collected here" OFF records a baseline without rebuilding', async () => {
    const { svc, order, pullSince, stored } = makeService({ previousCollected: undefined, currentCollected: [] })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(order).not.toContain('rebuild')
    expect(pullSince).toEqual(['900-old'])
    expect(stored()).toEqual([])
  })
})

/**
 * Turning "my own records" ON makes the next sync download from zero.
 * Turning it off, or leaving it, keeps the pull position.
 */
describe('SyncCouchdbService — turning "my own records" on downloads from zero', () => {
  const SYNC_DETAILS: any = { username: 'u1', groupId: 'g1', deviceId: 'd1', deviceToken: 'improved',
    serverUrl: 'http://x/', improvedAccessToken: 'bearer-abc' }
  const KIZ = { value: [{ level: 'school', value: '12210559' }], showLevels: ['school'] }

  function makeService(opts: { previousOwn: any, currentOwn: any }) {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    const store = new Map<string, any>()
    const key = (k: string) => svc.scopedVarKey(k, SYNC_DETAILS)
    store.set(key('previousDeviceSyncLocations'), [KIZ])
    store.set(key('previousCollectedAtLocations'), [])
    store.set(key('previousAccessRevision'), 3)
    store.set(key('sync-pull-last_seq'), '900-old')
    if (opts.previousOwn !== undefined) { store.set(key('previousSyncCreatedByMe'), opts.previousOwn) }
    svc.variableService = {
      get: (k: string) => Promise.resolve(store.get(k)),
      set: (k: string, v: any) => { store.set(k, v); return Promise.resolve() },
    }
    svc.appConfigService = { getAppConfig: () => Promise.resolve({ syncCompatibilityMode: 'improved' }) }
    svc.syncMessage$ = { next: () => {} }
    svc.startSyncSession = () => Promise.resolve({ deviceSyncLocations: [KIZ], collectedAtLocations: [],
      accessRevision: 3, syncCreatedByMe: opts.currentOwn })
    svc.remoteDbFor = () => ({})
    const order: string[] = []
    svc.push = () => { order.push('push'); return Promise.resolve({ info: { docs_written: 0, doc_write_failures: 0, last_seq: 1 } }) }
    svc.reOnboardUser = () => { order.push('rebuild'); return Promise.resolve({ fresh: true }) }
    svc.pullViaManifest = () => Promise.resolve({ used: false })
    const pullSince: any[] = []
    svc.pull = (_db: any, _remote: any, _details: any, since: any) => { order.push('pull'); pullSince.push(since); return Promise.resolve({ info: { last_seq: 'head' } }) }
    svc.pullFormResponses = () => Promise.resolve({})
    return { svc, order, pullSince, stored: () => store.get(key('previousSyncCreatedByMe')) }
  }

  it('off to on downloads from zero without a rebuild, and records on', async () => {
    const { svc, order, pullSince, stored } = makeService({ previousOwn: false, currentOwn: true })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(pullSince).toEqual([0])
    expect(order).not.toContain('rebuild')
    expect(stored()).toBe(true)
  })

  it('a second sync with own still on keeps the position it reached', async () => {
    const { svc, pullSince } = makeService({ previousOwn: true, currentOwn: true })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(pullSince).toEqual(['900-old'])
  })

  it('ADMIT: on to off keeps the position and records off', async () => {
    const { svc, pullSince, stored } = makeService({ previousOwn: true, currentOwn: false })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(pullSince).toEqual(['900-old'])
    expect(stored()).toBe(false)
  })

  it('ADMIT: nothing recorded (an upgraded tablet) records a baseline without a re-download', async () => {
    const { svc, pullSince, stored } = makeService({ previousOwn: undefined, currentOwn: true })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(pullSince).toEqual(['900-old'])
    expect(stored()).toBe(true)
  })

  it('ADMIT: an older server that sends no own setting is treated as off', async () => {
    const { svc, pullSince, stored } = makeService({ previousOwn: false, currentOwn: undefined })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(pullSince).toEqual(['900-old'])
    expect(stored()).toBe(false)
  })
})

describe('SyncCouchdbService — a scope change wipes the tablet even with set-aside records', () => {
  const SYNC_DETAILS: any = { username: 'u1', groupId: 'g1', deviceId: 'd1', deviceToken: 'improved',
    serverUrl: 'http://x/', improvedAccessToken: 'bearer-abc' }

  function makeService() {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    const store = new Map<string, any>()
    store.set('sync-push-refused-ids:u1', [{ id: 'refused-1', reason: 'forbidden', tries: 3, version: 'v1' }])
    svc.variableService = {
      get: (k: string) => Promise.resolve(store.get(k)),
      set: (k: string, v: any) => { store.set(k, v); return Promise.resolve() },
    }
    svc.syncMediaService = { countPendingMediaFiles: () => Promise.resolve(0) }
    svc.userService = {
      getUserAccount: () => Promise.resolve({ userUUID: 'p1', _id: 's1' }),
      createUserDatabase: () => Promise.resolve({ fresh: true, db: { bulkDocs: () => Promise.resolve([]) } }),
    }
    const destroyed: string[] = []
    const userDb: any = {
      db: { allDocs: () => Promise.resolve({ rows: [{ id: 'refused-1' }] }), get: () => Promise.resolve({ _id: 'p1', _rev: '1-a' }) },
      destroy: () => { destroyed.push('u1'); return Promise.resolve() },
    }
    const remoteDb: any = { allDocs: () => Promise.resolve({ rows: [] }) }
    return { svc, store, destroyed, userDb, remoteDb }
  }

  it('rebuilds after a clean push although a refused record is set aside, and empties the set-aside list', async () => {
    const { svc, store, destroyed, userDb, remoteDb } = makeService()
    const fresh = await svc.reOnboardUser(userDb, remoteDb, SYNC_DETAILS, {}, true)
    expect(fresh && fresh.fresh).toBe(true)
    expect(destroyed).toEqual(['u1'])
    expect(store.get('sync-push-refused-ids:u1')).toEqual([])
  })

  it('ADMIT: a push that did not complete keeps the database and the set-aside list', async () => {
    const { svc, store, destroyed, userDb, remoteDb } = makeService()
    const fresh = await svc.reOnboardUser(userDb, remoteDb, SYNC_DETAILS, {}, false)
    expect(fresh).toBeNull()
    expect(destroyed).toEqual([])
    expect(store.get('sync-push-refused-ids:u1').length).toBe(1)
  })
})

/**
 * A tablet with no saved sync scope (an upgraded app, or the first sync after the user is confirmed)
 * keeps its records, saves the scope and downloads from zero.
 */
describe('SyncCouchdbService — no scope saved before is not a scope change', () => {
  const KIZ = { value: [{ level: 'school', value: '12210559' }], showLevels: ['school'] }
  const OTHER = { value: [{ level: 'school', value: '99999999' }], showLevels: ['school'] }

  function makeService(opts: { previous?: any, current: any, collected?: any, mode?: string }) {
    const details: any = { username: 'u1', groupId: 'g1', deviceId: 'd1', deviceToken: 'improved',
      serverUrl: 'http://x/', improvedAccessToken: 'bearer-abc' }
    const svc: any = Object.create(SyncCouchdbService.prototype)
    const store = new Map<string, any>()
    const key = (k: string) => svc.scopedVarKey(k, details)
    store.set(key('sync-pull-last_seq'), '900-old')
    if (opts.previous !== undefined) { store.set(key('previousDeviceSyncLocations'), opts.previous) }
    svc.variableService = {
      get: (k: string) => Promise.resolve(store.get(k)),
      set: (k: string, v: any) => { store.set(k, v); return Promise.resolve() },
    }
    svc.appConfigService = { getAppConfig: () => Promise.resolve({ syncCompatibilityMode: opts.mode || 'improved' }) }
    svc.syncMessage$ = { next: () => {} }
    svc.startSyncSession = () => Promise.resolve({ deviceSyncLocations: opts.current, collectedAtLocations: opts.collected, accessRevision: 1 })
    svc.remoteDbFor = () => ({})
    const order: string[] = []
    svc.push = () => { order.push('push'); return Promise.resolve({ info: { docs_written: 0, doc_write_failures: 0, last_seq: 1 } }) }
    svc.reOnboardUser = () => { order.push('rebuild'); return Promise.resolve({ fresh: true }) }
    svc.deviceService = { getDevice: () => Promise.resolve({}) }
    svc.userService = {
      reinstallSharedUserDatabase: () => { order.push('reinstall'); return Promise.resolve() },
      getUserDatabase: () => Promise.resolve({}),
    }
    svc.pullViaManifest = () => Promise.resolve({ used: false })
    const pullSince: any[] = []
    svc.pull = (_db: any, _remote: any, _details: any, since: any) => { order.push('pull'); pullSince.push(since); return Promise.resolve({ info: { last_seq: 'head' } }) }
    svc.pullFormResponses = () => Promise.resolve({})
    const run = () => svc.sync({}, { ...details }, null, false)
    return { run, svc, order, pullSince, saved: (k: string) => store.get(key(k)) }
  }

  it('keeps the tablet records, uploads, saves the scope and downloads from zero', async () => {
    const { run, order, pullSince, saved } = makeService({ current: [KIZ], collected: [] })
    await run()
    expect(order).toEqual(['push', 'pull'])
    expect(pullSince).toEqual([0])
    expect(saved('previousDeviceSyncLocations')).toEqual([KIZ])
  })

  it('keeps them when "collected here" is on too, and saves that', async () => {
    const { run, order, pullSince, saved } = makeService({ current: [KIZ], collected: [KIZ] })
    await run()
    expect(order).not.toContain('rebuild')
    expect(pullSince).toEqual([0])
    expect(saved('previousCollectedAtLocations')).toEqual([KIZ])
  })

  it('a user with no locations is saved as such, so the next sync neither rebuilds nor starts again', async () => {
    const { run, order, pullSince, saved } = makeService({ current: [] })
    await run()
    await run()
    expect(order).not.toContain('rebuild')
    expect(saved('previousDeviceSyncLocations')).toEqual([])
    expect(pullSince[1]).not.toBe(0)
  })

  it('the first real change after that still rebuilds', async () => {
    const { run, svc, order } = makeService({ current: [KIZ], collected: [] })
    await run()
    svc.startSyncSession = () => Promise.resolve({ deviceSyncLocations: [OTHER], collectedAtLocations: [], accessRevision: 1 })
    await run()
    expect(order).toContain('rebuild')
  })

  it('ADMIT: a group not on Improved sync behaves as before', async () => {
    const { run, order } = makeService({ current: [KIZ], collected: [], mode: 'sync-protocol-2' })
    await run()
    expect(order).toContain('reinstall')
  })
})
