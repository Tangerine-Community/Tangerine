/**
 * The group content-file family (location lists and media): six endpoints that write, delete or enumerate under
 * `/tangerine/client/content/groups/<group>/`. The value reaching the filesystem is a body doc id or filename,
 * which no param guard checks. Admit first, then refusals, then traversals; filesystem faked, real gates via supertest.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const nodePath = require('path')

/** Absolute path -> file contents. Directories are the set of paths that hold something. */
const files = new Map()
const dirs = new Set()
const unlinked = []
const execFiled = []

const enoent = (p) => Object.assign(new Error(`ENOENT: ${p}`), { code: 'ENOENT' })

// The handlers run on Linux, where every separator is `/`. Jest runs on the developer's machine,
// where `path.join` hands back backslashes. The fake filesystem is keyed POSIX-style so the two
// agree, exactly as `containedPath` resolves POSIX-style for the same reason.
const norm = (p) => String(p).replace(/\\/g, '/')

jest.mock('fs', () => ({
  existsSync: (p) => files.has(norm(p)) || dirs.has(norm(p)),
  readFileSync: (p) => {
    if (!files.has(norm(p))) { throw enoent(p) }
    return files.get(norm(p))
  },
  writeFile: (p, data, cb) => { files.set(norm(p), data); dirs.add(nodePath.posix.dirname(norm(p))); cb(null) },
  unlink: (p, cb) => {
    if (!files.has(norm(p))) { return cb(enoent(p)) }
    files.delete(norm(p))
    unlinked.push(norm(p))
    cb(null)
  },
  mkdir: (p, cb) => { dirs.add(norm(p)); cb && cb(null) },
  readdir: (p, opts, cb) => {
    const done = typeof opts === 'function' ? opts : cb
    if (!dirs.has(norm(p))) { return done(enoent(p)) }
    const prefix = norm(p).endsWith('/') ? norm(p) : `${norm(p)}/`
    const names = [...files.keys()]
      .filter(f => f.startsWith(prefix) && !f.slice(prefix.length).includes('/'))
      .map(f => f.slice(prefix.length))
    done(null, names.map(name => ({ name, isDirectory: () => false, isFile: () => true })))
  },
  stat: (p, cb) => {
    if (!files.has(norm(p))) { return cb(enoent(p)) }
    cb(null, { size: Buffer.byteLength(files.get(norm(p))), isDirectory: () => false })
  }
}))

// media-delete used to shell out to `rm`. Recorded rather than run, so that the pre-fix handler is
// observable from a test instead of removing something on the machine running jest.
jest.mock('child_process', () => ({
  execFile: (cmd, args, cb) => { execFiled.push([cmd, args]); cb(null, { stdout: '', stderr: '' }) }
}))

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { permitOnGroupIf, belongsToGroup } = require('../middleware/permitted.js')
const { isSafeGroupId } = require('../util/safe-names.js')

const GROUP = 'group-sunrise'
const OTHER = 'group-harbour'
const ROOT = `/tangerine/client/content/groups/${GROUP}`

const app = express()
app.use(cookieParser())
app.use(express.json())
// Verbatim from express-app.js: the group param guard, then the same gates in the same order.
const validateGroupParam = (req, res, next, value) =>
  isSafeGroupId(value) ? next() : res.status(400).send('Invalid group')
app.param('group', validateGroupParam)
app.param('groupId', validateGroupParam)
app.use('/app/:groupId/location-lists/read', isAuthenticated, belongsToGroup, require('./group-location-lists-read.js'))
app.use('/app/:groupId/location-list/delete', isAuthenticated, permitOnGroupIf('can_access_configure_location_list'), require('./group-location-list-delete.js'))
app.use('/app/:group/media-list', isAuthenticated, permitOnGroupIf('can_access_media'), require('./group-media-list.js'))
app.use('/app/:group/media-delete', isAuthenticated, permitOnGroupIf('can_manage_media'), require('./group-media-delete.js'))

const tokenFor = (groups) => createLoginJWT({
  username: 'admin',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions }))
  }
})

const LOCATION_ADMIN = tokenFor({ [GROUP]: ['can_access_configure_location_list'] })
const MEDIA_READER = tokenFor({ [GROUP]: ['can_access_media'] })
const MEDIA_ADMIN = tokenFor({ [GROUP]: ['can_manage_media'] })
const MEMBER = tokenFor({ [GROUP]: [] })
const STRANGER = tokenFor({
  [OTHER]: ['can_access_configure_location_list', 'can_access_media', 'can_manage_media']
})

const as = (token, method, url) => request(app)[method](url).set('Authorization', token)

const DEFAULT_LIST = JSON.stringify({
  id: 'location-list',
  name: 'Default Location List',
  locationsLevels: ['region', 'school'],
  locations: { R1: { label: 'Region One', children: {} } }
})

beforeEach(() => {
  files.clear()
  dirs.clear()
  unlinked.length = 0
  execFiled.length = 0
  dirs.add(ROOT)
  dirs.add(`${ROOT}/locations`)
  dirs.add(`${ROOT}/media`)
  files.set(`${ROOT}/location-list.json`, DEFAULT_LIST)
  files.set(`${ROOT}/locations/D9.json`, JSON.stringify({
    id: 'D9', name: 'District Nine', locationsLevels: ['district'], locations: {}
  }))
  files.set(`${ROOT}/media/photo.png`, 'x'.repeat(2048))
  files.set(`${ROOT}/media/clip.mp4`, 'y'.repeat(4096))
})

describe('POST /app/:groupId/location-list/delete', () => {
  // The admit case first. A control that crashes passes every refusal test ever written.
  it('deletes a named location list and answers once', async () => {
    const res = await as(LOCATION_ADMIN, 'post', `/app/${GROUP}/location-list/delete`).send({ id: 'D9' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'ok' })
    expect(unlinked).toEqual([`${ROOT}/locations/D9.json`])
    expect(files.has(`${ROOT}/locations/D9.json`)).toBe(false)
  })

  it('clears rather than removes the default list', async () => {
    const res = await as(LOCATION_ADMIN, 'post', `/app/${GROUP}/location-list/delete`)
      .send({ id: 'location-list' })
    expect(res.status).toBe(200)
    expect(unlinked).toEqual([])
    expect(JSON.parse(files.get(`${ROOT}/location-list.json`))).toEqual({
      id: 'location-list',
      name: 'Default Location List',
      locationsLevels: [],
      locations: {},
      metadata: {}
    })
  })

  it('refuses a caller without can_access_configure_location_list', async () => {
    const res = await as(MEMBER, 'post', `/app/${GROUP}/location-list/delete`).send({ id: 'D9' })
    expect(res.status).toBe(403)
    expect(files.has(`${ROOT}/locations/D9.json`)).toBe(true)
  })

  it('refuses the permission held on another group', async () => {
    const res = await as(STRANGER, 'post', `/app/${GROUP}/location-list/delete`).send({ id: 'D9' })
    expect(res.status).toBe(403)
    expect(files.has(`${ROOT}/locations/D9.json`)).toBe(true)
  })

  // The defect this suite was written for. `create` and `update` both refuse this; `delete` did not.
  it('refuses a body id that escapes the locations directory', async () => {
    const res = await as(LOCATION_ADMIN, 'post', `/app/${GROUP}/location-list/delete`)
      .send({ id: '../../../../etc/tangerine-config' })
    expect(res.status).toBe(400)
    expect(unlinked).toEqual([])
  })

  it('refuses an id that walks into a sibling group', async () => {
    files.set(`/tangerine/client/content/groups/${OTHER}/locations/D9.json`, '{}')
    const res = await as(LOCATION_ADMIN, 'post', `/app/${GROUP}/location-list/delete`)
      .send({ id: `../../${OTHER}/locations/D9` })
    expect(res.status).toBe(400)
    expect(files.has(`/tangerine/client/content/groups/${OTHER}/locations/D9.json`)).toBe(true)
  })

  it('refuses an id that is not a string', async () => {
    const res = await as(LOCATION_ADMIN, 'post', `/app/${GROUP}/location-list/delete`)
      .send({ id: { toString: 'nope' } })
    expect(res.status).toBe(400)
    expect(unlinked).toEqual([])
  })

  // Deleting something already gone answered 500 AND THEN 200 — two writes to one response.
  it('is idempotent on a list that is already gone', async () => {
    const res = await as(LOCATION_ADMIN, 'post', `/app/${GROUP}/location-list/delete`)
      .send({ id: 'never-existed' })
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ status: 'ok' })
  })

  it('refuses a group segment that is not a group id', async () => {
    const res = await as(LOCATION_ADMIN, 'post', '/app/..%2F..%2Fetc/location-list/delete')
      .send({ id: 'D9' })
    expect(res.status).toBe(400)
  })
})

describe('GET /app/:groupId/location-lists/read', () => {
  it('returns the default list and every list in locations/', async () => {
    const res = await as(MEMBER, 'get', `/app/${GROUP}/location-lists/read`)
    expect(res.status).toBe(200)
    expect(res.body.map(list => list.id).sort()).toEqual(['D9', 'location-list'])
    expect(res.body.find(list => list.id === 'location-list').path).toBe('location-list.json')
    expect(res.body.find(list => list.id === 'D9').path).toBe('locations/D9.json')
  })

  it('skips a JSON file in locations/ that is not a location list', async () => {
    files.set(`${ROOT}/locations/notes.json`, JSON.stringify({ id: 'notes', hello: 'world' }))
    const res = await as(MEMBER, 'get', `/app/${GROUP}/location-lists/read`)
    expect(res.body.map(list => list.id).sort()).toEqual(['D9', 'location-list'])
  })

  it('refuses a caller who is not in the group', async () => {
    const res = await as(STRANGER, 'get', `/app/${GROUP}/location-lists/read`)
    expect(res.status).toBe(403)
  })
})

describe('GET /app/:group/media-list', () => {
  it('lists the group media directory with sizes', async () => {
    const res = await as(MEDIA_READER, 'get', `/app/${GROUP}/media-list`)
    expect(res.status).toBe(200)
    expect(res.body.map(file => file.path).sort()).toEqual(['./assets/media/clip.mp4', './assets/media/photo.png'])
    expect(res.body.find(file => file.path === './assets/media/photo.png').size).toBe('2 KB')
  })

  it('answers with an empty list when the group has no media directory yet', async () => {
    dirs.delete(`${ROOT}/media`)
    files.delete(`${ROOT}/media/photo.png`)
    files.delete(`${ROOT}/media/clip.mp4`)
    const res = await as(MEDIA_READER, 'get', `/app/${GROUP}/media-list`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual([])
    expect(dirs.has(`${ROOT}/media`)).toBe(true)
  })

  it('refuses a caller without can_access_media', async () => {
    expect((await as(MEMBER, 'get', `/app/${GROUP}/media-list`)).status).toBe(403)
  })

  it('refuses the permission held on another group', async () => {
    expect((await as(STRANGER, 'get', `/app/${GROUP}/media-list`)).status).toBe(403)
  })
})

describe('POST /app/:group/media-delete', () => {
  it('deletes the named media files', async () => {
    const res = await as(MEDIA_ADMIN, 'post', `/app/${GROUP}/media-delete`)
      .send({ paths: ['./assets/media/photo.png'] })
    expect(res.status).toBe(200)
    expect(files.has(`${ROOT}/media/photo.png`)).toBe(false)
    expect(files.has(`${ROOT}/media/clip.mp4`)).toBe(true)
  })

  it('refuses a caller without can_manage_media', async () => {
    const res = await as(MEDIA_READER, 'post', `/app/${GROUP}/media-delete`)
      .send({ paths: ['./assets/media/photo.png'] })
    expect(res.status).toBe(403)
    expect(files.has(`${ROOT}/media/photo.png`)).toBe(true)
  })

  it('refuses the permission held on another group', async () => {
    const res = await as(STRANGER, 'post', `/app/${GROUP}/media-delete`)
      .send({ paths: ['./assets/media/photo.png'] })
    expect(res.status).toBe(403)
    expect(files.has(`${ROOT}/media/photo.png`)).toBe(true)
  })

  it('refuses a path that escapes the media directory', async () => {
    const res = await as(MEDIA_ADMIN, 'post', `/app/${GROUP}/media-delete`)
      .send({ paths: ['./assets/media/../../../../etc/tangerine-config'] })
    expect(res.status).toBe(400)
    expect(unlinked).toEqual([])
    expect(execFiled).toEqual([])
  })

  // `sanitize('..')` is the empty string, which collapses the path onto the media directory itself.
  it('refuses a path that names the media directory', async () => {
    const res = await as(MEDIA_ADMIN, 'post', `/app/${GROUP}/media-delete`).send({ paths: ['./assets/media/..'] })
    expect(res.status).toBe(400)
    expect(unlinked).toEqual([])
    expect(execFiled).toEqual([])
  })

  it('refuses a path into a sibling group', async () => {
    files.set(`/tangerine/client/content/groups/${OTHER}/media/photo.png`, 'z')
    const res = await as(MEDIA_ADMIN, 'post', `/app/${GROUP}/media-delete`)
      .send({ paths: [`./assets/media/../../${OTHER}/media/photo.png`] })
    expect(res.status).toBe(400)
    expect(files.has(`/tangerine/client/content/groups/${OTHER}/media/photo.png`)).toBe(true)
  })

  // Express 5 leaves req.body undefined on a bodyless request, where Express 4 left `{}`.
  it('refuses a request with no body', async () => {
    const res = await as(MEDIA_ADMIN, 'post', `/app/${GROUP}/media-delete`)
    expect(res.status).toBe(400)
  })

  it('refuses a paths value that is not an array of strings', async () => {
    expect((await as(MEDIA_ADMIN, 'post', `/app/${GROUP}/media-delete`).send({ paths: 'photo.png' })).status).toBe(400)
    expect((await as(MEDIA_ADMIN, 'post', `/app/${GROUP}/media-delete`).send({ paths: [42] })).status).toBe(400)
  })

  it('is idempotent on a file that is already gone', async () => {
    const res = await as(MEDIA_ADMIN, 'post', `/app/${GROUP}/media-delete`)
      .send({ paths: ['./assets/media/never-existed.png'] })
    expect(res.status).toBe(200)
  })

  it('does not launch a subprocess to remove a file', async () => {
    await as(MEDIA_ADMIN, 'post', `/app/${GROUP}/media-delete`).send({ paths: ['./assets/media/photo.png'] })
    expect(execFiled).toEqual([])
  })
})
