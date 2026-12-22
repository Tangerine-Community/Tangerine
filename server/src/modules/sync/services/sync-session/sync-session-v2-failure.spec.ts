/**
 * A sync session must fail on a CouchDB outage, never answer it with an empty scope.
 *
 * The trust read must not treat an error as "no trust doc", and resolve must not swallow errors into `emptyPullScope`.
 */
import { HttpException } from '@nestjs/common'
import { SyncSessionv2Service } from './sync-session-v2.service'

// The scope is resolved by routes/device-credential-issue.js through PouchDB; route it to this spec's fake databases.
var mockInstantiate: ((name: string) => any) | undefined // var: PouchDB is constructed at module load, before this line runs
jest.mock('pouchdb', () => {
  const F: any = function (url: string) { return mockInstantiate ? mockInstantiate(String(url).split('/').pop()) : {} }
  F.defaults = () => F
  return F
})
jest.mock('../../../../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => {} }))

const errors: string[] = []
jest.mock('tangy-log', () => ({ log: { info: () => {}, warn: () => {}, error: (m: string) => errors.push(m) } }))

const GROUP = 'group-test'
const PROFILE = 'profile-1'
const SCOPE = [{ path: [{ level: 'school', value: 'school-a' }], direction: 'both' }]
const err = (status: number) => Object.assign(new Error(`status ${status}`), { status })

function makeService ({ trust, profile, query }: { trust?: any, profile?: any, query?: any } = {}) {
  const devicesDb: any = {
    get: async () => {
      if (trust instanceof Error) throw trust
      if (trust) return trust
      throw err(404)
    },
    put: async () => ({ ok: true })
  }
  const groupDb: any = {
    get: async (id: string) => {
      if (profile instanceof Error) throw profile
      return profile || { _id: id }
    },
    query: query || (async () => ({ rows: [] })),
    bulkDocs: async () => ([])
  }
  const dbService: any = { instantiate: (name: string) => name === `${GROUP}-devices` ? devicesDb : groupDb }
  mockInstantiate = dbService.instantiate
  return new SyncSessionv2Service(<any>{}, dbService, <any>{}, <any>{}, <any>{}, <any>{})
}

beforeEach(() => { errors.length = 0 })

describe('sync-session v2 failures', () => {
  it('ADMIT: resolves the trust-doc scope', async () => {
    const info = await makeService({ trust: { syncTrustState: 'trusted', syncScope: SCOPE } }).start(GROUP, 'dev', PROFILE)
    expect(info.pullOwnRecordsOnly).toBe(false)
    expect(info.deviceSyncLocations).toEqual([{ value: SCOPE[0].path }])
  })

  it('a missing profile (404) still fails closed to own records', async () => {
    const info = await makeService({ profile: err(404) }).start(GROUP, 'dev', PROFILE)
    expect(info.pullOwnRecordsOnly).toBe(true)
  })

  it('a failed trust read (500) fails the session with 503, not the profile fallback', async () => {
    const service = makeService({ trust: err(500), profile: { _id: PROFILE, syncScope: SCOPE } })
    const failure = await service.start(GROUP, 'dev', PROFILE).catch(e => e)
    expect(failure).toBeInstanceOf(HttpException)
    expect(failure.getStatus()).toBe(503)
  })

  it('a failed profile read (500) fails the session with 503, not an empty scope', async () => {
    const failure = await makeService({ profile: err(500) }).start(GROUP, 'dev', PROFILE).catch(e => e)
    expect(failure).toBeInstanceOf(HttpException)
    expect(failure.getStatus()).toBe(503)
  })

  it('a failed createdBy backfill keeps the session but logs at error level', async () => {
    const info = await makeService({
      trust: { syncTrustState: 'trusted', syncScope: SCOPE },
      query: async () => { throw err(500) }
    }).start(GROUP, 'dev', PROFILE)
    expect(info.pullOwnRecordsOnly).toBe(false)
    expect(errors.some(m => /backfill createdBy/.test(m))).toBe(true)
  })
})
