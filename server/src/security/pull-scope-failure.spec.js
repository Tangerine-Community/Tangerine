/**
 * resolveSyncDetails must not answer a CouchDB failure with a scope: null only for a 404 (util/couch-docs.js);
 * anything else is thrown, as a 503 the route can answer.
 */
const ME = 'user-profile-me'
const GROUP = 'group-demo'

let stores = {}   // `<dbName>/<docId>` -> doc, or an Error to reject with
// The real resolver (routes/device-credential-issue.js) reads through PouchDB; only the database is faked.
jest.mock('pouchdb', () => jest.fn().mockImplementation((url) => {
  const dbName = String(url).split('/').pop()
  return {
    get: (id) => {
      const v = stores[`${dbName}/${id}`]
      if (v instanceof Error) return Promise.reject(v)
      if (v) return Promise.resolve(v)
      return Promise.reject(Object.assign(new Error('missing'), { status: 404, name: 'not_found' }))
    },
    put: async () => ({ ok: true })
  }
}))
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => {} }))
jest.mock('tangy-log', () => ({ log: { warn: () => {}, error: () => {}, info: () => {} } }))

const { resolveSyncDetails } = require('./pull-scope.js')
const SCOPE = [{ path: [{ level: 'school', value: 'school-a' }], direction: 'both' }]

beforeEach(() => { stores = {} })

describe('resolveSyncDetails', () => {
  it('ADMIT: resolves the trust-doc scope', async () => {
    stores[`${GROUP}-devices/user-trust:${ME}`] = { _id: `user-trust:${ME}`, syncTrustState: 'trusted', syncScope: SCOPE }
    const details = await resolveSyncDetails(GROUP, ME)
    expect(details.pullOwnRecordsOnly).toBe(false)
    expect(details.deviceSyncLocations).toEqual([{ value: SCOPE[0].path }])
  })

  it('ADMIT: no trust doc (404) falls back to the profile', async () => {
    stores[`${GROUP}/${ME}`] = { _id: ME, syncScope: SCOPE }
    const details = await resolveSyncDetails(GROUP, ME)
    expect(details.deviceSyncLocations).toEqual([{ value: SCOPE[0].path }])
  })

  it('a missing profile (404) still fails closed to the own-records scope', async () => {
    const details = await resolveSyncDetails(GROUP, ME)
    expect(details.pullOwnRecordsOnly).toBe(true)
    expect(details.deviceSyncLocations).toEqual([])
  })

  it('a trust-store read that is refused (403) is a 503, never a scope', async () => {
    stores[`${GROUP}-devices/user-trust:${ME}`] = Object.assign(new Error('forbidden'), { status: 403 })
    stores[`${GROUP}/${ME}`] = { _id: ME, syncScope: SCOPE }
    await expect(resolveSyncDetails(GROUP, ME)).rejects.toMatchObject({ status: 503, code: 'sync_scope_unavailable' })
  })

  it('a profile read that fails (500) is a 503, never a scope', async () => {
    stores[`${GROUP}/${ME}`] = Object.assign(new Error('boom'), { status: 500 })
    await expect(resolveSyncDetails(GROUP, ME)).rejects.toMatchObject({ status: 503, code: 'sync_scope_unavailable' })
  })
})
