// FIRST, AND FOR ITS SIDE EFFECT ONLY — the UserService import cycle; see user-lockout.spec.ts.
import '../app.module'
import { SyncCouchdbService } from './sync-couchdb.service'
import { SyncDirection } from './sync-direction.enum'

/**
 * "Re-download all records" must seed from the manifest, not scan the changes feed from zero.
 * Pins that `sync()` does not skip the manifest and `pull()` does not reset `since` when fullSync is 'pull'.
 * Driven on the prototype with the seams `sync()` touches stubbed.
 */
describe('SyncCouchdbService — Re-download all records uses the manifest', () => {
  const SYNC_DETAILS: any = { username: 'u1', groupId: 'g1', deviceId: 'd1', deviceToken: 'improved',
    serverUrl: 'http://x/', improvedAccessToken: 'bearer-abc' }

  function makeService(opts: { storedCursor: any, manifest: any }) {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    const store = new Map<string, any>()
    store.set(svc.scopedVarKey('previousDeviceSyncLocations', SYNC_DETAILS), [])
    store.set(svc.scopedVarKey('sync-pull-last_seq', SYNC_DETAILS), opts.storedCursor)
    svc.variableService = {
      get: (k: string) => Promise.resolve(store.get(k)),
      set: (k: string, v: any) => { store.set(k, v); return Promise.resolve() },
    }
    svc.appConfigService = { getAppConfig: () => Promise.resolve({ syncCompatibilityMode: 'improved' }) }
    svc.syncMessage$ = { next: () => {} }
    svc.startSyncSession = () => Promise.resolve({ deviceSyncLocations: [] })
    svc.remoteDbFor = () => ({})
    svc.push = () => Promise.resolve({ info: { docs_written: 0, doc_write_failures: 0, last_seq: 1 } })
    const calls = { manifest: 0, pullSince: [] as any[] }
    svc.pullViaManifest = () => { calls.manifest++; return Promise.resolve(opts.manifest) }
    svc.pull = (_db: any, _remote: any, _details: any, since: any) => {
      calls.pullSince.push(since)
      return Promise.resolve({ info: { last_seq: 'head' } })
    }
    svc.pullFormResponses = () => Promise.resolve({})
    return { svc, calls, store }
  }

  const USED = { used: true, checkpointSeq: '42-abc', ids: 3, written: 3, conflictRevisions: 0, pages: 1 }
  const DECLINED = { used: false, reason: 'index-unavailable', ids: 0, written: 0, conflictRevisions: 0, pages: 1, checkpointSeq: null }

  it('re-download seeds from the manifest and the changes feed resumes at its checkpoint', async () => {
    const { svc, calls } = makeService({ storedCursor: '900-old', manifest: USED })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false, SyncDirection.pull)
    expect(calls.manifest).toBe(1)
    expect(calls.pullSince).toEqual(['42-abc'])
  })

  it('re-download with the manifest declined still re-reads everything from 0', async () => {
    const { svc, calls } = makeService({ storedCursor: '900-old', manifest: DECLINED })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false, SyncDirection.pull)
    expect(calls.manifest).toBe(1)
    expect(calls.pullSince).toEqual([0])
  })

  it('an ordinary sync with a cursor does not touch the manifest', async () => {
    const { svc, calls } = makeService({ storedCursor: '900-old', manifest: USED })
    await svc.sync({}, { ...SYNC_DETAILS }, null, false)
    expect(calls.manifest).toBe(0)
    expect(calls.pullSince).toEqual(['900-old'])
  })

  it('pull() keeps the since it is handed during a re-download instead of resetting to 0', async () => {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    svc.fullSync = 'pull'
    svc.syncMessage$ = { next: () => {} }
    svc.getPullSelector = () => ({})
    let since: any
    svc._pull = (_db: any, _remote: any, options: any) => { since = options.since; return Promise.resolve({ pulled: 0, info: {} }) }
    await svc.pull({}, {}, { ...SYNC_DETAILS }, '42-abc')
    expect(since).toBe('42-abc')
  })
})
