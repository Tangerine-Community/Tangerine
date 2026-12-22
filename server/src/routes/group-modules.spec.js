/**
 * The per-group module route, over real HTTP (supertest) with the real gates; the group database is
 * faked at the PouchDB boundary and the manifests are the real ones (csv, roster).
 * Pins the gate, the admit path (registry marker, restartRequired), idempotency, and refusal of manifest-less modules.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
// Mock create-group-database: the real one PUTs `_security` via axios against the unset
// `T_COUCHDB_ENDPOINT`, and the enable route would answer 500.
jest.mock('../create-group-database.js', () => jest.fn(async () => ({ ok: true })))

const stores = {}
const docsOf = (name) => (stores[name] = stores[name] || new Map())

jest.mock('pouchdb', () => {
  function PouchDB (url) {
    const name = String(url).split('/').filter(Boolean).pop()
    const docs = docsOf(name)
    const fail = (status, message) => Object.assign(new Error(message), { status, name: message })
    return {
      dbName: name,
      get: async (id) => { if (!docs.has(id)) { throw fail(404, 'not_found') } return { ...docs.get(id) } },
      put: async (doc) => {
        const rev = `${parseInt((doc._rev || '0-x').split('-')[0], 10) + 1}-b`
        docs.set(doc._id, { ...doc, _rev: rev })
        return { ok: true, id: doc._id, rev }
      },
      post: async (doc) => { docs.set(doc._id || String(docs.size), doc); return { ok: true } },
      query: async () => ({ rows: [] })
    }
  }
  // - `src/db.js:3` is `PouchDB.defaults(...)` at module scope. Without this the mock is a bare
  // function, `db.js` throws "PouchDB.defaults is not a function" the moment any module requires it,
  // and because the enable route has no try/catch that surfaces as a bare 500 with no clue in it.
  PouchDB.defaults = () => PouchDB
  // Same class of gap: access-user-ids/paged-find.js registers a plugin at module scope.
  PouchDB.plugin = () => PouchDB
  return PouchDB
})

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { belongsToGroup } = require('../middleware/permitted.js')

const GROUP = 'group-sunrise'
const OTHER = 'group-harbour'

const app = express()
app.use(cookieParser())
app.use(express.json())
// Membership gates the router; the admin permission is enforced per-verb inside it (matches express-app).
app.use('/api/:groupId/modules', isAuthenticated, belongsToGroup, require('./group-modules.js'))

const tokenFor = (groups) => createLoginJWT({
  username: 'analyst',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions }))
  }
})
const ADMIN = tokenFor({ [GROUP]: ['can_administer_modules'] })
const READER = tokenFor({ [GROUP]: [] })
const STRANGER = tokenFor({ [OTHER]: ['can_administer_modules'] })

const as = (token, method, url) => {
  const req = request(app)[method](url)
  return token ? req.set('Authorization', token) : req
}

const seedGroup = (id) => docsOf('groups').set(id, { _id: id, _rev: '1-a', roles: [
  { role: 'Admin', permissions: ['can_access_data'] },
  { role: 'Member', permissions: [] }
] })
const rolesOf = (id) => docsOf('groups').get(id).roles

beforeEach(() => {
  for (const k of Object.keys(stores)) delete stores[k]
  seedGroup(GROUP)
  seedGroup(OTHER)
})

describe('POST /api/:groupId/modules/:moduleId/enable', () => {

  it('refuses a member without can_administer_modules', async () => {
    await as(READER, 'post', `/api/${GROUP}/modules/csv/enable`).expect(403)
    await as(READER, 'delete', `/api/${GROUP}/modules/csv`).expect(403)
  })

  it('lets an ordinary member GET the menu-building list (admit): membership, not admin, gates the read', async () => {
    // The Data/Configure menus call this GET for EVERY member; gating it on can_administer_modules would
    // silently hide module menus from the users the feature exists for.
    await as(READER, 'get', `/api/${GROUP}/modules`).expect(200)
  })

  it('refuses a stranger to the group', async () => {
    await as(STRANGER, 'post', `/api/${GROUP}/modules/csv/enable`).expect(403)
    await as(STRANGER, 'get', `/api/${GROUP}/modules`).expect(403)
  })

  it('enables a real hooks module and writes the registry marker (no restart)', async () => {
    const res = await as(ADMIN, 'post', `/api/${GROUP}/modules/xlsform/enable`).expect(200)
    expect(res.body.status).toBe('enabled')
    expect(res.body.restartRequired).toBe(false)
    expect(docsOf(GROUP).get('module-registry').modules.map(m => m.id)).toEqual(['xlsform'])
  })

  it('roster enables without a restart (its routes are mounted at boot)', async () => {
    const res = await as(ADMIN, 'post', `/api/${GROUP}/modules/roster/enable`).expect(200)
    expect(res.body.restartRequired).toBe(false)
  })

  it('is idempotent over HTTP: a second enable is a no-op', async () => {
    await as(ADMIN, 'post', `/api/${GROUP}/modules/xlsform/enable`).expect(200)
    const res = await as(ADMIN, 'post', `/api/${GROUP}/modules/xlsform/enable`).expect(200)
    expect(res.body.status).toBe('already-enabled')
  })

  it('refuses a module with no manifest', async () => {
    const res = await as(ADMIN, 'post', `/api/${GROUP}/modules/logstash/enable`).expect(400)
    expect(res.body.code).toBe('UNKNOWN_MODULE')
  })

  it('lists enabled modules as full manifests (id + sections), not bare registry rows', async () => {
    await as(ADMIN, 'post', `/api/${GROUP}/modules/xlsform/enable`).expect(200)
    const res = await as(ADMIN, 'get', `/api/${GROUP}/modules`).expect(200)
    expect(res.body.map(m => m.id)).toEqual(['xlsform']) // T_MODULES empty in tests -> registry only
    expect(res.body[0].type).toBe('system') // full manifest, so the editor can read `sections`
  })

  it('disable clears the registry marker', async () => {
    await as(ADMIN, 'post', `/api/${GROUP}/modules/xlsform/enable`).expect(200)
    const res = await as(ADMIN, 'delete', `/api/${GROUP}/modules/xlsform`).expect(200)
    expect(res.body.status).toBe('disabled')
    const list = await as(ADMIN, 'get', `/api/${GROUP}/modules`).expect(200)
    expect(list.body).toEqual([])
  })

  it('disable refuses an unsafe module name', async () => {
    const res = await as(ADMIN, 'delete', `/api/${GROUP}/modules/..%2F..%2F_users`).expect(400)
    expect(res.body.code).toBe('UNSAFE_NAME')
  })
})

// Owner 2026-11-24: a module's permissions reach a group's Admin when the module is enabled for that
// group, and the role editor lists only the permissions of the modules the group runs.
describe('module permissions follow per-group enablement', () => {
  it('ADMIT: enabling xlsform gives this group Admin can_import_export_forms, and nothing else', async () => {
    await as(ADMIN, 'post', `/api/${GROUP}/modules/xlsform/enable`).expect(200)
    expect(rolesOf(GROUP)).toEqual([
      { role: 'Admin', permissions: ['can_access_data', 'can_import_export_forms'] },
      { role: 'Member', permissions: [] }
    ])
    expect(rolesOf(OTHER)[0].permissions).toEqual(['can_access_data'])
  })

  it('the role editor list holds the platform permissions and only the enabled modules ones', async () => {
    const before = (await as(READER, 'get', `/api/${GROUP}/modules/permissions`).expect(200)).body.groupPermissions
    expect(before).toEqual(expect.arrayContaining(['can_access_data', 'can_manage_group_roles']))
    expect(before).not.toContain('can_import_export_forms')
    expect(before).not.toContain('can_view_shared_forms')
    await as(ADMIN, 'post', `/api/${GROUP}/modules/xlsform/enable`).expect(200)
    const after = (await as(READER, 'get', `/api/${GROUP}/modules/permissions`).expect(200)).body.groupPermissions
    expect(after).toContain('can_import_export_forms')
    expect(after).not.toContain('can_view_shared_forms')
  })

  it('refuses the permission list to a stranger to the group', async () => {
    await as(STRANGER, 'get', `/api/${GROUP}/modules/permissions`).expect(403)
  })
})

// The effective set with an instance-wide module (T_MODULES), which the suite above runs without.
// A fresh copy of the route, built while T_MODULES names csv, so its module list includes it.
describe('GET /api/:groupId/modules with T_MODULES set', () => {
  let instanceApp
  beforeAll(() => {
    const saved = process.env.T_MODULES
    process.env.T_MODULES = "['xlsform']"
    jest.isolateModules(() => {
      instanceApp = express()
      instanceApp.use(cookieParser())
      instanceApp.use(express.json())
      instanceApp.use('/api/:groupId/modules', require('../middleware/is-authenticated.js'),
        require('../middleware/permitted.js').belongsToGroup, require('./group-modules.js'))
    })
    if (saved === undefined) delete process.env.T_MODULES; else process.env.T_MODULES = saved
  })
  const get = (token) => request(instanceApp).get(`/api/${GROUP}/modules`).set('Authorization', token)
  const del = (token, id) => request(instanceApp).delete(`/api/${GROUP}/modules/${id}`).set('Authorization', token)

  it('lists an instance-wide module for a group with no registry doc', async () => {
    expect((await get(READER).expect(200)).body.map(m => m.id)).toEqual(['xlsform'])
  })

  it('a group opt-out hides an instance-wide module, for that group only', async () => {
    await del(ADMIN, 'xlsform').expect(200)
    expect((await get(READER).expect(200)).body).toEqual([])
    const otherReader = tokenFor({ [OTHER]: [] })
    const other = await request(instanceApp).get(`/api/${OTHER}/modules`).set('Authorization', otherReader).expect(200)
    expect(other.body.map(m => m.id)).toEqual(['xlsform'])
  })
})

describe('system modules are locked per group', () => {
  afterEach(() => { delete process.env.T_INTEGRATION_CONTAINER })

  it('refuses enabling csv and leaves the registry untouched', async () => {
    const res = await as(ADMIN, 'post', `/api/${GROUP}/modules/csv/enable`).expect(409)
    expect(res.body.code).toBe('SYSTEM_MODULE')
    expect(docsOf(GROUP).has('module-registry')).toBe(false)
  })

  it('refuses disabling csv', async () => {
    const res = await as(ADMIN, 'delete', `/api/${GROUP}/modules/csv`).expect(409)
    expect(res.body.code).toBe('SYSTEM_MODULE')
  })

  it('refuses integration while T_INTEGRATION_CONTAINER is not true', async () => {
    const res = await as(ADMIN, 'post', `/api/${GROUP}/modules/integration/enable`).expect(409)
    expect(res.body.code).toBe('NEEDS_SERVER_SETUP')
  })

  it('ADMIT: integration enables per group once T_INTEGRATION_CONTAINER is true', async () => {
    process.env.T_INTEGRATION_CONTAINER = 'true'
    const res = await as(ADMIN, 'post', `/api/${GROUP}/modules/integration/enable`)
    expect(res.status).toBe(200)
    expect(docsOf(GROUP).get('module-registry').modules.map(m => m.id)).toEqual(['integration'])
  })

  it('ADMIT: integration can still be disabled while T_INTEGRATION_CONTAINER is off', async () => {
    await as(ADMIN, 'delete', `/api/${GROUP}/modules/integration`).expect(200)
  })

  it('ADMIT: a group module still enables', async () => {
    await as(ADMIN, 'post', `/api/${GROUP}/modules/xlsform/enable`).expect(200)
  })
})

describe('disabling a module takes back its permissions', () => {
  const seedGroupDoc = (id) => docsOf('groups').set(id, {
    _id: id,
    _rev: '1-a',
    roles: [
      { role: 'Admin', permissions: ['can_manage_forms', 'can_import_export_forms'] },
      { role: 'Editor', permissions: ['can_import_export_forms'] }
    ]
  })

  it('removes the module permissions from every role in that group, and keeps the rest', async () => {
    seedGroupDoc(GROUP)
    await as(ADMIN, 'delete', `/api/${GROUP}/modules/xlsform`).expect(200)
    expect(docsOf('groups').get(GROUP).roles.map(r => r.permissions)).toEqual([['can_manage_forms'], []])
  })

  it('leaves another group untouched', async () => {
    seedGroupDoc(GROUP)
    seedGroupDoc(OTHER)
    await as(ADMIN, 'delete', `/api/${GROUP}/modules/xlsform`).expect(200)
    expect(docsOf('groups').get(OTHER).roles[1].permissions).toEqual(['can_import_export_forms'])
  })

  it('ADMIT: disabling still succeeds when the group has no group document', async () => {
    docsOf('groups').delete(GROUP)
    await as(ADMIN, 'delete', `/api/${GROUP}/modules/xlsform`).expect(200)
  })
})
