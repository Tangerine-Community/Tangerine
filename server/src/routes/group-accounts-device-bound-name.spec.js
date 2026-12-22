/**
 * `usernameAvailable` must also check `{group}-devices` (`authorizedUsers[].username`), where a tablet-registered name lives until
 * her central account exists, not only `{group}-accounts`.
 */
const dbs = new Map()
class FakeDb {
  constructor (url) {
    this.name = String(url).split('/').pop()
    if (!dbs.has(this.name)) { dbs.set(this.name, new Map()) }
    this.store = dbs.get(this.name)
  }
  async get (id) {
    if (!this.store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
    return JSON.parse(JSON.stringify(this.store.get(id)))
  }
  async allDocs () {
    return { rows: Array.from(this.store.values()).map(doc => ({ id: doc._id, doc: JSON.parse(JSON.stringify(doc)) })) }
  }
}
jest.mock('pouchdb', () => function (url) { return new (require('./__fake-db-bound.js'))(url) })
jest.mock('./__fake-db-bound.js', () => FakeDb, { virtual: true })
jest.mock('../create-group-database.js', () => ({ createServerOnlyGroupDatabase: async () => true }))
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const accounts = require('./group-accounts.js')

const GROUP = 'group-test'
function seedDevice (groupId, id, users) {
  const name = `${groupId}-devices`
  if (!dbs.has(name)) dbs.set(name, new Map())
  dbs.get(name).set(id, { _id: id, type: 'improved-device', authorizedUsers: users })
}
async function probe (query, groupId = GROUP) {
  let status = 200
  let payload
  const res = { status (c) { status = c; return this }, send (b) { payload = b; return this } }
  await accounts.usernameAvailable({ params: { groupId }, body: {}, query }, res)
  return { status, payload }
}

beforeEach(() => { dbs.clear() })

describe('a name already registered on a tablet is taken (finding 121)', () => {
  it('a name bound to another profile on a tablet is not available', async () => {
    seedDevice(GROUP, 'dev-1', [{ username: 'zawadi', userProfileId: 'p-a', trustState: 'trusted' }])
    const { payload } = await probe({ username: 'zawadi', userProfileId: 'p-b' })
    expect(payload.available).toBe(false)
    expect(payload.hasAccount).toBe(false)
  })

  it('compares normalised names: case and surrounding space do not make it free', async () => {
    seedDevice(GROUP, 'dev-1', [{ username: 'Zawadi ', userProfileId: 'p-a' }])
    expect((await probe({ username: ' zawadi' })).payload.available).toBe(false)
  })

  it('a refused attempt on a tablet still reserves the name (issuedAt null)', async () => {
    seedDevice(GROUP, 'dev-1', [{ username: 'zawadi', userProfileId: 'p-a', issuedAt: null }])
    expect((await probe({ username: 'zawadi' })).payload.available).toBe(false)
  })

  it('ADMIT: the same profile re-registering its own name on a second tablet is told it is free', async () => {
    seedDevice(GROUP, 'dev-1', [{ username: 'zawadi', userProfileId: 'p-a' }])
    expect((await probe({ username: 'zawadi', userProfileId: 'p-a' })).payload.available).toBe(true)
  })

  it('ADMIT: a free name is available', async () => {
    seedDevice(GROUP, 'dev-1', [{ username: 'zawadi', userProfileId: 'p-a' }])
    expect((await probe({ username: 'amina' })).payload.available).toBe(true)
  })

  it('ADMIT: a name bound in ANOTHER group does not reserve it here', async () => {
    seedDevice('group-other', 'dev-9', [{ username: 'zawadi', userProfileId: 'p-x' }])
    expect((await probe({ username: 'zawadi' })).payload.available).toBe(true)
  })

  it('ADMIT: a group with no devices store yet answers available', async () => {
    expect((await probe({ username: 'zawadi' })).payload.available).toBe(true)
  })
})
