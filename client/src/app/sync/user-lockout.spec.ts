// Import first, for its side effect only: UserService import cycle
// (user.service -> updates -> class-form.service -> user.service) breaks a spec booted without main.ts.
import '../app.module'
import { SyncCouchdbService } from './sync-couchdb.service'
import { SyncService } from './sync.service'
import { Subject } from 'rxjs'
import { UserService } from '../shared/_services/user.service'
import * as bcryptjs from 'bcryptjs'

/**
 * Per-user lockout at sync-session start (423 'user_locked' / 'user_blocked'), device-side.
 * A blocked wipe must rewind the per-user pull cursors (kept in variableService) to 0, or a rebuilt
 * empty DB would skip past the feed head. handleUserLockout is private, so it runs on the prototype.
 */
describe('SyncCouchdbService — per-user lockout (handleUserLockout)', () => {
  const SYNC_DETAILS: any = { username: 'qwerty12', groupId: 'g1', deviceId: 'd1', deviceToken: 'dt',
    serverUrl: 'http://x/', improvedAccessToken: 'bearer-abc' }
  // With improvedAccessToken + username set, scopedVarKey suffixes the key with `--<username>`.
  const PULL_KEY = 'sync-pull-last_seq--qwerty12'
  const PUSH_KEY = 'sync-push-last_seq--qwerty12'

  function makeService(opts: { pendingMedia: number }) {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    const setCalls: Array<[string, any]> = []
    svc.variableService = {
      set: (k: string, v: any) => { setCalls.push([k, v]); return Promise.resolve() },
      get: () => Promise.resolve(null),
    }
    svc.syncMediaService = { countPendingMediaFiles: () => Promise.resolve(opts.pendingMedia) }
    let loggedOut = false
    svc.userService = { logout: () => { loggedOut = true; return Promise.resolve() } }
    // No final drain (owner 2026-11-19): a lockout never opens a session or pushes.
    let sessions = 0, pushes = 0
    svc.http = { get: () => { sessions++; return { toPromise: () => Promise.resolve({ syncSessionUrl: 'http://x/sess' }) } } }
    svc.push = () => { pushes++; return Promise.resolve({}) }
    const userDb: any = { destroyed: false, destroy: () => { userDb.destroyed = true; return Promise.resolve() } }
    return { svc, setCalls, userDb, isLoggedOut: () => loggedOut, drainAttempts: () => sessions + pushes }
  }

  // An older server still says drainAllowed: true; the tablet must not drain on it either.
  const blockedErr = { status: 423, error: { error: 'user_blocked', drainAllowed: true, wipe: true } }
  const lockedErr = { status: 423, error: { error: 'user_locked', drainAllowed: true, wipe: false } }

  it('BLOCKED: wipes the DB at once, with no drain, AND rewinds both cursors to 0', async () => {
    const { svc, setCalls, userDb, drainAttempts } = makeService({ pendingMedia: 0 })
    await svc.handleUserLockout(blockedErr, userDb, {}, SYNC_DETAILS, {})
    expect(drainAttempts()).toBe(0)
    expect(userDb.destroyed).toBe(true)
    expect(setCalls).toContain([PULL_KEY, 0] as any)
    expect(setCalls).toContain([PUSH_KEY, 0] as any)
  })

  it('BLOCKED with pending media: keeps the DB and does NOT rewind', async () => {
    const { svc, setCalls, userDb } = makeService({ pendingMedia: 3 })
    await svc.handleUserLockout(blockedErr, userDb, {}, SYNC_DETAILS, {})
    expect(userDb.destroyed).toBe(false)
    expect(setCalls.length).toBe(0)
  })

  it('LOCKED (reversible): no drain, never wipes, never rewinds — incremental resume on unlock', async () => {
    const { svc, setCalls, userDb, drainAttempts } = makeService({ pendingMedia: 0 })
    await svc.handleUserLockout(lockedErr, userDb, {}, SYNC_DETAILS, {})
    expect(drainAttempts()).toBe(0)
    expect(userDb.destroyed).toBe(false)
    expect(setCalls.length).toBe(0)
  })

  it('always logs the user out and reports the lock message', async () => {
    const { svc, userDb, isLoggedOut } = makeService({ pendingMedia: 0 })
    const status = await svc.handleUserLockout(blockedErr, userDb, {}, SYNC_DETAILS, {})
    expect(isLoggedOut()).toBe(true)
    expect(status.deviceLocked).toBe(true)
    expect(status.deviceLockMessage).toContain('blocked')
  })
})

/**
 * Which remote end each replication path opens: every replication must go through `remoteDbFor`,
 * so no path (e.g. a lock drain) reopens the credentialed `/db` URL. `remoteDb.name` is the URL used.
 */
describe('SyncCouchdbService — which remote replication opens', () => {
  const SYNC_DETAILS: any = { username: 'qwerty12', groupId: 'g1', deviceId: 'd1', deviceToken: 'dt',
    serverUrl: 'http://x/', improvedAccessToken: 'bearer-abc' }
  const IMPROVED = { syncCompatibilityMode: 'improved' }
  const LEGACY = { syncCompatibilityMode: 'legacy' }
  const PROXY = 'http://x/api/g1/sync/db'
  const SESSION = 'http://x/sess'

  function makeService() {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    const remotes: Array<any> = []
    svc.variableService = { set: () => Promise.resolve(), get: () => Promise.resolve(null) }
    svc.syncMediaService = { countPendingMediaFiles: () => Promise.resolve(0) }
    svc.userService = { logout: () => Promise.resolve() }
    svc.http = {
      get: () => ({ toPromise: () => Promise.resolve({ syncSessionUrl: SESSION }) }),
      post: () => ({ toPromise: () => Promise.resolve({}) })
    }
    svc.push = (_userDb: any, remoteDb: any) => { remotes.push(remoteDb); return Promise.resolve({}) }
    return { svc, remotes }
  }
  const userDb: any = { destroy: () => Promise.resolve() }

  it('opens the proxy directly, with no credentials in the URL', () => {
    const { svc } = makeService()
    const remoteDb = svc.remoteDbFor(SYNC_DETAILS, SESSION, IMPROVED)
    expect(remoteDb.name).toBe(PROXY)
    expect(remoteDb.name).not.toContain('@')
  })

  it('keeps a legacy group on the credentialed sync-session URL', () => {
    const { svc } = makeService()
    expect(svc.remoteDbFor(SYNC_DETAILS, SESSION, LEGACY).name).toBe(SESSION)
  })

  it('device-lock drain uses the proxy for an improved group', async () => {
    const { svc, remotes } = makeService()
    await svc.handleDeviceLocked({ status: 423, error: { drainAllowed: true } }, userDb, IMPROVED, SYNC_DETAILS, {})
    expect(remotes.length).toBe(1)
    expect(remotes[0].name).toBe(PROXY)
  })

  it('device-lock drain-complete carries the upload token, so the server can seal the lock', async () => {
    // The route sits behind has-device-token-or-has-upload-token. With no credential it answered 401,
    // the drain was never sealed, and a good push was reported as "A final sync could not complete".
    const { svc } = makeService()
    const posts: Array<any> = []
    svc.http.post = (url: string, body: any, options: any) => { posts.push({ url, options }); return { toPromise: () => Promise.resolve({ ok: true }) } }
    const result = await svc.handleDeviceLocked({ status: 423, error: { drainAllowed: true } }, userDb,
      { ...IMPROVED, uploadToken: 'up-tok' }, SYNC_DETAILS, {})
    const done = posts.find(p => p.url.endsWith('/lock-drain-complete'))
    expect(done).toBeTruthy()
    expect(done.options && done.options.headers && done.options.headers.get('Authorization')).toBe('up-tok')
    expect(result.pushError).toBeUndefined()
  })

  // Reads a header off either an HttpHeaders instance or a plain headers object.
  function headerOf(options: any, name: string) {
    const h = options && options.headers
    if (!h) { return undefined }
    return typeof h.get === 'function' ? h.get(name) : h[name]
  }

  it('device-lock drain asks for its session with the Bearer credential and x-final-drain', async () => {
    // Without the Bearer the server takes the legacy device-token branch, the token is the word
    // "improved", and the drain is refused: rig, 2026-11-04, the 3 unsynced records stayed on the tablet.
    const { svc } = makeService()
    const gets: Array<any> = []
    svc.http.get = (url: string, options: any) => { gets.push({ url, options }); return { toPromise: () => Promise.resolve({}) } }
    await svc.handleDeviceLocked({ status: 423, error: { drainAllowed: true } }, userDb, IMPROVED, SYNC_DETAILS, {})
    const start = gets.find(g => g.url.includes('sync-session-v2/start/'))
    expect(start).toBeTruthy()
    expect(headerOf(start.options, 'Authorization')).toBe('Bearer bearer-abc')
    expect(headerOf(start.options, 'x-final-drain')).toBe('true')
  })

  it('the device-lock drain stays on the sync-session URL for a legacy group', async () => {
    const { svc, remotes } = makeService()
    await svc.handleDeviceLocked({ status: 423, error: { drainAllowed: true } }, userDb, LEGACY, SYNC_DETAILS, {})
    expect(remotes.map(r => r.name)).toEqual([SESSION])
  })

  it('falls back to the sync-session URL when improved mode has no access token', async () => {
    // Nothing to put in the Authorization header ⇒ the proxy would 401 every request.
    const { svc } = makeService()
    const noToken = { ...SYNC_DETAILS, improvedAccessToken: undefined }
    expect(svc.remoteDbFor(noToken, SESSION, IMPROVED).name).toBe(SESSION)
  })
})

/**
 * A blocked teacher's records DB and local account are removed; if data must be kept (pending media)
 * the account stays with password and security answer scrambled. A locked teacher keeps her account.
 */
describe('SyncCouchdbService — a blocked teacher cannot sign in again (finding 80)', () => {
  const SYNC_DETAILS: any = { username: 'qwerty12', groupId: 'g1', deviceId: 'd1', deviceToken: 'dt',
    serverUrl: 'http://x/', improvedAccessToken: 'bearer-abc' }
  function makeService(opts: { pendingMedia: number }) {
    const svc: any = Object.create(SyncCouchdbService.prototype)
    svc.variableService = { set: () => Promise.resolve(), get: () => Promise.resolve(null) }
    svc.syncMediaService = { countPendingMediaFiles: () => Promise.resolve(opts.pendingMedia) }
    const closed: any[] = []
    const locked: string[] = []
    svc.userService = {
      logout: () => Promise.resolve(),
      closeLocalAccount: (username: string, o: any) => { closed.push([username, o.remove]); return Promise.resolve() },
      lockLocalAccount: (username: string) => { locked.push(username); return Promise.resolve() }
    }
    svc.http = { get: () => ({ toPromise: () => Promise.resolve({ syncSessionUrl: 'http://x/sess' }) }) }
    svc.push = () => Promise.resolve({})
    const userDb: any = { destroy: () => Promise.resolve() }
    return { svc, closed, locked, userDb }
  }
  const blockedErr = { status: 423, error: { error: 'user_blocked', drainAllowed: true, wipe: true } }
  const lockedErr = { status: 423, error: { error: 'user_locked', drainAllowed: true, wipe: false } }

  it('the account is REMOVED along with the records', async () => {
    const { svc, closed, userDb } = makeService({ pendingMedia: 0 })
    await svc.handleUserLockout(blockedErr, userDb, {}, SYNC_DETAILS, {})
    expect(closed).toEqual([['qwerty12', true]])
  })

  it('pending media: data kept, account scrambled', async () => {
    const { svc, closed, userDb } = makeService({ pendingMedia: 2 })
    await svc.handleUserLockout(blockedErr, userDb, {}, SYNC_DETAILS, {})
    expect(closed).toEqual([['qwerty12', false]])
  })

  // Owner 2026-11-19: a LOCKED teacher keeps her account and records, but its local password is
  // scrambled so she cannot sign in offline either. Unlock = sign in online via the server account.
  it('a LOCKED teacher keeps her account and records, but it is locked locally', async () => {
    const { svc, closed, locked, userDb } = makeService({ pendingMedia: 0 })
    const destroy = spyOn(userDb, 'destroy').and.callThrough()
    await svc.handleUserLockout(lockedErr, userDb, {}, SYNC_DETAILS, {})
    expect(closed).toEqual([])
    expect(destroy).not.toHaveBeenCalled()
    expect(locked).toEqual(['qwerty12'])
  })

  it('ADMIT: a BLOCKED teacher is not "locked locally" (her account is closed instead)', async () => {
    const { svc, locked, userDb } = makeService({ pendingMedia: 0 })
    await svc.handleUserLockout(blockedErr, userDb, {}, SYNC_DETAILS, {})
    expect(locked).toEqual([])
  })
})

/**
 * Lock scrambles the local password hash one-way (account and records stay); unlock goes through
 * the server sign-in, and `changeUserPassword` then sets the local hash and clears the marker.
 */
describe('UserService.lockLocalAccount (owner 2026-11-19)', () => {
  function makeUsers() {
    const docs: any = {
      asia: { _id: 'asia', _rev: '1-a', username: 'asia', password: bcryptjs.hashSync('right-pw', 4), securityQuestionResponse: bcryptjs.hashSync('blue', 4) },
      other: { _id: 'other', _rev: '1-b', username: 'other', password: bcryptjs.hashSync('other-pw', 4) },
    }
    const svc: any = Object.create(UserService.prototype)
    svc.bcrypt = bcryptjs
    svc.config = { syncProtocol: '1' }
    svc.usersDb = {
      allDocs: () => Promise.resolve({ rows: Object.values(docs).map((d: any) => ({ id: d._id, doc: d })) }),
      get: (id: string) => docs[id] ? Promise.resolve(docs[id]) : Promise.reject({ status: 404 }),
      put: (d: any) => { docs[d._id] = d; return Promise.resolve({ ok: true }) },
      find: (q: any) => Promise.resolve({ docs: Object.values(docs).filter((d: any) => d.username === q.selector.username) }),
      upsert: (id: string, fn: any) => { docs[id] = fn({ ...docs[id] }); return Promise.resolve({ updated: true }) },
    }
    return { svc, docs }
  }

  it('the right password no longer opens the account; account and other users stay', async () => {
    const { svc, docs } = makeUsers()
    expect(await svc.confirmPassword('asia', 'right-pw')).toBe(true)
    await svc.lockLocalAccount('asia')
    expect(docs.asia).toBeDefined()
    expect(await svc.confirmPassword('asia', 'right-pw')).toBe(false)
    expect(await svc.confirmSecurityQuestion({ username: 'asia', securityQuestionResponse: 'blue' })).toBe(false)
    expect(await svc.confirmPassword('other', 'other-pw')).toBe(true)
  })

  it('isLockedLocally is true after the lock, false for another user (admit)', async () => {
    const { svc } = makeUsers()
    await svc.lockLocalAccount('asia')
    expect(await svc.isLockedLocally('asia')).toBe(true)
    expect(await svc.isLockedLocally('other')).toBe(false)
    expect(await svc.isLockedLocally('nobody')).toBe(false)
  })

  it('unlock: changeUserPassword sets a working password and clears the marker', async () => {
    const { svc } = makeUsers()
    await svc.lockLocalAccount('asia')
    await svc.changeUserPassword({ username: 'asia', newPassword: 'central-pw' }, undefined)
    expect(await svc.confirmPassword('asia', 'central-pw')).toBe(true)
    expect(await svc.isLockedLocally('asia')).toBe(false)
  })
})

describe('UserService.closeLocalAccount (finding 80)', () => {
  function makeUsers() {
    const docs: any = {
      qwerty12: { _id: 'qwerty12', _rev: '1-a', username: 'qwerty12', password: bcryptjs.hashSync('right-pw', 4), securityQuestionResponse: bcryptjs.hashSync('blue', 4) },
      other: { _id: 'other', _rev: '1-b', username: 'other', password: bcryptjs.hashSync('other-pw', 4) },
    }
    const svc: any = Object.create(UserService.prototype)
    svc.bcrypt = bcryptjs
    svc.usersDb = {
      allDocs: () => Promise.resolve({ rows: Object.values(docs).map((d: any) => ({ id: d._id, doc: d })) }),
      get: (id: string) => docs[id] ? Promise.resolve(docs[id]) : Promise.reject({ status: 404 }),
      put: (d: any) => { docs[d._id] = d; return Promise.resolve({ ok: true }) },
      remove: (d: any) => { delete docs[d._id]; return Promise.resolve({ ok: true }) },
    }
    return { svc, docs }
  }

  it('ADMIT: before closing, the right password signs in', async () => {
    const { svc } = makeUsers()
    expect(await svc.confirmPassword('qwerty12', 'right-pw')).toBe(true)
  })

  it('remove: the account is gone from the tablet; the other account stays', async () => {
    const { svc, docs } = makeUsers()
    await svc.closeLocalAccount('qwerty12', { remove: true })
    expect(docs.qwerty12).toBeUndefined()
    expect(docs.other).toBeDefined()
  })

  it('scramble: the old password and security answer no longer open the account', async () => {
    const { svc, docs } = makeUsers()
    await svc.closeLocalAccount('qwerty12', { remove: false })
    expect(docs.qwerty12).toBeDefined()
    expect(await svc.confirmPassword('qwerty12', 'right-pw')).toBe(false)
    expect(await svc.confirmSecurityQuestion({ username: 'qwerty12', securityQuestionResponse: 'blue' })).toBe(false)
    expect(await svc.confirmPassword('other', 'other-pw')).toBe(true)
  })

  it('an account that is not on the tablet is a no-op, not an error', async () => {
    const { svc } = makeUsers()
    await expectAsync(svc.closeLocalAccount('nobody', { remove: true })).toBeResolved()
  })
})

describe('SyncService.syncImproved — after a per-user lockout', () => {
  function makeSync (status: any) {
    const svc: any = Object.create(SyncService.prototype)
    const calls: string[] = []
    svc.syncMessage$ = new Subject()
    svc.onCancelled$ = new Subject()
    svc.appConfigService = { getAppConfig: async () => ({ groupId: 'g1', serverUrl: 'http://x/' }) }
    svc.deviceService = {
      getDevice: async () => ({ _id: 'd1', syncLocations: [] }),
      didSync: async () => { calls.push('didSync') }
    }
    svc.tangyFormsInfoService = { getFormsInfo: async () => [] }
    svc.userService = { getUserDatabase: async () => ({ db: {} }) }
    svc.syncScopeService = { resolveUserScope: async () => [] }
    svc.improvedCredentialService = { getAccessToken: async () => 't', getDeviceId: async () => 'd1' }
    svc.stampStewardAndProvenanceOnLocalRecords = async () => {}
    svc.indexViews = async () => { calls.push('indexViews') }
    svc.syncCouchdbService = { syncMessage$: new Subject(), onCancelled$: new Subject(), sync: async () => status }
    return { svc, calls }
  }

  it('returns the lockout message and never opens the wiped database to index it', async () => {
    const { svc, calls } = makeSync({ deviceLocked: true, deviceLockMessage: 'Your account has been blocked by an administrator.' })
    const result = await svc.syncImproved('qwerty12', true)
    expect(result.deviceLockMessage).toBe('Your account has been blocked by an administrator.')
    expect(calls).not.toContain('indexViews')
  })

  it('ADMIT: an ordinary first sync still indexes', async () => {
    const { svc, calls } = makeSync({ pulled: 0, pushed: 0 })
    await svc.syncImproved('qwerty12', true)
    expect(calls).toContain('indexViews')
  })
})
