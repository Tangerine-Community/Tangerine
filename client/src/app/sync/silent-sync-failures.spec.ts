// FIRST, AND FOR ITS SIDE EFFECT ONLY — the UserService import cycle; see user-lockout.spec.ts.
import '../app.module'
import { Subject } from 'rxjs'
import { SyncCouchdbService } from './sync-couchdb.service'
import { SyncMediaService } from './sync-media.service'
import { SyncScopeService } from './sync-scope.service'
import { ImprovedCredentialService } from './improved-credential.service'
import { SyncRecordsComponent } from '../core/sync-records/sync-records/sync-records.component'
import { MediaQueueService } from './media-queue.service'
import { createSyncFormIndex } from './create-sync-form-index'
import PouchDB from 'pouchdb'

/**
 * SILENT SYNC FAILURES (2026-11-17). The rule every case below enforces: a write or read that FAILED
 * must never advance a cursor, record a state as reached, or read as "nothing there". When unsure,
 * keep the data and the cursor where they were, surface an error, and let the next sync retry.
 */

function fakeReplication () {
  const handlers: any = {}
  const replication: any = { on: (event: string, fn: any) => { handlers[event] = fn; return replication } }
  return { handlers, replication }
}

function memoryVariables (store: Map<string, any>) {
  return {
    get: (k: string) => Promise.resolve(store.get(k)),
    set: (k: string, v: any) => { store.set(k, v); return Promise.resolve() }
  }
}

describe('SyncCouchdbService._pull — a failed document write never advances the pull cursor', () => {
  function makePull () {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    const store = new Map<string, any>()
    svc.variableService = memoryVariables(store)
    svc.syncMessage$ = { next: () => {} }
    const { handlers, replication } = fakeReplication()
    const userDb = { db: { replicate: { from: () => replication } } }
    const promise = svc._pull(userDb, {}, { pulled: 0, lastSeqKey: 'CURSOR' })
    return { store, handlers, promise }
  }

  it('ADMIT: a clean batch banks its last_seq and a clean completion resolves', async () => {
    const { store, handlers, promise } = makePull()
    await handlers.change({ docs_written: 2, doc_write_failures: 0, errors: [], last_seq: '10-a' })
    expect(store.get('CURSOR')).toBe('10-a')
    handlers.complete({ docs_written: 2, doc_write_failures: 0, errors: [], last_seq: '10-a' })
    const status = await promise
    expect(status.pulled).toBe(2)
  })

  it('stops banking the cursor once any document in the run failed to write', async () => {
    const { store, handlers, promise } = makePull()
    promise.catch(() => {})
    await handlers.change({ docs_written: 2, doc_write_failures: 0, errors: [], last_seq: '10-a' })
    // PouchDB's change info is CUMULATIVE: once a failure is counted it stays counted.
    await handlers.change({ docs_written: 3, doc_write_failures: 1, errors: [{ id: 'resp-b', name: 'forbidden', reason: 'no' }], last_seq: '20-b' })
    await handlers.change({ docs_written: 5, doc_write_failures: 1, errors: [{ id: 'resp-b', name: 'forbidden', reason: 'no' }], last_seq: '30-c' })
    expect(store.get('CURSOR')).toBe('10-a')
  })

  it('a completion that carries write failures REJECTS, so the caller does not bank last_seq either', async () => {
    const { handlers, promise } = makePull()
    handlers.complete({ docs_written: 3, doc_write_failures: 1, errors: [{ id: 'resp-b', name: 'forbidden', reason: 'no' }], last_seq: '20-b' })
    await expectAsync(promise).toBeRejected()
  })

  it('a replicate() that throws synchronously rejects instead of hanging the sync forever', async () => {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    svc.variableService = memoryVariables(new Map())
    svc.syncMessage$ = { next: () => {} }
    const userDb = { db: { replicate: { from: () => { throw new Error('boom') } } } }
    const settled = svc._pull(userDb, {}, { pulled: 0 }).then(() => 'resolved', () => 'rejected')
    const timeout = new Promise(resolve => setTimeout(() => resolve('hung'), 500))
    expect(await Promise.race([settled, timeout])).toBe('rejected')
  })
})

describe('SyncCouchdbService.sync — cursors and recorded state follow only what actually happened', () => {
  const SYNC_DETAILS: any = { username: 'u1', groupId: 'g1', deviceId: 'd1', deviceToken: 'improved',
    serverUrl: 'http://x/', improvedAccessToken: 'bearer-abc' }

  function makeService (opts: { pushClean?: boolean, previousLocations?: any, rebuildOk?: boolean, pullThrowsOnce?: boolean }) {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    const store = new Map<string, any>()
    const key = (k: string) => svc.scopedVarKey(k, SYNC_DETAILS)
    store.set(key('previousDeviceSyncLocations'), opts.previousLocations || [])
    store.set(key('sync-pull-last_seq'), '900-old')
    store.set(key('sync-push-last_seq'), 'PUSH-OLD')
    store.set(key('previousAccessRevision'), 1)
    svc.variableService = memoryVariables(store)
    svc.appConfigService = { getAppConfig: () => Promise.resolve({ syncCompatibilityMode: 'improved' }) }
    svc.syncMessage$ = { next: () => {} }
    svc.startSyncSession = () => Promise.resolve({ deviceSyncLocations: [], accessRevision: 1 })
    svc.remoteDbFor = () => ({})
    // A push that keeps writing documents never reaches the clean state: the loop gives up.
    svc.push = () => Promise.resolve({ info: { docs_written: opts.pushClean === false ? 3 : 0, doc_write_failures: 0, last_seq: 'PUSH-NEW' } })
    const rebuilds: boolean[] = []
    svc.reOnboardUser = (_db: any, _remote: any, _details: any, _cfg: any, hadPushSuccess: boolean) => {
      rebuilds.push(hadPushSuccess)
      return Promise.resolve(opts.rebuildOk === false ? null : { fresh: true })
    }
    svc.pullViaManifest = () => Promise.resolve({ used: false })
    let pulls = 0
    svc.pull = () => {
      pulls++
      if (opts.pullThrowsOnce && pulls === 1) { return Promise.reject(new Error('unexpected')) }
      return Promise.resolve({ info: { last_seq: 'PULL-HEAD' } })
    }
    svc.pullFormResponses = () => Promise.resolve({})
    const userDb = { changes: () => Promise.resolve({ last_seq: 'LOCAL-TIP' }) }
    return { svc, store, key, rebuilds, userDb }
  }

  it('ADMIT: a clean push banks the push cursor and a clean pull banks the pull cursor', async () => {
    const { svc, store, key, userDb } = makeService({})
    await svc.sync(userDb, { ...SYNC_DETAILS }, null, false)
    expect(store.get(key('sync-push-last_seq'))).toBe('PUSH-NEW')
    expect(store.get(key('sync-pull-last_seq'))).toBe('PULL-HEAD')
  })

  it('a pull that throws does NOT move the push cursor to the local tip when the push gave up', async () => {
    const { svc, store, key, userDb } = makeService({ pushClean: false, pullThrowsOnce: true })
    await svc.sync(userDb, { ...SYNC_DETAILS }, null, false)
    // Unpushed documents sit between PUSH-OLD and LOCAL-TIP; moving the cursor would skip them for good.
    expect(store.get(key('sync-push-last_seq'))).toBe('PUSH-OLD')
  }, 15000)

  it('a scope change whose rebuild ABORTED is not recorded, so the next sync retries the rebuild', async () => {
    const previous = [{ location: [{ level: 'school', value: 'old' }], showLevels: ['school'] }]
    const { svc, store, key, rebuilds, userDb } = makeService({ previousLocations: previous, rebuildOk: false })
    await svc.sync(userDb, { ...SYNC_DETAILS }, null, false)
    expect(rebuilds).toEqual([true])
    expect(store.get(key('previousDeviceSyncLocations'))).toEqual(previous)
  })

  it('ADMIT: a scope change whose rebuild succeeded is recorded', async () => {
    const previous = [{ location: [{ level: 'school', value: 'old' }], showLevels: ['school'] }]
    const { svc, store, key, rebuilds, userDb } = makeService({ previousLocations: previous })
    await svc.sync(userDb, { ...SYNC_DETAILS }, null, false)
    expect(rebuilds).toEqual([true])
    expect(store.get(key('previousDeviceSyncLocations'))).toEqual([])
  })
})

describe('SyncMediaService.countPendingMediaFiles — an unreadable queue is not an empty one', () => {
  it('ADMIT: returns the queue count', async () => {
    const svc: any = Object.create(SyncMediaService.prototype)
    svc.mediaQueueService = { count: () => Promise.resolve(3) }
    expect(await svc.countPendingMediaFiles()).toBe(3)
  })

  it('rejects when the queue cannot be read, instead of answering 0 (the gate before a DB destroy)', async () => {
    const svc: any = Object.create(SyncMediaService.prototype)
    svc.mediaQueueService = { count: () => Promise.reject(new Error('IndexedDB unavailable')) }
    await expectAsync(svc.countPendingMediaFiles()).toBeRejected()
  })
})

describe('SyncMediaService.sync — a failed upload is reported, not just logged', () => {
  function makeMedia (uploadFails: boolean) {
    const svc: any = Object.create(SyncMediaService.prototype)
    const messages: any[] = []
    const removed: string[] = []
    svc.syncMessage$ = { next: (m: any) => messages.push(m) }
    svc.appConfigService = { getAppConfig: () => Promise.resolve({ groupId: 'g1' }) }
    svc.mediaQueueService = {
      list: () => Promise.resolve([{ id: 'photo_1.jpg' }]),
      getBlob: () => Promise.resolve(new Blob(['x'])),
      remove: (id: string) => { removed.push(id); return Promise.resolve() }
    }
    svc.computeChecksumMd5 = () => Promise.resolve('md5')
    svc.uploadFile = () => uploadFails ? Promise.reject({ error: 'HTTP 500' }) : Promise.resolve()
    return { svc, messages, removed }
  }

  it('ADMIT (PWA): a successful upload removes the file and reports 0 remaining', async () => {
    const { svc, messages, removed } = makeMedia(false)
    await svc.sync()
    expect(removed).toEqual(['photo_1.jpg'])
    expect(messages[messages.length - 1].filesRemaining).toBe(0)
  })

  it('PWA: a failed upload keeps the file queued and EMITS the error with the file still remaining', async () => {
    const { svc, messages, removed } = makeMedia(true)
    await svc.sync()
    expect(removed).toEqual([])
    const last = messages[messages.length - 1]
    expect(String(last.message)).toContain('ERROR')
    expect(last.filesRemaining).toBe(1)
  })

  it('APK: a failed upload EMITS the error with the file still remaining', async () => {
    const { svc, messages, removed } = makeMedia(true)
    const fileEntry = { file: (cb: any) => cb(new File(['x'], 'photo_1.jpg')), remove: (ok: any) => ok() }
    svc.getGroupMediaDirEntry = () => Promise.resolve({ getFile: (_n: string, _o: any, ok: any) => ok(fileEntry) })
    const was = window['isCordovaApp']
    window['isCordovaApp'] = true
    try { await svc.sync() } finally { window['isCordovaApp'] = was }
    expect(removed).toEqual([])
    const last = messages[messages.length - 1]
    expect(String(last.message)).toContain('ERROR')
    expect(last.filesRemaining).toBe(1)
  })
})

describe('SyncMediaService.sync — a refused file stays visible after later files upload', () => {
  function makeMedia (refuse: string[]) {
    const svc: any = Object.create(SyncMediaService.prototype)
    const messages: any[] = []
    svc.syncMessage$ = { next: (m: any) => messages.push(m) }
    svc.appConfigService = { getAppConfig: () => Promise.resolve({ groupId: 'g1' }) }
    svc.mediaQueueService = {
      list: () => Promise.resolve([{ id: 'a.png' }, { id: 'b.html' }, { id: 'c.png' }]),
      getBlob: () => Promise.resolve(new Blob(['x'])),
      remove: () => Promise.resolve()
    }
    svc.computeChecksumMd5 = () => Promise.resolve('md5')
    // The server answers a refused type with a text/plain 400; HttpErrorResponse puts that text in .error.
    svc.uploadFile = (file: File) => {
      if (refuse.includes(file.name)) return Promise.reject({ status: 400, error: `File type not allowed: ${file.name}` })
      svc.statusMessage = 'Upload complete'
      return Promise.resolve()
    }
    return { svc, messages }
  }

  it('names the refused file and its reason in the last message, and does not end on "Upload complete"', async () => {
    const { svc, messages } = makeMedia(['b.html'])
    await svc.sync()
    const last = messages[messages.length - 1]
    expect(last.filesRemaining).toBe(1)
    expect(last.failed).toEqual([{ fileName: 'b.html', error: 'File type not allowed: b.html' }])
    expect(last.message).not.toBe('Upload complete')
  })

  it('ADMIT: a sync where everything uploads reports no failures', async () => {
    const { svc, messages } = makeMedia([])
    await svc.sync()
    const last = messages[messages.length - 1]
    expect(last.filesRemaining).toBe(0)
    expect(last.failed).toEqual([])
  })
})

describe('SyncScopeService.resolveUserScope — an unreadable scope is not an empty scope', () => {
  function makeScope (delivered: () => Promise<any>, profile: () => Promise<any>) {
    const svc: any = Object.create(SyncScopeService.prototype)
    svc.improvedCredentialService = { getDeliveredScope: delivered }
    svc.userService = { getUserProfile: profile }
    return svc
  }
  const entry = { path: ['school-1'], direction: 'both' }

  it('ADMIT: returns the delivered scope, sanitized', async () => {
    const svc = makeScope(() => Promise.resolve({ syncScope: [entry, { bogus: true }] }), () => Promise.resolve({}))
    expect(await svc.resolveUserScope('u1')).toEqual([entry])
  })

  it('ADMIT: no delivered scope and no profile scope is the legitimate empty scope', async () => {
    const svc = makeScope(() => Promise.resolve(null), () => Promise.resolve({}))
    expect(await svc.resolveUserScope('u1')).toEqual([])
  })

  it('rejects when the delivered-scope read fails, rather than syncing with []', async () => {
    const svc = makeScope(() => Promise.reject(new Error('read failed')), () => Promise.resolve({}))
    await expectAsync(svc.resolveUserScope('u1')).toBeRejected()
  })

  it('rejects when the profile read fails, rather than syncing with []', async () => {
    const svc = makeScope(() => Promise.resolve(null), () => Promise.reject(new Error('read failed')))
    await expectAsync(svc.resolveUserScope('u1')).toBeRejected()
  })
})

describe('ImprovedCredentialService.getDeliveredScope — a failed store read is not "nothing delivered"', () => {
  function makeCred (get: () => Promise<any>) {
    const svc: any = Object.create(ImprovedCredentialService.prototype)
    svc.variableService = { get }
    return svc
  }
  it('ADMIT: returns the stored scope', async () => {
    const svc = makeCred(() => Promise.resolve({ syncScope: [{ path: ['a'], direction: 'both' }] }))
    expect((await svc.getDeliveredScope('u1')).syncScope.length).toBe(1)
  })
  it('ADMIT: nothing stored is null', async () => {
    const svc = makeCred(() => Promise.resolve(undefined))
    expect(await svc.getDeliveredScope('u1')).toBeNull()
  })
  it('rejects when the store read fails', async () => {
    const svc = makeCred(() => Promise.reject(new Error('read failed')))
    await expectAsync(svc.getDeliveredScope('u1')).toBeRejected()
  })
})

describe('SyncRecordsComponent — no green tick while files failed to upload', () => {
  function makeComponent (media: { sync: () => Promise<any>, count: () => Promise<number> }) {
    const comp: any = Object.create(SyncRecordsComponent.prototype)
    comp.isTwoWay = true
    comp.userService = { getCurrentUser: () => 'u1' }
    comp.syncingService = { sync: () => Promise.resolve({ pulled: 0 }) }
    comp.getUploadProgress = () => Promise.resolve()
    comp.zone = { run: (fn: any) => fn() }
    comp.syncMediaService = { syncMessage$: new Subject(), sync: media.sync, countPendingMediaFiles: media.count }
    return comp
  }

  it('ADMIT: records and files all synced is a success', async () => {
    const comp = makeComponent({ sync: () => Promise.resolve(), count: () => Promise.resolve(0) })
    await comp.sync()
    expect(comp.isSyncSuccesful).toBe(true)
    expect(comp.pendingFiles).toBe(0)
  })

  it('files still queued after the media sync is NOT a success', async () => {
    const comp = makeComponent({ sync: () => Promise.resolve(), count: () => Promise.resolve(2) })
    await comp.sync()
    expect(comp.isSyncSuccesful).toBe(false)
    expect(comp.syncFailureMessage).toBeTruthy()
    expect(comp.pendingFiles).toBe(2)
  })

  it('a media sync that throws is NOT a success', async () => {
    const comp = makeComponent({ sync: () => Promise.reject(new Error('queue unreadable')), count: () => Promise.resolve(0) })
    await comp.sync()
    expect(comp.isSyncSuccesful).toBe(false)
  })

  it('an unreadable pending count is shown as unknown, not 0, and is NOT a success', async () => {
    const comp = makeComponent({ sync: () => Promise.resolve(), count: () => Promise.reject(new Error('IndexedDB unavailable')) })
    await comp.sync()
    expect(comp.pendingFiles).toBeNull()
    expect(comp.isSyncSuccesful).toBe(false)
  })

  it('a failed records sync stays failed even when the media step is clean', async () => {
    const comp = makeComponent({ sync: () => Promise.resolve(), count: () => Promise.resolve(0) })
    comp.syncingService = { sync: () => Promise.resolve({ pulled: 0, pullError: 'offline' }) }
    await comp.sync()
    expect(comp.isSyncSuccesful).toBe(false)
    expect(comp.syncFailureMessage).toBe('offline')
  })
})

// NOT A BUG, PROVEN: `catch {}` around the `get` before a `put` cannot overwrite anything. A read error
// leaves `_rev` undefined, and PouchDB refuses a rev-less put on an existing document with a 409, so the
// failure surfaces to the caller and the stored document is untouched. A real PouchDB, not a stub.
describe('a failed get before a put fails LOUD (409), never overwrites', () => {
  let db: any
  beforeEach(() => { db = new PouchDB('silent-proof-' + Date.now() + '-' + Math.random().toString(36).slice(2)) })
  afterEach(async () => { await db.destroy() })

  // The same database, seen through a read that fails. Patching `db.get` itself would also break
  // PouchDB's own internals, which call it.
  function readFailing () {
    return { get: () => Promise.reject({ status: 500, name: 'unknown_error', message: 'IndexedDB read failed' }), put: (doc: any) => db.put(doc) }
  }

  it('createSyncFormIndex: a design doc already there is refused, not replaced', async () => {
    await db.put({ _id: '_design/sync-formids', views: { 'sync-formids': { map: 'function(doc){}' } } })
    await expectAsync(createSyncFormIndex(readFailing(), [])).toBeRejectedWith(jasmine.objectContaining({ status: 409 }))
    expect((await db.get('_design/sync-formids')).views['sync-formids'].map).toBe('function(doc){}')
  })

  it('ADMIT: createSyncFormIndex writes the index when the get reads normally', async () => {
    await createSyncFormIndex(db, [])
    expect((await db.get('_design/sync-formids'))._id).toBe('_design/sync-formids')
  })

  function queue () {
    const svc: any = Object.create(MediaQueueService.prototype)
    svc.appConfigService = { getAppConfig: () => Promise.resolve({ groupId: 'g1' }) }
    svc.db = db
    svc.dbGroupId = 'g1'
    return svc
  }

  it('MediaQueueService.enqueue / enqueueFileRef: a queued file is refused, not replaced', async () => {
    const svc = queue()
    await svc.enqueue('photo_1.jpg', new Blob(['first'], { type: 'image/jpeg' }))
    svc.db = readFailing()
    await expectAsync(svc.enqueue('photo_1.jpg', new Blob(['second']))).toBeRejectedWith(jasmine.objectContaining({ status: 409 }))
    await expectAsync(svc.enqueueFileRef('photo_1.jpg', '/x')).toBeRejectedWith(jasmine.objectContaining({ status: 409 }))
    expect((await db.get('photo_1.jpg')).type).toBe('image/jpeg')
  })

  it('ADMIT: MediaQueueService.enqueue replaces a queued file when the get reads normally', async () => {
    const svc = queue()
    await svc.enqueue('photo_1.jpg', new Blob(['first'], { type: 'image/jpeg' }))
    await svc.enqueue('photo_1.jpg', new Blob(['second'], { type: 'image/png' }))
    expect((await db.get('photo_1.jpg')).type).toBe('image/png')
  })
})

/**
 * Owner ruling 2026-11-17: one record that keeps failing must not block the pull. After 5 failed
 * attempts the sync goes on: the cursor moves past the failed records (when the run reached a
 * last_seq past them), their ids are kept, and the next sync fetches exactly those records again.
 */
describe('SyncCouchdbService.sync — a pull that keeps failing gives up after 5 attempts and carries on', () => {
  const SYNC_DETAILS: any = { username: 'u1', groupId: 'g1', deviceId: 'd1', deviceToken: 'improved',
    serverUrl: 'http://x/', improvedAccessToken: 'bearer-abc' }

  function makeService (pull: () => Promise<any>, opts: { retryIds?: string[], bulkGet?: any, bulkDocsErrors?: any[], formResponses?: () => Promise<any> } = {}) {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    svc.retryDelayMs = 0
    const store = new Map<string, any>()
    const key = (k: string) => svc.scopedVarKey(k, SYNC_DETAILS)
    store.set(key('previousDeviceSyncLocations'), [])
    store.set(key('sync-pull-last_seq'), '900-old')
    store.set(key('previousAccessRevision'), 1)
    if (opts.retryIds) { store.set(key('sync-pull-retry-ids'), opts.retryIds) }
    svc.variableService = memoryVariables(store)
    svc.appConfigService = { getAppConfig: () => Promise.resolve({ syncCompatibilityMode: 'improved' }) }
    svc.syncMessage$ = { next: () => {} }
    svc.startSyncSession = () => Promise.resolve({ deviceSyncLocations: [], accessRevision: 1 })
    svc.remoteDbFor = () => ({})
    svc.push = () => Promise.resolve({ info: { docs_written: 0, doc_write_failures: 0, last_seq: 'PUSH-NEW' } })
    svc.pullViaManifest = () => Promise.resolve({ used: false })
    let pulls = 0
    svc.pull = () => { pulls++; return pull() }
    let formPulls = 0
    svc.pullFormResponses = () => { formPulls++; return opts.formResponses ? opts.formResponses() : Promise.resolve({ pullError: '' }) }
    const bulkGetCalls: any[] = []
    svc.fetchBulkGet = (ids: string[]) => { bulkGetCalls.push(ids); return Promise.resolve(opts.bulkGet) }
    const written: any[] = []
    const userDb = {
      changes: () => Promise.resolve({ last_seq: 'LOCAL-TIP' }),
      db: { bulkDocs: (docs: any[], o: any) => { written.push({ docs, o }); return Promise.resolve(opts.bulkDocsErrors || []) } }
    }
    return { svc, store, key, userDb, written, bulkGetCalls, pulls: () => pulls, formPulls: () => formPulls }
  }

  const failingPull = (extra: any) => () => Promise.resolve({ pullError: 'boom', info: { last_seq: 'PARTIAL' }, ...extra })

  it('ADMIT: a pull that succeeds on the 3rd attempt banks its cursor and records nothing to retry', async () => {
    let n = 0
    const t = makeService(() => ++n < 3 ? failingPull({})() : Promise.resolve({ info: { last_seq: 'HEAD' } }))
    await t.svc.sync(t.userDb, { ...SYNC_DETAILS }, null, false)
    expect(t.pulls()).toBe(3)
    expect(t.store.get(t.key('sync-pull-last_seq'))).toBe('HEAD')
    expect(t.store.get(t.key('sync-pull-retry-ids'))).toBeUndefined()
  })

  it('after 5 failed attempts it moves past the failed records and keeps their ids for the next sync', async () => {
    const t = makeService(failingPull({ pullFailedIds: ['resp-b'], pullFailedLastSeq: '20-b' }))
    const status = await t.svc.sync(t.userDb, { ...SYNC_DETAILS }, null, false)
    expect(t.pulls()).toBe(5)
    expect(t.store.get(t.key('sync-pull-last_seq'))).toBe('20-b')
    expect(t.store.get(t.key('sync-pull-retry-ids'))).toEqual(['resp-b'])
    // Still reported: the user sees the sync did not fully succeed.
    expect(status.pullError).toBeTruthy()
    expect(t.formPulls()).toBe(1)
  })

  it('after 5 failed attempts with no known failed record (the run aborted), the cursor stays put but the sync goes on', async () => {
    const t = makeService(failingPull({}))
    const status = await t.svc.sync(t.userDb, { ...SYNC_DETAILS }, null, false)
    expect(t.pulls()).toBe(5)
    expect(t.store.get(t.key('sync-pull-last_seq'))).toBe('900-old')
    expect(status.pullError).toBeTruthy()
  })

  it('a pull that throws every time also stops after 5 attempts, and the sync is reported as failed', async () => {
    const t = makeService(() => Promise.reject(new Error('unexpected')))
    const status = await t.svc.sync(t.userDb, { ...SYNC_DETAILS }, null, false)
    expect(t.pulls()).toBe(5)
    expect(status.pullError).toContain('unexpected')
    expect(status.hadPullSuccess).toBeFalsy()
  })

  it('a form-responses pull that keeps failing stops after 5 attempts, and the sync is reported as failed', async () => {
    const t = makeService(() => Promise.resolve({ info: { last_seq: 'HEAD' } }), { formResponses: () => Promise.resolve({ pullError: 'boom' }) })
    const status = await t.svc.sync(t.userDb, { ...SYNC_DETAILS }, null, false)
    expect(t.formPulls()).toBe(5)
    expect(status.pullError).toContain('boom')
  })

  it('a form-responses pull that throws every time is reported as failed, not as a clean sync', async () => {
    const t = makeService(() => Promise.resolve({ info: { last_seq: 'HEAD' } }), { formResponses: () => Promise.reject(new Error('form pull down')) })
    const status = await t.svc.sync(t.userDb, { ...SYNC_DETAILS }, null, false)
    expect(t.formPulls()).toBe(5)
    expect(status.pullError).toContain('form pull down')
  })

  it('ADMIT: the next sync fetches the kept records again, writes them, and forgets the ones that landed', async () => {
    const t = makeService(() => Promise.resolve({ info: { last_seq: 'HEAD' } }), {
      retryIds: ['resp-b', 'resp-c', 'resp-gone'],
      bulkGet: { results: [
        { id: 'resp-b', docs: [{ ok: { _id: 'resp-b', _rev: '2-b', _revisions: { start: 2, ids: ['b', 'a'] } } }] },
        { id: 'resp-c', docs: [{ ok: { _id: 'resp-c', _rev: '1-c' } }] },
        { id: 'resp-gone', docs: [{ error: { id: 'resp-gone', error: 'not_found', reason: 'deleted' } }] }
      ] },
      bulkDocsErrors: [{ id: 'resp-c', error: 'forbidden', reason: 'still refused' }]
    })
    await t.svc.sync(t.userDb, { ...SYNC_DETAILS }, null, false)
    expect(t.bulkGetCalls).toEqual([['resp-b', 'resp-c', 'resp-gone']])
    expect(t.written[0].o).toEqual({ new_edits: false })
    expect(t.written[0].docs.map((d: any) => d._id)).toEqual(['resp-b', 'resp-c'])
    // resp-b landed, resp-gone is out of scope or deleted: only resp-c is still owed.
    expect(t.store.get(t.key('sync-pull-retry-ids'))).toEqual(['resp-c'])
  })

  it('a retry fetch that fails keeps every id for the sync after, and the pull still runs', async () => {
    const t = makeService(() => Promise.resolve({ info: { last_seq: 'HEAD' } }), { retryIds: ['resp-b'] })
    t.svc.fetchBulkGet = () => Promise.reject(new Error('offline'))
    await t.svc.sync(t.userDb, { ...SYNC_DETAILS }, null, false)
    expect(t.store.get(t.key('sync-pull-retry-ids'))).toEqual(['resp-b'])
    expect(t.store.get(t.key('sync-pull-last_seq'))).toBe('HEAD')
  })
})

describe('SyncCouchdbService.pull — a write failure names the failed records and how far the run got', () => {
  function makePull () {
    if (typeof (window as any).t !== 'function') { (window as any).t = (s: string) => s }
    const svc: any = Object.create(SyncCouchdbService.prototype)
    svc.variableService = memoryVariables(new Map())
    svc.syncMessage$ = { next: () => {} }
    svc.scopedVarKey = (k: string) => k
    svc.getPullSelector = () => ({})
    const { handlers, replication } = fakeReplication()
    const userDb = { db: { replicate: { from: () => replication } } }
    const pending = svc.pull(userDb, {}, { username: 'u1' }, '10-a')
    return { handlers, pending }
  }

  it('a completed run with a refused record carries the failed ids and the run last_seq', async () => {
    const { handlers, pending } = makePull()
    await new Promise(r => setTimeout(r, 0))
    handlers.complete({ docs_written: 3, doc_write_failures: 1, errors: [{ id: 'resp-b', name: 'forbidden', reason: 'no' }], last_seq: '20-b' })
    const status = await pending
    expect(status.pullError).toBeTruthy()
    expect(status.pullFailedIds).toEqual(['resp-b'])
    expect(status.pullFailedLastSeq).toBe('20-b')
  })

  it('an ABORTED run gives no last_seq: nothing past the failed record is known to have landed', async () => {
    const { handlers, pending } = makePull()
    await new Promise(r => setTimeout(r, 0))
    handlers.error(Object.assign(new Error('bad doc'), { id: 'resp-x', name: 'doc_validation' }))
    const status = await pending
    expect(status.pullError).toBeTruthy()
    expect(status.pullFailedLastSeq).toBeUndefined()
  })
})
