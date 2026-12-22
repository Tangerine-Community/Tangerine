// FIRST, AND FOR ITS SIDE EFFECT ONLY — the UserService import cycle; see user-lockout.spec.ts.
import '../app.module'
import { of } from 'rxjs'
import { ImprovedCredentialService } from './improved-credential.service'
import { SyncMediaService } from './sync-media.service'
import { SyncingService } from '../core/sync-records/_services/syncing.service'

/**
 * In an improved-sync group every record and media upload carries the user's own device credential
 * (`x-device-credential`), whatever her trust; a legacy group sends the upload token alone.
 */

const FRESH = new Date(Date.now() + 60 * 60 * 1000).toISOString()
const STALE = new Date(Date.now() - 60 * 1000).toISOString()

function credentials (store: Map<string, any>) {
  const svc: any = Object.create(ImprovedCredentialService.prototype)
  svc.variableService = {
    get: (k: string) => Promise.resolve(store.get(k)),
    set: (k: string, v: any) => { store.set(k, v); return Promise.resolve() }
  }
  return svc
}

describe('ImprovedCredentialService.getUploadCredential', () => {
  it('ADMIT: returns an unconfirmed user\'s fresh access token', async () => {
    const store = new Map<string, any>([['improved-credential-amina', { accessToken: 'tok-1', accessExpiresAt: FRESH, trustState: 'unconfirmed' }]])
    expect(await credentials(store).getUploadCredential('amina')).toBe('tok-1')
  })

  it('re-issues a lapsed token before handing it out', async () => {
    const store = new Map<string, any>([['improved-credential-amina', { accessToken: 'old', accessExpiresAt: STALE, trustState: 'unconfirmed' }]])
    const svc = credentials(store)
    svc.ensureCredential = async () => { store.set('improved-credential-amina', { accessToken: 'new', accessExpiresAt: FRESH, trustState: 'unconfirmed' }); return null }
    expect(await svc.getUploadCredential('amina')).toBe('new')
  })

  it('returns null when no credential can be had', async () => {
    const svc = credentials(new Map())
    svc.ensureCredential = async () => null
    expect(await svc.getUploadCredential('amina')).toBeNull()
  })

  it('answers null, never throws, when the re-issue fails', async () => {
    const store = new Map<string, any>([['improved-credential-amina', { accessToken: 'old', accessExpiresAt: STALE }]])
    const svc = credentials(store)
    svc.ensureCredential = async () => { throw new Error('issuer unreachable') }
    expect(await svc.getUploadCredential('amina')).toBeNull()
  })

  it('never hands out a token still lapsed after the re-issue', async () => {
    const store = new Map<string, any>([['improved-credential-amina', { accessToken: 'old', accessExpiresAt: STALE }]])
    const svc = credentials(store)
    svc.ensureCredential = async () => null
    expect(await svc.getUploadCredential('amina')).toBeNull()
  })

  it('falls back to the signed-in user (UserService, where login keeps it) when no username is given', async () => {
    const store = new Map<string, any>([['improved-credential-amina', { accessToken: 'tok-1', accessExpiresAt: FRESH, trustState: 'trusted' }]])
    const svc = credentials(store)
    svc.userService = { getCurrentUser: () => 'amina' }
    expect(await svc.getUploadCredential()).toBe('tok-1')
  })
})

describe('ImprovedCredentialService.uploadHeaders', () => {
  it('improved group: the upload token AND her credential', async () => {
    const svc = credentials(new Map())
    svc.getUploadCredential = async () => 'tok-1'
    const headers = await svc.uploadHeaders({ syncCompatibilityMode: 'improved', uploadToken: 'UT' }, 'amina')
    expect(headers.get('Authorization')).toBe('UT')
    expect(headers.get('x-device-credential')).toBe('tok-1')
  })

  it('legacy group: the upload token alone, no credential lookup', async () => {
    const svc = credentials(new Map())
    let asked = false
    svc.getUploadCredential = async () => { asked = true; return 'tok-1' }
    const headers = await svc.uploadHeaders({ syncCompatibilityMode: 'legacy', uploadToken: 'UT' }, 'amina')
    expect(headers.get('Authorization')).toBe('UT')
    expect(headers.has('x-device-credential')).toBe(false)
    expect(asked).toBe(false)
  })

  it('improved group with no credential: the upload token alone, so the server refuses and the record stays queued', async () => {
    const svc = credentials(new Map())
    svc.getUploadCredential = async () => null
    const headers = await svc.uploadHeaders({ syncCompatibilityMode: 'improved', uploadToken: 'UT' }, 'amina')
    expect(headers.has('x-device-credential')).toBe(false)
  })
})

describe('the record upload sends the credential headers', () => {
  it('push() posts with uploadHeaders for the syncing user', async () => {
    const svc: any = Object.create(SyncingService.prototype)
    const sent: any[] = []
    const asked: string[] = []
    svc.getUploadQueue = async () => ['r1']
    svc.variableService = { get: async () => [], set: async () => {} }
    svc.appConfigService = { getAppConfig: async () => ({ serverUrl: 'http://x/', groupId: 'g1', uploadToken: 'UT', syncCompatibilityMode: 'improved' }) }
    svc.userService = {
      getUserProfile: async () => ({ _id: 'p-amina' }),
      getUserDatabase: async () => ({
        allDocs: async () => ({ rows: [{ id: 'r1', doc: { _id: 'r1', items: [{ inputs: [] }] } }] }),
        get: async () => ({ _id: 'r1', items: [{ inputs: [] }] }),
        upsert: async () => ({})
      })
    }
    svc.improvedCredentialService = { uploadHeaders: async (_cfg: any, username: string) => { asked.push(username); return { marker: 'HEADERS' } } }
    svc.http = { post: (_url: string, _body: any, options: any) => { sent.push(options.headers); return of({}) } }
    await svc.push('amina')
    expect(asked).toEqual(['amina'])
    expect(sent).toEqual([{ marker: 'HEADERS' }])
  })
})

describe('the media upload sends the credential headers', () => {
  it('uploadFile() posts with uploadHeaders outside sync protocol 2', async () => {
    const svc: any = Object.create(SyncMediaService.prototype)
    const sent: any[] = []
    svc.syncMessage$ = { next: () => {} }
    svc.reset = () => {}
    svc.getFileReader = () => {
      const reader: any = {}
      reader.readAsArrayBuffer = () => reader.onloadend({ target: { result: new ArrayBuffer(1) } })
      return reader
    }
    svc.improvedCredentialService = { uploadHeaders: async () => ({ marker: 'HEADERS' }) }
    svc.http = { post: (_url: string, _body: any, options: any) => { sent.push(options.headers); return of({}) } }
    await svc.uploadFile(new File(['x'], 'photo.jpg'), { serverUrl: 'http://x/', groupId: 'g1', uploadToken: 'UT', syncCompatibilityMode: 'improved' }, 'md5')
    expect(sent).toEqual([{ marker: 'HEADERS' }])
  })

  it('sync protocol 2 keeps its device headers and never asks for the credential headers', async () => {
    const svc: any = Object.create(SyncMediaService.prototype)
    const sent: any[] = []
    let asked = false
    svc.syncMessage$ = { next: () => {} }
    svc.reset = () => {}
    svc.getFileReader = () => {
      const reader: any = {}
      reader.readAsArrayBuffer = () => reader.onloadend({ target: { result: new ArrayBuffer(1) } })
      return reader
    }
    svc.deviceService = { getDevice: async () => ({ _id: 'dev-1', token: 'dev-token' }) }
    svc.improvedCredentialService = { uploadHeaders: async () => { asked = true; return {} } }
    svc.http = { post: (_url: string, _body: any, options: any) => { sent.push(options.headers); return of({}) } }
    await svc.uploadFile(new File(['x'], 'photo.jpg'), { serverUrl: 'http://x/', groupId: 'g1', syncProtocol: '2' }, 'md5')
    expect(asked).toBe(false)
    expect(sent[0].get('deviceToken')).toBe('dev-token')
  })
})
