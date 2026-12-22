/**
 * Location list create and update over HTTP with the real gates; all three handlers use `containedPath` from util/safe-names.js.
 * Admit cases come first, then roles, the group segment and body ids. The fake filesystem is POSIX-keyed and fails ENOENT on a missing directory.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const nodePath = require('path')
const files = new Map()
const dirs = new Set()
const norm = (p) => String(p).replace(/\\/g, '/').replace(/\/+$/, '')
const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' })

jest.mock('fs', () => ({
  existsSync: (p) => files.has(norm(p)) || dirs.has(norm(p)),
  writeFile: (p, data, cb) => {
    if (!dirs.has(nodePath.posix.dirname(norm(p)))) return cb(enoent(p))
    files.set(norm(p), data)
    cb(null)
  },
  mkdir: (p, cb) => { dirs.add(norm(p)); cb && cb(null) }
}))

const fs = require('fs')
const path = require('path')
const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { permitOnGroupIf } = require('../middleware/permitted.js')
const { isSafeGroupId } = require('../util/safe-names.js')

const GROUP = 'group-sunrise'
const OTHER = 'group-harbour'
const ROOT = `/tangerine/client/content/groups/${GROUP}`

const app = express()
app.use(cookieParser())
app.use(express.json())
// Verbatim from express-app.js.
app.param('groupId', (req, res, next, value) => isSafeGroupId(value) ? next() : res.status(400).send('Invalid group'))
app.use('/app/:groupId/location-list/create', isAuthenticated, permitOnGroupIf('can_access_configure_location_list'), require('./group-location-list-create.js'))
app.use('/app/:groupId/location-list/update', isAuthenticated, permitOnGroupIf('can_access_configure_location_list'), require('./group-location-list-update.js'))

const tokenFor = (groups) => createLoginJWT({
  username: 'admin',
  permissions: { sitewidePermissions: [], groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions })) }
})
const LOCATION_ADMIN = tokenFor({ [GROUP]: ['can_access_configure_location_list'] })
const MEMBER = tokenFor({ [GROUP]: [] })
const STRANGER = tokenFor({ [OTHER]: ['can_access_configure_location_list'] })
const post = (token, verb, body, group = GROUP) => request(app).post(`/app/${group}/location-list/${verb}`).set('Authorization', token).send(body)
const written = () => [...files.keys()].sort()

beforeEach(() => {
  files.clear()
  dirs.clear()
  dirs.add(ROOT)
  dirs.add(`${ROOT}/locations`)
  dirs.add(`/tangerine/client/content/groups/${OTHER}/locations`)
})

describe('POST /app/:groupId/location-list/create', () => {
  it('a location admin creates a node at locations/<id>.json', async () => {
    const res = await post(LOCATION_ADMIN, 'create', { id: 'D10', name: 'Ten' })
    expect(res.status).toBe(200)
    expect(written()).toEqual([`${ROOT}/locations/D10.json`])
    expect(JSON.parse(files.get(`${ROOT}/locations/D10.json`))).toEqual({ id: 'D10', name: 'Ten' })
  })

  it('creates the locations directory when the group has none yet', async () => {
    dirs.delete(`${ROOT}/locations`)
    const res = await post(LOCATION_ADMIN, 'create', { id: 'D10' })
    expect(res.status).toBe(200)
    expect(written()).toEqual([`${ROOT}/locations/D10.json`])
  })

  it.each([['member without the permission', MEMBER], ['permission held on another group', STRANGER]])('refuses a %s (403)', async (_, token) => {
    expect((await post(token, 'create', { id: 'D10' })).status).toBe(403)
    expect(written()).toEqual([])
  })

  it('refuses a group segment that is not a group id', async () => {
    expect((await post(LOCATION_ADMIN, 'create', { id: 'D10' }, '..%2F..%2Fetc')).status).toBe(400)
    expect(written()).toEqual([])
  })

  it.each([
    ['escapes the group', '../../../../etc/evil'],
    ['walks into a sibling group', `../../${OTHER}/locations/D9`],
    ['holds a NUL (the name is cut short inside the filesystem call)', 'D10\u0000.html'],
    ['is not a string', { toString: 'x' }],
    ['is missing', undefined],
    ['is empty', '']
  ])('refuses an id that %s (400, nothing written)', async (_, id) => {
    expect((await post(LOCATION_ADMIN, 'create', { id, name: 'x' })).status).toBe(400)
    expect(written()).toEqual([])
  })
})

describe('POST /app/:groupId/location-list/update', () => {
  it('a location admin saves a node to locations/<id>.json', async () => {
    const res = await post(LOCATION_ADMIN, 'update', { id: 'D1', label: 'Alpha' })
    expect(res.status).toBe(200)
    expect(written()).toEqual([`${ROOT}/locations/D1.json`])
  })

  it('creates the locations directory when the group has none yet', async () => {
    dirs.delete(`${ROOT}/locations`)
    const res = await post(LOCATION_ADMIN, 'update', { id: 'D1', label: 'Alpha' })
    expect(res.status).toBe(200)
    expect(written()).toEqual([`${ROOT}/locations/D1.json`])
  })

  it('saves the default whole list to location-list.json', async () => {
    const res = await post(LOCATION_ADMIN, 'update', { id: 'location-list.json', locationId: 'location-list.json', locations: {} })
    expect(res.status).toBe(200)
    expect(written()).toEqual([`${ROOT}/location-list.json`])
  })

  it('saves a named whole list to locations/<id>.json', async () => {
    const res = await post(LOCATION_ADMIN, 'update', { id: 'location-list.json', locationId: 'locations/region-2.json' })
    expect(res.status).toBe(200)
    expect(written()).toEqual([`${ROOT}/locations/region-2.json`])
  })

  it.each([['member without the permission', MEMBER], ['permission held on another group', STRANGER]])('refuses a %s (403)', async (_, token) => {
    expect((await post(token, 'update', { id: 'D1' })).status).toBe(403)
    expect(written()).toEqual([])
  })

  it('refuses a group segment that is not a group id', async () => {
    expect((await post(LOCATION_ADMIN, 'update', { id: 'D1' }, '..%2F..%2Fetc')).status).toBe(400)
    expect(written()).toEqual([])
  })

  it.each([
    ['../../../../etc/evil'], [`../../${OTHER}/locations/D9`], ['a/b'], ['D1\u0000'], [{ toString: 'x' }], [undefined], ['']
  ])('refuses node id %j (400, nothing written)', async (id) => {
    expect((await post(LOCATION_ADMIN, 'update', { id, label: 'x' })).status).toBe(400)
    expect(written()).toEqual([])
  })

  it.each([
    ['forms.json'], ['client/app-config.json'], ['form-1/form.html'], ['locations/../forms.json'], ['locations/x.html'],
    [`../${OTHER}/location-list.json`], ['locations/a\u0000.json'], [undefined]
  ])('refuses whole-list locationId %j (400, nothing written)', async (locationId) => {
    expect((await post(LOCATION_ADMIN, 'update', { id: 'location-list.json', locationId })).status).toBe(400)
    expect(written()).toEqual([])
  })
})

describe('both writers use the shared containment rule', () => {
  it.each([['group-location-list-create.js'], ['group-location-list-update.js']])('%s', (file) => {
    const src = jest.requireActual('fs').readFileSync(path.join(__dirname, file), 'utf8')
    expect(src).toMatch(/containedPath\(/)
    expect(src).not.toMatch(/startsWith\(base \+ path\.sep\)/)
  })
})
