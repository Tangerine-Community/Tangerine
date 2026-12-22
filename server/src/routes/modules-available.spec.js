/**
 * GET /api/modules/available (real site gate, real manifests): refuses a caller without the permission;
 * an admit returns the manifest'd modules (csv, roster) and omits legacy folders (logstash).
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const groupsDocs = new Map()
jest.mock('../db.js', () => function DB () {
  return { get: async (id) => { if (!groupsDocs.has(id)) throw Object.assign(new Error('not_found'), { status: 404 }); return groupsDocs.get(id) } }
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
app.get('/api/modules/available', isAuthenticated, permit(['can_administer_modules']), require('./modules-available.js'))

const ADMIN = createLoginJWT({ username: 'root', permissions: { sitewidePermissions: ['can_administer_modules'], groupPermissions: [] } })
const ANALYST = createLoginJWT({ username: 'a', permissions: { sitewidePermissions: [], groupPermissions: [] } })
const as = (token, url) => request(app).get(url).set('Authorization', token)

describe('GET /api/modules/available', () => {

  it('refuses a caller without can_administer_modules', async () => {
    await as(ANALYST, '/api/modules/available').expect(403)
  })

  it('returns the manifest\'d modules and omits legacy folders', async () => {
    const res = await as(ADMIN, '/api/modules/available').expect(200)
    const ids = res.body.map(m => m.id)
    expect(ids).toEqual(expect.arrayContaining(['csv', 'roster']))
    expect(ids).not.toContain('logstash')
    expect(ids).not.toContain('case') // listable:false -> off the catalogue
    expect(res.body.every(m => !m.legacy)).toBe(true)
  })
})

describe('GET /api/modules/available status', () => {
  it('reports csv as a system module and xlsform as a group module', async () => {
    const res = await as(ADMIN, '/api/modules/available').expect(200)
    const byId = Object.fromEntries(res.body.map(m => [m.id, m]))
    expect(byId.csv.status.kind).toBe('system')
    expect(byId.xlsform.status).toEqual({ kind: 'group', on: false, perGroup: true })
    expect(byId.xlsform.siteDefault).toBe(false)
  })

  it('marks the site-default modules', async () => {
    groupsDocs.set('_local/site-module-defaults', { modules: ['roster'] })
    const res = await as(ADMIN, '/api/modules/available').expect(200)
    const byId = Object.fromEntries(res.body.map(m => [m.id, m]))
    expect(byId.roster.siteDefault).toBe(true)
    expect(byId.xlsform.siteDefault).toBe(false)
    groupsDocs.clear()
  })
})
