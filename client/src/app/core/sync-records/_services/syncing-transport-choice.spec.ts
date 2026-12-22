/**
 * Which way a tablet syncs: `syncImproved` when trusted, else legacy `/upload` stamping `userProfileId`.
 * Only `syncImproved` stamps `createdBy`, before its push; the fallback never does.
 * Import '../../../app.module' first: the `UserService` import cycle.
 */
import '../../../app.module'
import * as pako from 'pako'
import { SyncingService } from './syncing.service'
import { ImprovedCredentialService } from '../../../sync/improved-credential.service'
import { SyncService } from '../../../sync/sync.service'
import { Subject } from 'rxjs'

const APP = { serverUrl: 'https://server/', groupId: 'group-a', uploadToken: 'UPLOAD-TOKEN' }

function serviceFor(options: { mode?: string, token?: string | null, centrallyManaged?: boolean }) {
  const docs: any = {
    'r1': { _id: 'r1', _rev: '1-a', form: { id: 'class-registration' }, items: [{ inputs: [{ name: 'q1', value: 'a' }] }] }
  }
  const db: any = {
    allDocs: async ({ keys }: any) => ({ rows: keys.map((id: string) => docs[id] ? { id, doc: docs[id] } : { key: id, error: 'not_found' }) }),
    get: async (id: string) => JSON.parse(JSON.stringify(docs[id])),
    upsert: async (id: string, diff: any) => { const next = diff(docs[id]); if (next) { docs[id] = next } }
  }
  const appConfigService: any = { getAppConfig: async () => ({ ...APP, syncCompatibilityMode: options.mode, centrallyManagedUserProfile: !!options.centrallyManaged }) }
  const http: any = {
    post: jasmine.createSpy('post').and.returnValue({ toPromise: async () => ({ status: 'ok' }) }),
    get: jasmine.createSpy('get').and.returnValue({ toPromise: async () => ({ _id: 'profile-1', items: [] }) })
  }
  const userService: any = {
    getUserDatabase: async () => db,
    getUserProfile: async () => ({ _id: 'profile-1' })
  }
  const syncService: any = { syncImproved: jasmine.createSpy('syncImproved').and.returnValue(Promise.resolve({ pulled: 0 })) }
  const improvedCredentialService: any = {
    ensureCredential: jasmine.createSpy('ensureCredential').and.returnValue(Promise.resolve(options.token === undefined ? null : options.token)),
    uploadHeaders: ImprovedCredentialService.prototype.uploadHeaders,
    getUploadCredential: async () => null
  }
  // push() keeps its refused-record list in the variable store.
  const vars = new Map<string, any>()
  const variableService: any = { get: async (k: string) => vars.get(k), set: async (k: string, v: any) => { vars.set(k, v) } }
  const service: any = new SyncingService(appConfigService, http, {} as any, userService, variableService, syncService, improvedCredentialService)
  spyOn(service, 'getUploadQueue').and.returnValue(Promise.resolve(['r1']))
  return { service, http, syncService, improvedCredentialService }
}

const uploadedDoc = (http: any) => {
  const body = http.post.calls.mostRecent().args[1]
  return JSON.parse(pako.inflate(body, { to: 'string' })).doc
}

describe('SyncingService.sync — secured sync or the upload-only fallback', () => {

  it('a trusted improved user syncs through the secured session, not /upload', async () => {
    const { service, http, syncService } = serviceFor({ mode: 'improved', token: 'per-user-token' })
    await service.sync('teacher1')
    expect(syncService.syncImproved).toHaveBeenCalled()
    expect(http.post).not.toHaveBeenCalled()
  })

  it('an improved user with no credential falls back to /upload with the upload token', async () => {
    const { service, http, syncService } = serviceFor({ mode: 'improved', token: null })
    await service.sync('teacher1')
    expect(syncService.syncImproved).not.toHaveBeenCalled()
    expect(http.post).toHaveBeenCalledTimes(1)
    const [url, , options] = http.post.calls.mostRecent().args
    expect(url).toBe('https://server/api/group-a/upload')
    expect(options.headers.get('Authorization')).toBe('UPLOAD-TOKEN')
  })

  it('the fallback stamps the uploader, the last userProfileId input, for the server author gate', async () => {
    const { service, http } = serviceFor({ mode: 'improved', token: null })
    await service.sync('teacher1')
    const stamps = uploadedDoc(http).items[0].inputs.filter((input: any) => input.name === 'userProfileId')
    expect(stamps.length).toBeGreaterThan(0)
    expect(stamps[stamps.length - 1].value).toBe('profile-1')
  })

  it('the fallback never stamps createdBy: only a trusted session may (the server backfills on first trust)', async () => {
    const { service, http } = serviceFor({ mode: 'improved', token: null })
    await service.sync('teacher1')
    expect('createdBy' in uploadedDoc(http)).toBe(false)
  })

  it('an As-is (legacy) group uploads through /upload and never asks for a credential', async () => {
    const { service, http, improvedCredentialService, syncService } = serviceFor({ mode: 'legacy' })
    await service.sync('teacher1')
    expect(improvedCredentialService.ensureCredential).not.toHaveBeenCalled()
    expect(syncService.syncImproved).not.toHaveBeenCalled()
    expect(http.post).toHaveBeenCalledTimes(1)
  })
})

describe('SyncService.syncImproved — the trusted path stamps createdBy before it pushes', () => {

  function syncServiceFor () {
    const docs: any = {
      'mine': { _id: 'mine', _rev: '1-a', form: { id: 'example' }, items: [{ inputs: [] }] },
      'theirs': { _id: 'theirs', _rev: '1-a', form: { id: 'example' }, createdBy: 'profile-2', items: [{ inputs: [] }] },
      'profile-1': { _id: 'profile-1', _rev: '1-a', form: { id: 'user-profile' }, items: [{ inputs: [] }] }
    }
    const userDb: any = { db: {
      allDocs: async () => ({ rows: Object.keys(docs).map(id => ({ id, doc: JSON.parse(JSON.stringify(docs[id])) })) }),
      bulkDocs: async (next: any[]) => { next.forEach(d => { docs[d._id] = d }); return next.map(d => ({ ok: true, id: d._id })) }
    } }
    let atPush: any = null
    const syncCouchdbService: any = {
      syncMessage$: new Subject(), onCancelled$: new Subject(),
      sync: jasmine.createSpy('sync').and.callFake(async () => { atPush = JSON.parse(JSON.stringify(docs)); return {} })
    }
    const service = new SyncService(
      {} as any, syncCouchdbService, {} as any,
      { getDevice: async () => ({ syncLocations: [] }), didSync: async () => {} } as any,
      { getAppConfig: async () => ({ ...APP, indexViewsOnlyOnFirstSync: true }) } as any,
      { getUserDatabase: async () => userDb, getUserLocation: async () => null, getUserProfile: async () => ({ _id: 'profile-1' }) } as any,
      { getFormsInfo: async () => [] } as any,
      {} as any, {} as any, {} as any, {} as any,
      { resolveUserScope: async () => [] } as any,
      { getAccessToken: async () => 'per-user-token', getDeviceId: async () => 'device-1' } as any
    )
    return { service, syncCouchdbService, pushed: () => atPush }
  }

  it('the user\'s own record carries createdBy when the push starts', async () => {
    const { service, syncCouchdbService, pushed } = syncServiceFor()
    await service.syncImproved('teacher1')
    expect(syncCouchdbService.sync).toHaveBeenCalledTimes(1)
    expect(pushed()['mine'].createdBy).toBe('profile-1')
  })

  it('never restamps another user\'s record, and leaves the profile unstamped', async () => {
    const { service, pushed } = syncServiceFor()
    await service.syncImproved('teacher1')
    expect(pushed()['theirs'].createdBy).toBe('profile-2')
    expect(pushed()['profile-1'].createdBy).toBeUndefined()
  })
})

describe('SyncingService.sync — no profile pull from the server', () => {
  for (const mode of [undefined, 'improved']) {
    it(`uploads without fetching the user profile, even with centrallyManagedUserProfile (${mode || 'legacy'})`, async () => {
      const { service, http } = serviceFor({ mode, token: null, centrallyManaged: true })
      await service.sync('teacher1')
      expect(http.get).not.toHaveBeenCalled()
      expect(uploadedDoc(http)._id).toBe('r1')
    })
  }
})
