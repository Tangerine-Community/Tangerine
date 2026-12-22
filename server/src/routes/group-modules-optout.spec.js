/**
 * A module on instance-wide (T_MODULES) can be disabled for one group and re-enabled again.
 * index.js is mocked to simulate T_MODULES=['roster']; hookOne is a no-op.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
jest.mock('../modules/index.js', () => () => ({
  enabledModules: ['roster'],
  hookOne: async () => {}
}))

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
    }
  }
  }
  // The enable route now grants the module's permissions through db.js, which calls these at load.
  PouchDB.defaults = () => PouchDB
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
const app = express()
app.use(cookieParser())
app.use(express.json())
app.use('/api/:groupId/modules', isAuthenticated, belongsToGroup, require('./group-modules.js'))

const ADMIN = createLoginJWT({
  username: 'analyst',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: GROUP, permissions: ['can_administer_modules'] }] }
})
const as = (method, url) => request(app)[method](url).set('Authorization', ADMIN)

beforeEach(() => {
  for (const k of Object.keys(stores)) delete stores[k]
  docsOf('groups').set(GROUP, { _id: GROUP, _rev: '1-a', roles: [{ role: 'Admin', permissions: [] }] })
})

describe('GET /api/:groupId/modules with an instance-wide module', () => {

  it('lists an instance-wide module by default', async () => {
    const res = await as('get', `/api/${GROUP}/modules`).expect(200)
    expect(res.body.map(m => m.id)).toContain('roster')
  })

  it('drops it after a per-group disable (the bug: union used to re-add it)', async () => {
    await as('delete', `/api/${GROUP}/modules/roster`).expect(200)
    const res = await as('get', `/api/${GROUP}/modules`).expect(200)
    expect(res.body.map(m => m.id)).not.toContain('roster')
  })

  it('brings it back after re-enable (opt-out cleared)', async () => {
    await as('delete', `/api/${GROUP}/modules/roster`).expect(200)
    await as('post', `/api/${GROUP}/modules/roster/enable`).expect(200)
    const res = await as('get', `/api/${GROUP}/modules`).expect(200)
    expect(res.body.map(m => m.id)).toContain('roster')
  })
})
