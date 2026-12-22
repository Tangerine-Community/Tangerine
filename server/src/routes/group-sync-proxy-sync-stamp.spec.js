/**
 * The per-user last-sync stamp written by the sync proxy. The device stamp
 * (security/sync-transport-readiness.js) is a device fact; these tests cover the user grain,
 * where two teachers share one tablet.
 */
const A = 'user-profile-teacher-a'
const B = 'user-profile-teacher-b'
const DEVICE = 'device-shared-tablet'
const GROUP = 'group-demo'

let upstreamFails = false
jest.mock('axios', () => {
  const fn = jest.fn(() => (upstreamFails
    ? Promise.reject(Object.assign(new Error('upstream down'), { response: { status: 502, data: {} } }))
    : Promise.resolve({ status: 200, data: { results: [] } })))
  fn.post = jest.fn(() => (upstreamFails
    ? Promise.reject(Object.assign(new Error('upstream down'), { response: { status: 502, data: {} } }))
    : Promise.resolve({ status: 200, data: { results: [] } })))
  fn.put = jest.fn(() => Promise.resolve({ status: 201, data: { ok: true } }))
  fn.get = jest.fn(() => Promise.resolve({ status: 200, data: { _rev: '1-x' } }))
  return fn
})

/** Every put, recorded with its database name as `<dbName>/<docId>`. */
let puts = []
let putFails = false
/** Documents the group database serves, keyed `<dbName>/<docId>`. Empty unless a test seeds one. */
let docs = {}
/** `<dbName>/<docId>` whose read rejects with a 500. */
let getFailsFor = null
jest.mock('../db.js', () => jest.fn().mockImplementation((name) => ({
  name,
  get: (id) => (`${name}/${id}` === getFailsFor
    ? Promise.reject({ status: 500, message: 'couch is down' })
    : Object.prototype.hasOwnProperty.call(docs, `${name}/${id}`)
      ? Promise.resolve(docs[`${name}/${id}`])
      : Promise.reject({ status: 404 })),
  put: (doc) => {
    if (putFails) { return Promise.reject(new Error('conflict')) }
    puts.push({ key: `${name}/${doc._id}`, name, doc })
    return Promise.resolve({ ok: true })
  },
  allDocs: () => Promise.resolve({ rows: [] })
})))

jest.mock('../security/pull-scope.js', () => {
  const actual = jest.requireActual('../security/pull-scope.js')
  return {
    ...actual,
    resolveSyncDetails: async (groupId, userProfileId) => ({
      createdByUserId: userProfileId,
      userProfileId,
      collectedAtLocations: [],
      syncCreatedByMe: true,
      pullOwnRecordsOnly: true,
      deviceSyncLocations: [],
      formInfos: [{ id: 'reading', couchdbSyncSettings: { enabled: true, pull: true } }]
    })
  }
})

jest.mock('../security/sync-couch-user.js', () => ({
  ensureSyncCouchUser: async () => ({ username: 'u', password: 'p' })
}))

const { resetHotPathCache } = require('../security/hot-path-cache.js')
const route = require('./group-sync-proxy.js')

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}

/** One allowed replication request, as the given user on the given device. */
async function sync (userProfileId, deviceId = DEVICE) {
  const res = mkRes()
  await route({
    method: 'GET',
    params: { groupId: GROUP, 0: '/_changes' },
    query: {},
    body: {},
    userProfileId,
    deviceCredential: { deviceId }
  }, res)
  // The stamp is fire-and-forget; let its promise settle before asserting.
  await new Promise(resolve => setImmediate(resolve))
  return res
}

const stamps = () => puts.filter(p => p.doc.type === 'sync-stamp')
const deviceStamps = () => puts.filter(p => p.name === `${GROUP}-devices` && p.doc.inventory)

beforeEach(() => {
  puts = []
  upstreamFails = false
  putFails = false
  docs = {}
  getFailsFor = null
  resetHotPathCache()
})

describe('per-user sync stamp', () => {
  test('a completed replication stamps the user', async () => {
    const res = await sync(A)
    expect(res.statusCode).toBe(200)
    expect(stamps()).toHaveLength(1)
    expect(stamps()[0].doc._id).toBe(`sync-stamp:${A}`)
    expect(typeof stamps()[0].doc.lastSync).toBe('number')
  })

  test('the stamp lands in the group database, not the devices database', async () => {
    await sync(A)
    expect(stamps()).toHaveLength(1)
    expect(stamps()[0].name).toBe(GROUP)
    expect(stamps()[0].key).toBe(`${GROUP}/sync-stamp:${A}`)
  })

  test('the stamp carries no device id and no inventory', async () => {
    await sync(A)
    expect(stamps()).toHaveLength(1)
    expect(Object.keys(stamps()[0].doc).sort()).toEqual(['_id', 'lastSync', 'type', 'userProfileId'])
  })

  test('two users on ONE device each get their own stamp', async () => {
    await sync(A, DEVICE)
    await sync(B, DEVICE)
    const ids = stamps().map(s => s.doc._id).sort()
    expect(ids).toEqual([`sync-stamp:${A}`, `sync-stamp:${B}`])
  })

  test('the same user twice inside the window stamps once', async () => {
    await sync(A)
    await sync(A)
    expect(stamps()).toHaveLength(1)
  })

  test('a failed replication does not stamp', async () => {
    upstreamFails = true
    const res = await sync(A)
    expect(res.statusCode).toBe(502)
    expect(stamps()).toHaveLength(0)
  })

  test('a failed stamp write does not fail the sync', async () => {
    putFails = true
    const res = await sync(A)
    expect(res.statusCode).toBe(200)
  })
})

describe('the stamp carries the user location', () => {
  const LOCATION = [
    { level: 'Region', value: 'reg-1', label: 'Region One' },
    { level: 'School', value: 'sch-9', label: 'School Nine' }
  ]

  test('copies the location off the user profile so the digest places it at a school', async () => {
    docs[`${GROUP}/${A}`] = { _id: A, form: { id: 'user-profile' }, location: LOCATION }
    await sync(A)
    const stamp = stamps()
    expect(stamp).toHaveLength(1)
    expect(stamp[0].doc.location).toEqual(LOCATION)
  })

  test('a self-registered profile with an empty top-level location stamps the location it answered', async () => {
    docs[`${GROUP}/${A}`] = { _id: A, form: { id: 'user-profile' }, location: {},
      items: [{ id: 'item1', inputs: [{ name: 'location', tagName: 'TANGY-LOCATION', value: LOCATION }] }] }
    await sync(A)
    expect(stamps()[0].doc.location).toEqual(LOCATION)
  })

  test('gives two users of one device their own location', async () => {
    docs[`${GROUP}/${A}`] = { _id: A, location: [{ level: 'School', value: 'sch-a' }] }
    docs[`${GROUP}/${B}`] = { _id: B, location: [{ level: 'School', value: 'sch-b' }] }
    await sync(A)
    await sync(B)
    const byUser = {}
    for (const s of stamps()) { byUser[s.doc.userProfileId] = s.doc.location }
    expect(byUser[A]).toEqual([{ level: 'School', value: 'sch-a' }])
    expect(byUser[B]).toEqual([{ level: 'School', value: 'sch-b' }])
  })

  test('still stamps a user whose profile is missing, with no location', async () => {
    await sync(A)
    const stamp = stamps()
    expect(stamp).toHaveLength(1)
    expect('location' in stamp[0].doc).toBe(false)
  })

  test('reads the profile from the group database, never from the devices database', async () => {
    docs[`${GROUP}/${A}`] = { _id: A, location: LOCATION }
    docs[`${GROUP}-devices/${A}`] = { _id: A, location: [{ level: 'School', value: 'wrong' }] }
    await sync(A)
    expect(stamps()[0].doc.location).toEqual(LOCATION)
  })
})

describe('the stamp is per user, not per device', () => {
  test('one user on TWO devices inside the window stamps once', async () => {
    await sync(A, 'device-tablet-1')
    await sync(A, 'device-tablet-2')
    expect(stamps()).toHaveLength(1)
  })

  test('the stamp clock is the server, never a value the device sent', async () => {
    const res = mkRes()
    await route({
      method: 'POST',
      params: { groupId: GROUP, 0: '/_bulk_docs' },
      query: { lastSync: 4102444800000 },
      body: { lastSync: 4102444800000, docs: [] },
      userProfileId: A,
      deviceCredential: { deviceId: DEVICE }
    }, res)
    await new Promise(resolve => setImmediate(resolve))
    const stamp = stamps()
    expect(stamp).toHaveLength(1)
    expect(stamp[0].doc.lastSync).not.toBe(4102444800000)
    expect(Math.abs(stamp[0].doc.lastSync - Date.now())).toBeLessThan(60000)
  })
})

describe('an unstamped sync leaves the throttle window open', () => {
  test('a profile read that fails lets the next sync stamp inside the window', async () => {
    getFailsFor = `${GROUP}/${A}`
    await sync(A)
    expect(stamps()).toHaveLength(0)
    getFailsFor = null
    await sync(A)
    expect(stamps()).toHaveLength(1)
  })

  test('a stamp write that fails lets the next sync stamp inside the window', async () => {
    putFails = true
    await sync(A)
    expect(stamps()).toHaveLength(0)
    putFails = false
    await sync(A)
    expect(stamps()).toHaveLength(1)
  })

  test('a stamp that was written still closes the window', async () => {
    await sync(A)
    await sync(A)
    expect(stamps()).toHaveLength(1)
  })

  test('a device read that fails lets the next sync stamp the device inside the window', async () => {
    docs[`${GROUP}-devices/${DEVICE}`] = { _id: DEVICE, inventory: {} }
    getFailsFor = `${GROUP}-devices/${DEVICE}`
    await sync(A)
    expect(deviceStamps()).toHaveLength(0)
    getFailsFor = null
    await sync(A)
    expect(deviceStamps()).toHaveLength(1)
  })

  test('a device stamp that was written still closes the window', async () => {
    docs[`${GROUP}-devices/${DEVICE}`] = { _id: DEVICE, inventory: {} }
    await sync(A)
    await sync(B)
    expect(deviceStamps()).toHaveLength(1)
  })
})
