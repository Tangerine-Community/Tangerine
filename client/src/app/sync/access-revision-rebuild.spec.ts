// FIRST, AND FOR ITS SIDE EFFECT ONLY — the UserService import cycle; see user-lockout.spec.ts.
import '../app.module'
import { SyncCouchdbService } from './sync-couchdb.service'
import { accessRevisionStep } from './access-revision'

/**
 * A user who loses a record gets the tablet rebuilt when the server moves `accessRevision`.
 * Upload first; rebuild and download only if it succeeded, else the counter stays unrecorded and sync retries.
 */
describe('accessRevisionStep', () => {
  const plain = { isFirstSync: false, rebuiltThisSync: false }
  it('rebuilds when the counter moved', () => {
    expect(accessRevisionStep(2, 3, plain)).toBe('rebuild')
  })
  it('ADMIT: an unchanged counter does nothing', () => {
    expect(accessRevisionStep(3, 3, plain)).toBe('none')
  })
  it('records without rebuilding the first time a counter is seen (an upgraded tablet)', () => {
    expect(accessRevisionStep(undefined, 3, plain)).toBe('record')
  })
  it('records without rebuilding on a first sync -- the database is fresh already', () => {
    expect(accessRevisionStep(2, 3, { isFirstSync: true, rebuiltThisSync: false })).toBe('record')
  })
  it('records without a second rebuild when a scope change already rebuilt this sync', () => {
    expect(accessRevisionStep(2, 3, { isFirstSync: false, rebuiltThisSync: true })).toBe('record')
  })
  it('does nothing when the server sent no counter (legacy path, or the store was unreadable)', () => {
    expect(accessRevisionStep(2, null, plain)).toBe('none')
    expect(accessRevisionStep(2, undefined, plain)).toBe('none')
  })
})

describe('SyncCouchdbService — rebuild after a lost record', () => {
  const SYNC_DETAILS: any = { username: 'u1', groupId: 'g1', deviceId: 'd1', deviceToken: 'improved',
    serverUrl: 'http://x/', improvedAccessToken: 'bearer-abc' }

  function makeService(opts: { previous: any, current: any, pushClean?: boolean, rebuildOk?: boolean }) {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    const store = new Map<string, any>()
    const key = (k: string) => svc.scopedVarKey(k, SYNC_DETAILS)
    store.set(key('previousDeviceSyncLocations'), [])
    store.set(key('sync-pull-last_seq'), '900-old')
    if (opts.previous !== undefined) { store.set(key('previousAccessRevision'), opts.previous) }
    svc.variableService = {
      get: (k: string) => Promise.resolve(store.get(k)),
      set: (k: string, v: any) => { store.set(k, v); return Promise.resolve() },
    }
    svc.appConfigService = { getAppConfig: () => Promise.resolve({ syncCompatibilityMode: 'improved' }) }
    svc.syncMessage$ = { next: () => {} }
    svc.startSyncSession = () => Promise.resolve({ deviceSyncLocations: [], accessRevision: opts.current })
    svc.remoteDbFor = () => ({})
    const order: string[] = []
    // A push that keeps writing documents never reaches the clean "nothing left to send" state.
    svc.push = () => {
      order.push('push')
      return Promise.resolve({ info: { docs_written: opts.pushClean === false ? 3 : 0, doc_write_failures: 0, last_seq: 1 } })
    }
    svc.reOnboardUser = (_db: any, _remote: any, _details: any, _cfg: any, hadPushSuccess: boolean) => {
      order.push('rebuild:' + hadPushSuccess)
      return Promise.resolve(opts.rebuildOk === false ? null : { fresh: true })
    }
    svc.pullViaManifest = () => Promise.resolve({ used: false })
    const pullSince: any[] = []
    svc.pull = (_db: any, _remote: any, _details: any, since: any) => {
      order.push('pull'); pullSince.push(since)
      return Promise.resolve({ info: { last_seq: 'head' } })
    }
    svc.pullFormResponses = () => Promise.resolve({})
    return { svc, order, pullSince, stored: () => store.get(key('previousAccessRevision')) }
  }

  it('uploads first, rebuilds only after the clean upload, then downloads everything', async () => {
    const { svc, order, pullSince, stored } = makeService({ previous: 2, current: 3 })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(order.indexOf('push')).toBeLessThan(order.indexOf('rebuild:true'))
    expect(order.indexOf('rebuild:true')).toBeLessThan(order.indexOf('pull'))
    expect(pullSince).toEqual([0])
    expect(stored()).toBe(3)
  })

  it('an upload that did not complete cleanly does NOT rebuild, and the next sync tries again', async () => {
    const { svc, order, pullSince, stored } = makeService({ previous: 2, current: 3, pushClean: false })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(order.filter(s => s.startsWith('rebuild'))).toEqual([])
    expect(pullSince).toEqual(['900-old'])
    expect(stored()).toBe(2)
  })

  it('a rebuild that aborts keeps the counter unrecorded, so the next sync tries again', async () => {
    const { svc, stored } = makeService({ previous: 2, current: 3, rebuildOk: false })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(stored()).toBe(2)
  })

  it('ADMIT: a teacher who lost nothing syncs normally -- no rebuild, cursor kept', async () => {
    const { svc, order, pullSince, stored } = makeService({ previous: 3, current: 3 })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(order.filter(s => s.startsWith('rebuild'))).toEqual([])
    expect(pullSince).toEqual(['900-old'])
    expect(stored()).toBe(3)
  })
})
