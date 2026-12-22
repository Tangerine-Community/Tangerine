// FIRST, AND FOR ITS SIDE EFFECT ONLY — the real import cycle through UserService. Same idiom,
// and the same reason, as `user-lockout.spec.ts` beside this file.
import '../app.module'
import { SyncCouchdbService } from './sync-couchdb.service'

/**
 * remoteDbFor must never fall back to new PouchDB(undefined) (a silent local DB) when syncSessionUrl
 * is absent; sync must fail loudly. Exercised on the prototype, no Angular DI.
 */
describe('SyncCouchdbService.remoteDbFor — finding 73 fallback', () => {
  const svc: any = Object.create(SyncCouchdbService.prototype)

  const IMPROVED = { syncCompatibilityMode: 'improved' }
  const LEGACY = { syncCompatibilityMode: 'legacy' }
  const PROXY_DETAILS: any = { groupId: 'g1', serverUrl: 'http://x/', improvedAccessToken: 'bearer-abc' }
  const LEGACY_DETAILS: any = { groupId: 'g1', serverUrl: 'http://x/' }

  it('ADMIT CASE: improved + a token opens the PROXY, and needs no session URL', () => {
    // The whole point of the fix — the improved device syncs with no credential in hand.
    const db = svc.remoteDbFor(PROXY_DETAILS, undefined, IMPROVED)
    expect(db).toBeTruthy()
    expect(db.name).toBe('http://x/api/g1/sync/db')
  })

  it('ADMIT CASE: a legacy device still opens its credentialed `/db` URL', () => {
    const url = 'https://syncUser-a:pw@host/db/g1'
    const db = svc.remoteDbFor(LEGACY_DETAILS, url, LEGACY)
    expect(db).toBeTruthy()
    expect(db.name).toBe(url)
  })

  it('REGRESSION: no proxy AND no session URL THROWS rather than opening a local database', () => {
    // `new PouchDB(undefined)` would succeed and sync nothing. Silent success is the failure mode
    // this guards.
    expect(() => svc.remoteDbFor(LEGACY_DETAILS, undefined, LEGACY)).toThrow()
    expect(() => svc.remoteDbFor(LEGACY_DETAILS, '', LEGACY)).toThrow()
  })

  it('REGRESSION: improved mode WITHOUT a token is the legacy branch, so it throws too', () => {
    // The mismatched state: the group says improved, the device has no access token, so
    // `shouldUseSyncProxy` is false — and the server, having seen no Bearer, would have taken its own
    // legacy branch and sent a URL. If it did not, this device must not sync quietly into a void.
    expect(() => svc.remoteDbFor(LEGACY_DETAILS, undefined, IMPROVED)).toThrow()
  })
})
