/**
 * `couchUrl` is the one builder for a CouchDB URL: it joins the endpoint and path with exactly one
 * slash whether or not the endpoint ends in one.
 */
const fs = require('fs')
const path = require('path')

const saved = process.env.T_COUCHDB_ENDPOINT
afterEach(() => { if (saved === undefined) delete process.env.T_COUCHDB_ENDPOINT; else process.env.T_COUCHDB_ENDPOINT = saved })
const couchUrl = (p) => require('./couch-url.js').couchUrl(p)

describe('couchUrl', () => {
  it.each([
    ['http://admin:pw@couch:5984/', 'group-1-devices'],
    ['http://admin:pw@couch:5984', 'group-1-devices'],
    ['http://admin:pw@couch:5984/', '/group-1-devices'],
    ['http://admin:pw@couch:5984', '/group-1-devices']
  ])('endpoint %s + %s has exactly one slash', (endpoint, p) => {
    process.env.T_COUCHDB_ENDPOINT = endpoint
    expect(couchUrl(p)).toBe('http://admin:pw@couch:5984/group-1-devices')
  })

  it('keeps the rest of the path as given', () => {
    process.env.T_COUCHDB_ENDPOINT = 'http://couch:5984/'
    expect(couchUrl('g/_design/v/_view/v?a=1')).toBe('http://couch:5984/g/_design/v/_view/v?a=1')
  })

  it('reads the endpoint at call time, not at require time', () => {
    process.env.T_COUCHDB_ENDPOINT = 'http://one/'
    expect(couchUrl('x')).toBe('http://one/x')
    process.env.T_COUCHDB_ENDPOINT = 'http://two/'
    expect(couchUrl('x')).toBe('http://two/x')
  })
})

const SRC = path.join(__dirname, '..')
const FILES = [
  'create-group-database.js', 'create-sitewide-database.js',
  'middleware/has-device-not-locked.js', 'middleware/has-device-token-or-has-upload-token.js',
  'modules/sync/index.js',
  'routes/device-credential-issue.js', 'routes/device-lock.js', 'routes/device-password-reset.js',
  'routes/group-accounts.js', 'routes/group-csv-headers.js',
  'routes/group-csv-templates-create.js', 'routes/group-csv-templates-delete.js', 'routes/group-csv-templates-list.js',
  'routes/group-csv-templates-read.js', 'routes/group-csv-templates-update.js',
  'routes/group-modules.js', 'routes/group-sync-manifest.js', 'routes/improved-devices.js', 'routes/site-modules.js'
]

describe.each(FILES)('%s', (file) => {
  it('builds CouchDB URLs with couchUrl, none by hand', () => {
    // Comment lines are left alone: several modules carry old code in comments.
    const code = fs.readFileSync(path.join(SRC, file), 'utf8').split('\n').filter(l => !/^\s*(\/\/|\*)/.test(l)).join('\n')
    expect(code).toMatch(/couchUrl\(/)
    expect(code).not.toMatch(/\$\{process\.env\.T_COUCHDB_ENDPOINT\}/)
  })
})

// Through a real caller: the devices database of a group, one slash.
describe('a real caller', () => {
  it('device-lock reads <endpoint>/<group>-devices with one slash', async () => {
    const urls = []
    let getLockState
    jest.isolateModules(() => {
      jest.doMock('pouchdb', () => function (url) { urls.push(url); return { get: async () => ({ locked: false }) } })
      jest.doMock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
      getLockState = require('../routes/device-lock.js').getLockState
    })
    process.env.T_COUCHDB_ENDPOINT = 'http://admin:pw@couch:5984/'
    let sent
    await getLockState({ params: { groupId: 'group-1', deviceId: 'd1' } }, { send (b) { sent = b }, status () { return this } })
    expect(sent).toEqual({ locked: false })
    expect(urls).toEqual(['http://admin:pw@couch:5984/group-1-devices'])
  })
})
