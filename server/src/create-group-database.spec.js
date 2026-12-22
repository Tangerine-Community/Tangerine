/**
 * `?q=` is fixed at database creation and cannot be changed in place; these specs pin it.
 * The create error is swallowed on purpose (412 when it exists), so the `_security` write is asserted on both paths.
 */
jest.mock('axios')
const axios = require('axios')
const createGroupDatabase = require('./create-group-database')
const { createServerOnlyGroupDatabase } = createGroupDatabase

const GROUP = 'group-a3a2a054-ff74-4d4c-83c4-11f5d09be847'

/** Every `axios.put` URL, in call order. */
const urls = () => axios.put.mock.calls.map(([url]) => url)
/** The body of the `_security` write, whichever call it was. */
const securityBody = () => {
  const call = axios.put.mock.calls.find(([url]) => url.endsWith('/_security'))
  return call && call[1]
}

let savedEndpoint
let savedShards

beforeEach(() => {
  axios.put.mockReset()
  axios.put.mockResolvedValue({ status: 201 })
  savedEndpoint = process.env.T_COUCHDB_ENDPOINT
  savedShards = process.env.T_COUCHDB_SHARDS
  // The trailing slash is real: `T_COUCHDB_ENDPOINT` carries one, and the module interpolates
  // without adding another. A spec that omitted it would pass while the live URL was malformed.
  process.env.T_COUCHDB_ENDPOINT = 'http://admin:pw@localhost:5984/'
  delete process.env.T_COUCHDB_SHARDS
})

afterEach(() => {
  if (savedEndpoint === undefined) { delete process.env.T_COUCHDB_ENDPOINT } else { process.env.T_COUCHDB_ENDPOINT = savedEndpoint }
  if (savedShards === undefined) { delete process.env.T_COUCHDB_SHARDS } else { process.env.T_COUCHDB_SHARDS = savedShards }
})

describe('createGroupDatabase — the shard count', () => {

  it('creates a group database with 8 shards, not CouchDB default 2', async () => {
    await createGroupDatabase(GROUP)
    expect(urls()[0]).toBe(`http://admin:pw@localhost:5984/${GROUP}?q=8`)
  })

  it('honours T_COUCHDB_SHARDS when an operator sets one', async () => {
    process.env.T_COUCHDB_SHARDS = '16'
    await createGroupDatabase(GROUP)
    expect(urls()[0]).toContain('?q=16')
  })

  it('applies the shard count to a SUFFIXED database too', async () => {
    // The suffixed stores are created through the same function, so a suffix must not drop the
    // parameter by landing it in the wrong half of the URL.
    await createGroupDatabase(GROUP, '-reporting')
    expect(urls()[0]).toBe(`http://admin:pw@localhost:5984/${GROUP}-reporting?q=8`)
  })

  // --- ADMIT CASES: the function's actual job still happens. ---

  it('writes _security after creating, with the group admin and member roles', async () => {
    await createGroupDatabase(GROUP)
    expect(urls()[1]).toBe(`http://admin:pw@localhost:5984/${GROUP}/_security`)
    expect(securityBody()).toEqual({
      admins: { roles: ['admin-sitewide', `admin-${GROUP}`] },
      members: { roles: ['member-sitewide', `member-${GROUP}`] }
    })
  })

  it('adds the sync role only when asked', async () => {
    await createGroupDatabase(GROUP, '', true)
    expect(securityBody().members.roles).toContain(`sync-${GROUP}`)
  })

  it('still writes _security when the database already exists', async () => {
    // CouchDB answers 412 for an existing database and IGNORES `q`. The create error is swallowed
    // deliberately; what must not be swallowed with it is the security write.
    axios.put.mockRejectedValueOnce(Object.assign(new Error('file_exists'), { response: { status: 412 } }))
    await createGroupDatabase(GROUP)
    expect(urls()).toHaveLength(2)
    expect(urls()[1]).toBe(`http://admin:pw@localhost:5984/${GROUP}/_security`)
  })
})

describe('createServerOnlyGroupDatabase', () => {

  it('does NOT shard the security stores', async () => {
    // `{groupId}-devices` and `{groupId}-accounts` hold trust state and password hashes. They are
    // small, they are never replicated to a device, and fanning a read across 8 shards would cost
    // more than it saves. Sharding them would also be irreversible in the same way.
    await createServerOnlyGroupDatabase(GROUP, '-devices')
    expect(urls()[0]).toBe(`http://admin:pw@localhost:5984/${GROUP}-devices`)
    expect(urls()[0]).not.toContain('q=')
  })

  it('pins _security to _admin only, so no group role and no tablet sync role reaches it', async () => {
    await createServerOnlyGroupDatabase(GROUP, '-accounts')
    expect(securityBody()).toEqual({
      admins: { roles: ['_admin'] },
      members: { roles: ['_admin'] }
    })
  })
})
