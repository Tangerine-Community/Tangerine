/**
 * A device token must prove the device for the group in the URL: the group and device come from the route, never headers
 * (headers carry the secret only), and the group id passes `isSafeGroupId` before reaching a CouchDB URL.
 */

const stores = { devices: new Map() }

jest.mock('pouchdb', () => function FakePouch (url) {
  const name = String(url).split('/').pop()
  FakePouch.opened.push(name)
  return {
    async get (id) {
      const key = `${name}/${id}`
      if (!stores.devices.has(key)) { const e = new Error('missing'); e.status = 404; throw e }
      return stores.devices.get(key)
    }
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
// The upload-token branch checks the `groups` database (audit run-3 #19); only group-a and group-b exist.
jest.mock('../db.js', () => function DB (name) {
  return { get: async (id) => {
    if (name === 'groups' && ['group-a', 'group-b'].includes(id)) { return { _id: id } }
    throw Object.assign(new Error('missing'), { status: 404 })
  } }
})

const PouchDB = require('pouchdb')
const hasDeviceOrUploadToken = require('../middleware/has-device-token-or-has-upload-token.js')

// A real, legitimately enrolled device in each group. Keyed by database so a mock cannot pass a
// cross-group test by accident — the lesson from the group-doc mocks.
const enroll = (groupId, deviceId, token) =>
  stores.devices.set(`${groupId}-devices/${deviceId}`, { _id: deviceId, token })

function call ({ path, pathGroup, pathDevice, headers }) {
  let status = null
  let body = null
  let passed = false
  const req = {
    url: path,
    params: { groupId: pathGroup, deviceId: pathDevice },
    headers,
    header: (name) => headers[name]
  }
  const res = {
    status (code) { status = code; return this },
    send (data) { body = data; return this }
  }
  return hasDeviceOrUploadToken(req, res, () => { passed = true })
    .then(() => ({ status, body, passed }))
}

beforeEach(() => {
  stores.devices.clear()
  PouchDB.opened = []
  process.env.T_UPLOAD_TOKEN = 'the-upload-token'
})

describe('a device token is bound to the group in the route', () => {
  it('refuses a group-A device token presented against group B', async () => {
    enroll('group-a', 'tablet-1', 'secret-a')
    const result = await call({
      path: '/app/group-b/device/tablet-1/credential/issue',
      pathGroup: 'group-b',
      pathDevice: 'tablet-1',
      headers: { groupId: 'group-a', deviceId: 'tablet-1', deviceToken: 'secret-a' }
    })
    expect(result.passed).toBe(false)
    expect(result.status).toBe(401)
  })

  it('checks the token against the group in the PATH, not the header', async () => {
    enroll('group-a', 'tablet-1', 'secret-a')
    await call({
      path: '/app/group-b/device/tablet-1/credential/issue',
      pathGroup: 'group-b',
      pathDevice: 'tablet-1',
      headers: { groupId: 'group-a', deviceId: 'tablet-1', deviceToken: 'secret-a' }
    })
    expect(PouchDB.opened).toContain('group-b-devices')
    expect(PouchDB.opened).not.toContain('group-a-devices')
  })

  it('still admits a device presenting its own group and token', async () => {
    enroll('group-a', 'tablet-1', 'secret-a')
    const result = await call({
      path: '/app/group-a/device/tablet-1/credential/issue',
      pathGroup: 'group-a',
      pathDevice: 'tablet-1',
      headers: { groupId: 'group-a', deviceId: 'tablet-1', deviceToken: 'secret-a' }
    })
    expect(result.passed).toBe(true)
  })

  it('admits a device that sends no group header at all, taking the group from the route', async () => {
    enroll('group-a', 'tablet-1', 'secret-a')
    const result = await call({
      path: '/app/group-a/device/tablet-1/credential/issue',
      pathGroup: 'group-a',
      pathDevice: 'tablet-1',
      headers: { deviceToken: 'secret-a' }
    })
    expect(result.passed).toBe(true)
  })
})

describe('the device is the device in the route', () => {
  it('refuses a token that belongs to a DIFFERENT device in the same group', async () => {
    enroll('group-a', 'tablet-1', 'secret-1')
    enroll('group-a', 'tablet-2', 'secret-2')
    const result = await call({
      path: '/app/group-a/device/tablet-1/lock-state',
      pathGroup: 'group-a',
      pathDevice: 'tablet-1',
      headers: { groupId: 'group-a', deviceId: 'tablet-2', deviceToken: 'secret-2' }
    })
    expect(result.passed).toBe(false)
    expect(result.status).toBe(401)
  })

  it('refuses a header deviceId that names some other document in the store', async () => {
    // `{groupId}-devices` also holds `user-trust:<id>` records. Fetching by an arbitrary header id
    // meant any document with a matching `token` field could authenticate a "device".
    stores.devices.set('group-a-devices/user-trust:p1', { _id: 'user-trust:p1', token: 'QR12345' })
    const result = await call({
      path: '/app/group-a/device/tablet-1/credential/issue',
      pathGroup: 'group-a',
      pathDevice: 'tablet-1',
      headers: { groupId: 'group-a', deviceId: 'user-trust:p1', deviceToken: 'QR12345' }
    })
    expect(result.passed).toBe(false)
  })
})

describe('the group id never reaches a database name unchecked', () => {
  it('refuses a path-traversal group id instead of building a URL from it', async () => {
    const result = await call({
      path: '/app/x/device/tablet-1/credential/issue',
      pathGroup: '../_users',
      pathDevice: 'tablet-1',
      headers: { deviceToken: 'whatever' }
    })
    expect(result.passed).toBe(false)
    expect(result.status).toBe(400)
    expect(PouchDB.opened).toHaveLength(0)
  })

  it('refuses a group id smuggled in a header when the route has none', async () => {
    const result = await call({
      path: '/app/client-media-upload',
      pathGroup: undefined,
      pathDevice: undefined,
      headers: { groupId: '../_users', deviceId: 'x', deviceToken: 'y' }
    })
    expect(result.passed).toBe(false)
    expect(PouchDB.opened).toHaveLength(0)
  })
})

describe('the upload token path', () => {
  it('admits the server-to-server upload token for a listed group without opening a device store', async () => {
    const result = await call({
      path: '/app/group-a/device/tablet-1/credential/issue',
      pathGroup: 'group-a',
      pathDevice: 'tablet-1',
      headers: { authorization: 'the-upload-token' }
    })
    expect(result.passed).toBe(true)
    expect(PouchDB.opened).toHaveLength(0)
  })

  // Audit run-3 #19: the token is site-wide, but only over GROUPS.
  it('refuses the upload token for a name that is not in groups', async () => {
    const result = await call({
      path: '/app/group-unlisted/device/tablet-1/credential/issue',
      pathGroup: 'group-unlisted',
      pathDevice: 'tablet-1',
      headers: { authorization: 'the-upload-token' }
    })
    expect(result.passed).toBe(false)
    expect(result.status).toBe(404)
  })

  it('does not admit a wrong upload token', async () => {
    const result = await call({
      path: '/app/group-a/device/tablet-1/credential/issue',
      pathGroup: 'group-a',
      pathDevice: 'tablet-1',
      headers: { authorization: 'not-it' }
    })
    expect(result.passed).toBe(false)
  })
})

describe('it does not log the secret it is checking', () => {
  it('has no console logging of the device token', () => {
    const source = require('fs').readFileSync(
      require.resolve('../middleware/has-device-token-or-has-upload-token.js'), 'utf8')
    const lines = source.split(/\r?\n/).filter(l => !l.trim().startsWith('//'))
    const logged = lines.filter(l => /console\.log|log\.info/.test(l) && /deviceToken|req\.headers/.test(l))
    expect(logged).toEqual([])
  })
})
