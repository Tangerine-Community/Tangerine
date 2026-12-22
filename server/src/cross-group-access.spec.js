/**
 * A token for group A must not touch group B: each protected route is wired as in express-app.js.
 * Per route: group-A admin allowed on A, same token 403 on B, no token 401. One `describe` per path.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('./auth-utils')
const isAuthenticated = require('./middleware/is-authenticated.js')
const { belongsToGroup, permitOnGroupIf } = require('./middleware/permitted.js')
const { permissionsList } = require('./permissions-list.js')

// A group ADMIN of group-A only, holding EVERY group permission there — so a 403 on group-A would
// mean the gate over-blocks, and a 403 on group-B can only be the cross-group check.
const tokenA = createLoginJWT({
  username: 'alice',
  permissions: {
    sitewidePermissions: [...permissionsList.sitewidePermissions],
    groupPermissions: [{ groupName: 'group-A', permissions: [...permissionsList.groupPermissions] }],
  },
})

// A bare member of group-A with no permissions: passes membership routes, refused on every management route.
const tokenMember = createLoginJWT({
  username: 'mona',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: [{ groupName: 'group-A', permissions: [] }],
  },
})

// Each entry mirrors one express-app.js route; `where` says whether the group is in the url or the body.
// `perm` is the required group permission, null for membership-only routes (a bare member passes iff null).
const ROUTES = [
  { name: 'POST /groups/:groupName/addUserToGroup',   method: 'post',  pattern: '/groups/:groupName/addUserToGroup',        url: (g) => `/groups/${g}/addUserToGroup`,           gate: permitOnGroupIf('can_manage_group_users'), perm: 'can_manage_group_users', where: 'url' },
  { name: 'PATCH /groups/removeUserFromGroup/:groupName', method: 'patch', pattern: '/groups/removeUserFromGroup/:groupName', url: (g) => `/groups/removeUserFromGroup/${g}`,     gate: permitOnGroupIf('can_manage_group_users'), perm: 'can_manage_group_users', where: 'url' },
  { name: 'GET  /app/:group/media-list',              method: 'get',   pattern: '/app/:group/media-list',                   url: (g) => `/app/${g}/media-list`,                  gate: permitOnGroupIf('can_access_media'), perm: 'can_access_media', where: 'url' },
  { name: 'POST /app/:group/media-upload',            method: 'post',  pattern: '/app/:group/media-upload',                 url: (g) => `/app/${g}/media-upload`,                gate: permitOnGroupIf('can_manage_media'), perm: 'can_manage_media', where: 'url' },
  { name: 'POST /app/:group/media-delete',            method: 'post',  pattern: '/app/:group/media-delete',                 url: (g) => `/app/${g}/media-delete`,                gate: permitOnGroupIf('can_manage_media'), perm: 'can_manage_media', where: 'url' },
  { name: 'POST /app/:groupId/location-list/update',  method: 'post',  pattern: '/app/:groupId/location-list/update',       url: (g) => `/app/${g}/location-list/update`,        gate: permitOnGroupIf('can_access_configure_location_list'), perm: 'can_access_configure_location_list', where: 'url' },
  // The central tablet-login account family, all four verbs. Each one WRITES a credential another
  // group's admin must never touch: create/replace a login, reset it, or disable it. Only the reset
  // verb was listed here, so the three that actually mint or revoke a password were unproven.
  { name: 'GET  /app/:groupId/user/:u/account',       method: 'get',   pattern: '/app/:groupId/user/:u/account',            url: (g) => `/app/${g}/user/x/account`,              gate: permitOnGroupIf('can_manage_group_users'), perm: 'can_manage_group_users', where: 'url' },
  { name: 'POST /app/:groupId/user/:u/account',       method: 'post',  pattern: '/app/:groupId/user/:u/account',            url: (g) => `/app/${g}/user/x/account`,              gate: permitOnGroupIf('can_manage_group_users'), perm: 'can_manage_group_users', where: 'url' },
  { name: 'POST /app/:groupId/user/:u/account/reset', method: 'post',  pattern: '/app/:groupId/user/:u/account/reset',      url: (g) => `/app/${g}/user/x/account/reset`,        gate: permitOnGroupIf('can_manage_group_users'), perm: 'can_manage_group_users', where: 'url' },
  { name: 'POST /app/:groupId/user/:u/account/set-active', method: 'post', pattern: '/app/:groupId/user/:u/account/set-active', url: (g) => `/app/${g}/user/x/account/set-active`, gate: permitOnGroupIf('can_manage_group_users'), perm: 'can_manage_group_users', where: 'url' },
  { name: 'POST /app/:groupId/user/:u/trust',         method: 'post',  pattern: '/app/:groupId/user/:u/trust',              url: (g) => `/app/${g}/user/x/trust`,                gate: permitOnGroupIf('can_access_security'), perm: 'can_access_security', where: 'url' },
  { name: 'POST /app/:groupId/registration-codes/mint', method: 'post', pattern: '/app/:groupId/registration-codes/mint',  url: (g) => `/app/${g}/registration-codes/mint`,     gate: permitOnGroupIf('can_access_security'), perm: 'can_access_security', where: 'url' },
  { name: 'POST /app/:groupId/device/:d/lock',        method: 'post',  pattern: '/app/:groupId/device/:d/lock',             url: (g) => `/app/${g}/device/x/lock`,               gate: permitOnGroupIf('can_access_devices'), perm: 'can_access_devices', where: 'url' },
  { name: 'GET  /api/:groupId/responses',             method: 'get',   pattern: '/api/:groupId/responses',                  url: (g) => `/api/${g}/responses`,                   gate: belongsToGroup, perm: null, where: 'url' },
  { name: 'PUT  /api/:groupId/:docId',                method: 'put',   pattern: '/api/:groupId/:docId',                     url: (g) => `/api/${g}/some-doc`,                    gate: belongsToGroup, perm: null, where: 'url' },
  { name: 'GET  /api/csv/:groupId/:formId',           method: 'get',   pattern: '/api/csv/:groupId/:formId',                url: (g) => `/api/csv/${g}/form-1`,                  gate: permitOnGroupIf('can_access_download_csv'), perm: 'can_access_download_csv', where: 'url' },
  { name: 'POST /editor/release-pwa/:group',          method: 'post',  pattern: '/editor/release-pwa/:group',               url: (g) => `/editor/release-pwa/${g}`,              gate: permitOnGroupIf('can_access_releases'), perm: 'can_access_releases', where: 'url' },
  { name: 'GET  /case/getCaseDefinitions/:groupId',   method: 'get',   pattern: '/case/getCaseDefinitions/:groupId',        url: (g) => `/case/getCaseDefinitions/${g}`,         gate: permitOnGroupIf('can_access_cases'), perm: 'can_access_cases', where: 'url' },
  { name: 'POST /editor/file/save (group in body)',   method: 'post',  pattern: '/editor/file/save',                        url: () => `/editor/file/save`,                      gate: permitOnGroupIf('can_manage_forms'), perm: 'can_manage_forms', where: 'body' },
]

function appFor (entry) {
  const app = express()
  app.use(express.json())
  app.use(cookieParser())
  app[entry.method](entry.pattern, isAuthenticated, entry.gate, (req, res) => res.status(200).send({ ok: true }))
  return app
}

function fire (app, entry, group, token = tokenA) {
  const url = entry.where === 'url' ? entry.url(group) : entry.url()
  let req = request(app)[entry.method](url).set('Authorization', token)
  if (entry.where === 'body') req = req.send({ groupId: group, filePath: './form-1/form.html', fileContents: 'x' })
  return req
}

describe.each(ROUTES)('$name', (entry) => {
  const app = appFor(entry)

  it('allows a group admin on their own group (group-A)', async () => {
    const res = await fire(app, entry, 'group-A')
    expect(res.status).toBe(200)
  })

  it('refuses the same token on another group (group-B) with 403', async () => {
    const res = await fire(app, entry, 'group-B')
    expect(res.status).toBe(403)
  })

  it('refuses an unauthenticated request with 401', async () => {
    const url = entry.where === 'url' ? entry.url('group-A') : entry.url()
    let req = request(app)[entry.method](url)
    if (entry.where === 'body') req = req.send({ groupId: 'group-A' })
    const res = await req
    expect(res.status).toBe(401)
  })

  // The Admin-vs-Member tier. A bare member (in the group, no management permission) may act on the
  // data-plane routes but not the management ones — on its OWN group. And never on another group.
  const memberAllowed = entry.perm === null
  it(`${memberAllowed ? 'allows' : 'refuses'} a bare group member on their own group (group-A)`, async () => {
    const res = await fire(app, entry, 'group-A', tokenMember)
    expect(res.status).toBe(memberAllowed ? 200 : 403)
  })

  it('refuses a bare group member on another group (group-B) with 403', async () => {
    const res = await fire(app, entry, 'group-B', tokenMember)
    expect(res.status).toBe(403)
  })
})

// The site super-admin (T_USER1) has an EMPTY groupPermissions yet must reach every group. Prove the
// bypass end-to-end through the real is-authenticated (which stamps req.user.isSuperAdmin from T_USER1),
// not just the unit — a member/admin with empty groupPermissions would 403 everywhere without it.
describe('site super-admin bypass', () => {
  const prev = process.env.T_USER1
  beforeAll(() => { process.env.T_USER1 = 'super1' })
  afterAll(() => { process.env.T_USER1 = prev })
  const superToken = createLoginJWT({
    username: 'super1',
    permissions: { sitewidePermissions: [], groupPermissions: [] },
  })
  it.each(ROUTES)('allows the super-admin on any group despite empty groupPermissions ($name)', async (entry) => {
    const app = appFor(entry)
    const res = await fire(app, entry, 'group-B', superToken)
    expect(res.status).toBe(200)
  })
})

describe('media permission granularity', () => {
  // can_access_media (read) must NOT unlock upload; can_manage_media must.
  const readerToken = createLoginJWT({
    username: 'reader',
    permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: 'group-A', permissions: ['can_access_media'] }] },
  })
  const uploadApp = (() => {
    const app = express(); app.use(cookieParser())
    app.post('/app/:group/media-upload', isAuthenticated, permitOnGroupIf('can_manage_media'), (req, res) => res.status(200).send({ ok: true }))
    return app
  })()
  const listApp = (() => {
    const app = express(); app.use(cookieParser())
    app.get('/app/:group/media-list', isAuthenticated, permitOnGroupIf('can_access_media'), (req, res) => res.status(200).send({ ok: true }))
    return app
  })()

  it('can_access_media allows media-list', async () => {
    expect((await request(listApp).get('/app/group-A/media-list').set('Authorization', readerToken)).status).toBe(200)
  })
  it('can_access_media does NOT allow media-upload (needs can_manage_media)', async () => {
    expect((await request(uploadApp).post('/app/group-A/media-upload').set('Authorization', readerToken)).status).toBe(403)
  })
})

/**
 * The integration authoring route is the one route that names two group ids (source in the body).
 * Passing the destination gate is necessary but not sufficient, so the table above does not cover it.
 */
describe('POST-like writes that name a SECOND group (integration authoring)', () => {
  const { holdsGroupPermission } = require('./middleware/permitted.js')

  // Mirrors the handler's own second check, which cannot be middleware: `permitOnGroupIf` reads the
  // route's own group and there is no gate shape for "a group named in the request body".
  const secondGroupGate = (req, res, next) =>
    holdsGroupPermission(req.user, (req.body.source || {}).groupId, 'can_access_data')
      ? next()
      : res.status(403).send('Access Denied')

  const appFor = () => {
    const app = express()
    app.use(cookieParser())
    app.put('/api/:group/integration/pipelines/:id',
      isAuthenticated,
      express.json(),
      permitOnGroupIf('can_configure_integration'),
      secondGroupGate,
      (req, res) => res.send({ ok: true }))
    return app
  }

  // An admin of group-A ONLY. It passes the destination gate on group-A and holds nothing in group-B.
  const body = (sourceGroup) => ({ source: { groupId: sourceGroup }, destination: { groupId: 'group-A' } })

  it('allows an admin of BOTH groups', async () => {
    const tokenBoth = createLoginJWT({
      username: 'bea',
      permissions: {
        sitewidePermissions: [],
        groupPermissions: [
          { groupName: 'group-A', permissions: ['can_configure_integration'] },
          { groupName: 'group-B', permissions: ['can_access_data'] }
        ]
      }
    })
    const res = await request(appFor()).put('/api/group-A/integration/pipelines/p1')
      .set('Authorization', tokenBoth).send(body('group-B'))
    expect(res.status).toBe(200)
  })

  it('refuses an admin of the DESTINATION only, though the route gate passes', async () => {
    const res = await request(appFor()).put('/api/group-A/integration/pipelines/p1')
      .set('Authorization', tokenA).send(body('group-B'))
    expect(res.status).toBe(403)
  })

  it('refuses the same token on another destination group with 403', async () => {
    const res = await request(appFor()).put('/api/group-B/integration/pipelines/p1')
      .set('Authorization', tokenA).send(body('group-A'))
    expect(res.status).toBe(403)
  })

  it('refuses an unauthenticated request with 401', async () => {
    const res = await request(appFor()).put('/api/group-A/integration/pipelines/p1').send(body('group-B'))
    expect(res.status).toBe(401)
  })
})
