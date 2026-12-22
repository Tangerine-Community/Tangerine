/**
 * Site-wide module enable route. Real HTTP through supertest with the real site gate mounted; the
 * group list and the per-group databases are faked. Proves the gate refuses a non site-admin, and that
 * an admit enables the module for every group and aggregates restartRequired.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
// - MOCK create-group-database: the real one PUTs `_security` via axios against `T_COUCHDB_ENDPOINT`
// (unset off the rig), throws `ERR_INVALID_URL`, and the enable route answers 500.
jest.mock('../create-group-database.js', () => jest.fn(async () => ({ ok: true })))
jest.mock('../groups-list.js', () => async () => ['group-a', 'group-b'])

const stores = {}
const docsOf = (name) => (stores[name] = stores[name] || new Map())

jest.mock('pouchdb', () => {
  function PouchDB (url) {
    const name = String(url).split('/').filter(Boolean).pop()
    const docs = docsOf(name)
    const fail = (status, message) => Object.assign(new Error(message), { status, name: message })
    return {
      get: async (id) => { if (!docs.has(id)) { throw fail(404, 'not_found') } return { ...docs.get(id) } },
      put: async (doc) => { docs.set(doc._id, { ...doc, _rev: '1-b' }); return { ok: true } },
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
const { permit } = require('../middleware/permitted.js')

const app = express()
app.use(cookieParser())
app.use(express.json())
app.post('/api/modules/:moduleId/enable-all', isAuthenticated, permit(['can_administer_modules']), require('./site-modules.js').enableAll)
app.post('/api/modules/:moduleId/disable-all', isAuthenticated, permit(['can_administer_modules']), require('./site-modules.js').disableAll)

const ADMIN = createLoginJWT({ username: 'root', permissions: { sitewidePermissions: ['can_administer_modules'], groupPermissions: [] } })
const ANALYST = createLoginJWT({ username: 'a', permissions: { sitewidePermissions: [], groupPermissions: [] } })
const as = (token, method, url) => request(app)[method](url).set('Authorization', token)

beforeEach(() => {
  for (const k of Object.keys(stores)) delete stores[k]
  for (const id of ['group-a', 'group-b']) {
    docsOf('groups').set(id, { _id: id, _rev: '1-a', roles: [{ role: 'Admin', permissions: [] }, { role: 'Member', permissions: [] }] })
  }
})

describe('POST /api/modules/:moduleId/enable-all', () => {

  it('refuses a caller without the site permission', async () => {
    await as(ANALYST, 'post', '/api/modules/xlsform/enable-all').expect(403)
  })

  it('enables the module for every group', async () => {
    const res = await as(ADMIN, 'post', '/api/modules/form-sharing/enable-all').expect(200)
    expect(res.body.results.map(r => r.groupId)).toEqual(['group-a', 'group-b'])
    expect(res.body.results.every(r => r.status === 'enabled')).toBe(true)
    expect(res.body.restartRequired).toBe(false)
    expect(docsOf('group-a').get('module-registry').modules.map(m => m.id)).toEqual(['form-sharing'])
  })

  it('ADMIT: gives every group Admin the module permissions, and no other role', async () => {
    await as(ADMIN, 'post', '/api/modules/xlsform/enable-all').expect(200)
    for (const id of ['group-a', 'group-b']) {
      expect(docsOf('groups').get(id).roles).toEqual([
        { role: 'Admin', permissions: ['can_import_export_forms'] },
        { role: 'Member', permissions: [] }
      ])
    }
  })

  it('roster enable-all reports no restart', async () => {
    const res = await as(ADMIN, 'post', '/api/modules/roster/enable-all').expect(200)
    expect(res.body.restartRequired).toBe(false)
  })

  it('refuses a module with no manifest', async () => {
    await as(ADMIN, 'post', '/api/modules/logstash/enable-all').expect(400)
  })
})

const DEFAULTS = '_local/site-module-defaults'

describe('site defaults', () => {
  it('enable-all saves the module as a site default and adds no other doc to the groups database', async () => {
    const before = [...docsOf('groups').keys()]
    await as(ADMIN, 'post', '/api/modules/xlsform/enable-all').expect(200)
    expect(docsOf('groups').get(DEFAULTS).modules).toEqual(['xlsform'])
    expect([...docsOf('groups').keys()].filter(id => !before.includes(id))).toEqual([DEFAULTS])
  })

  it('enable-all refuses a system module and writes no default', async () => {
    const res = await as(ADMIN, 'post', '/api/modules/csv/enable-all').expect(409)
    expect(res.body.code).toBe('SYSTEM_MODULE')
    expect(docsOf('groups').has(DEFAULTS)).toBe(false)
    expect(docsOf('group-a').has('module-registry')).toBe(false)
  })
})

describe('POST /api/modules/:moduleId/disable-all', () => {
  it('refuses a caller without the site permission', async () => {
    await as(ANALYST, 'post', '/api/modules/xlsform/disable-all').expect(403)
  })

  it('ADMIT: disables the module in every group and clears the site default', async () => {
    await as(ADMIN, 'post', '/api/modules/xlsform/enable-all').expect(200)
    const res = await as(ADMIN, 'post', '/api/modules/xlsform/disable-all').expect(200)
    expect(res.body.results).toEqual([
      { groupId: 'group-a', status: 'disabled' },
      { groupId: 'group-b', status: 'disabled' }
    ])
    expect(docsOf('groups').get(DEFAULTS).modules).toEqual([])
    for (const id of ['group-a', 'group-b']) {
      expect(docsOf(id).get('module-registry').modules.map(m => m.id)).not.toContain('xlsform')
    }
  })

  it('refuses a system module', async () => {
    const res = await as(ADMIN, 'post', '/api/modules/integration/disable-all').expect(409)
    expect(res.body.code).toBe('SYSTEM_MODULE')
  })

  it('refuses an unsafe or unknown module', async () => {
    await as(ADMIN, 'post', '/api/modules/logstash/disable-all').expect(400)
  })
})

describe('disable-all on a module in T_MODULES', () => {
  let instanceApp
  beforeAll(() => {
    const saved = process.env.T_MODULES
    process.env.T_MODULES = "['xlsform']"
    jest.isolateModules(() => {
      instanceApp = express()
      instanceApp.use(express.json())
      instanceApp.post('/api/modules/:moduleId/disable-all', require('../middleware/is-authenticated.js'),
        require('../middleware/permitted.js').permit(['can_administer_modules']), require('./site-modules.js').disableAll)
    })
    if (saved === undefined) delete process.env.T_MODULES; else process.env.T_MODULES = saved
  })

  it('opts every group out, so the instance-wide module is really off for each', async () => {
    const res = await request(instanceApp).post('/api/modules/xlsform/disable-all').set('Authorization', ADMIN).expect(200)
    expect(res.body.results.map(r => r.status)).toEqual(['disabled', 'disabled'])
    const { effectiveModuleIds } = require('../modules/module-registry.js')
    for (const id of ['group-a', 'group-b']) {
      expect(effectiveModuleIds(['xlsform'], docsOf(id).get('module-registry'))).not.toContain('xlsform')
    }
  })
})

describe('disable-all takes back the module permissions', () => {
  it('removes them from every role in every group', async () => {
    for (const id of ['group-a', 'group-b']) {
      docsOf('groups').set(id, {
        _id: id,
        roles: [
          { role: 'Admin', permissions: ['can_manage_forms', 'can_import_export_forms'] },
          { role: 'Editor', permissions: ['can_import_export_forms'] }
        ]
      })
    }
    await as(ADMIN, 'post', '/api/modules/xlsform/disable-all').expect(200)
    for (const id of ['group-a', 'group-b']) {
      expect(docsOf('groups').get(id).roles.map(r => r.permissions)).toEqual([['can_manage_forms'], []])
    }
  })
})
