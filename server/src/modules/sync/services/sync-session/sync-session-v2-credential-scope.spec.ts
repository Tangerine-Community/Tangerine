/**
 * A sync session must not hand a CouchDB credential to any caller (a `/db` URL reads the whole group database).
 * The improved caller replicates through the sync proxy; the legacy caller pushes via `POST /api/<groupId>/upload`.
 * The admit cases matter: each path must still carry its scope (improved: pull axes; legacy: sync locations).
 */
import { of } from 'rxjs'
import { SyncSessionv2Service } from './sync-session-v2.service'

// The scope is resolved by routes/device-credential-issue.js through PouchDB; route it to this spec's fake databases.
var mockInstantiate: ((name: string) => any) | undefined // var: PouchDB is constructed at module load, before this line runs
jest.mock('pouchdb', () => {
  const F: any = function (url: string) { return mockInstantiate ? mockInstantiate(String(url).split('/').pop()) : {} }
  F.defaults = () => F
  return F
})
jest.mock('../../../../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => {} }))

const GROUP = 'group-test'
const DEVICE = 'dev-1'
const PROFILE = 'profile-1'

function makeService () {
  const posted: any[] = []
  const http: any = {
    post: jest.fn((url: string, doc: any) => { posted.push({ url, doc }); return of({ data: { ok: true } }) })
  }
  const configService: any = {
    config: async () => ({
      couchdbEndpoint: 'http://admin:pw@couchdb/',
      protocol: 'https',
      hostName: 'pro.ddev.site'
    })
  }
  const trustDoc: any = {
    _id: `user-trust:${PROFILE}`,
    type: 'user-trust',
    userProfileId: PROFILE,
    syncTrustState: 'trusted',
    syncScope: [{ path: [{ level: 'school', label: 'Ambasha' }], direction: 'both' }]
  }
  const devicesDb: any = {
    get: async (id: string) => {
      if (id === `user-trust:${PROFILE}`) { return trustDoc }
      const e: any = new Error('missing'); e.status = 404; throw e
    },
    put: async () => ({ ok: true })
  }
  const groupDb: any = {
    get: async (id: string) => ({ _id: id }),
    // backfillCreatedByForUser — nothing to stamp.
    query: async () => ({ rows: [] }),
    bulkDocs: async () => ([])
  }
  const dbService: any = {
    instantiate: (name: string) => name === `${GROUP}-devices` ? devicesDb : groupDb
  }
  mockInstantiate = dbService.instantiate
  const groupDeviceService: any = {
    read: async () => ({ _id: DEVICE, deviceId: DEVICE, syncLocations: [{ id: 'loc-1' }] })
  }
  const service = new SyncSessionv2Service(
    http, dbService, configService, <any>{}, groupDeviceService, <any>{}
  )
  return { service, posted, http }
}

const usersWrites = (posted: any[]) => posted.filter(p => String(p.url).includes('/_users'))

describe('finding 73 — who gets a CouchDB credential from a sync session', () => {

  it('the improved (Bearer) path writes NO `_users` account', async () => {
    const { service, posted } = makeService()
    await service.start(GROUP, DEVICE, PROFILE)
    expect(usersWrites(posted)).toEqual([])
  })

  it('the improved path returns NO syncSessionUrl — there is no credential to carry', async () => {
    const { service } = makeService()
    const info: any = await service.start(GROUP, DEVICE, PROFILE)
    expect(info.syncSessionUrl).toBeUndefined()
    // Nothing anywhere in the payload smuggles one back.
    expect(JSON.stringify(info)).not.toContain('/db/')
    expect(JSON.stringify(info)).not.toContain('@')
  })

  it('ADMIT CASE: the improved path still returns the pull-scope axes it is called for', async () => {
    // The session is what carries the axes; an "empty session" fix would break every improved sync
    // while passing both assertions above.
    const { service } = makeService()
    const info: any = await service.start(GROUP, DEVICE, PROFILE)
    expect(info.createdByUserId).toBe(PROFILE)
    expect(Array.isArray(info.deviceSyncLocations)).toBe(true)
    expect(info).toHaveProperty('pullOwnRecordsOnly')
  })

  it('the LEGACY (no-Bearer) device path ALSO mints no `_users` account and returns no `/db` URL', async () => {
    // The legacy no-Bearer path mints no credential; a legacy device pushes through the
    // server-mediated `POST /api/<group>/upload` and never downloads via `/db`.
    const { service, posted } = makeService()
    const info: any = await service.start(GROUP, DEVICE)
    expect(usersWrites(posted)).toEqual([])
    expect(info.syncSessionUrl).toBeUndefined()
    expect(JSON.stringify(info)).not.toContain('/db/')
    expect(JSON.stringify(info)).not.toContain('@')
  })

  it('ADMIT CASE: the legacy session is not empty — it still carries the device sync locations', async () => {
    // The session still returns the device scope, so a fix that returned nothing to everybody would
    // fail here rather than pass silently.
    const { service } = makeService()
    const info: any = await service.start(GROUP, DEVICE)
    expect(info.deviceSyncLocations).toEqual([{ id: 'loc-1' }])
  })

  it('the minted account is the ONLY thing that ever named a `/db` URL for a profile caller', async () => {
    // Guards the shape of the fix rather than a single call: if a later change re-introduces a mint
    // on the improved path, this fails even if the URL is renamed or nested.
    const { service, posted } = makeService()
    await service.start(GROUP, DEVICE, PROFILE)
    expect(posted).toEqual([])
  })
})
