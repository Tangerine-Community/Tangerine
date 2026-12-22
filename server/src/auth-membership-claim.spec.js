/**
 * The membership claim: 401 unauthenticated; belongsToGroup reads `permissions.memberships` (member 200, non-member 403, super-admin 200).
 * Membership must not depend on `groupPermissions` (empty in the bootstrap token); an old token without the claim still passes.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('./auth-utils')
const isAuthenticated = require('./middleware/is-authenticated.js')
const { belongsToGroup, permitOnGroupIf } = require('./middleware/permitted.js')

// The BOOTSTRAP token: this is exactly what `login` -> getSitewidePermissions produces for an ordinary
// member the instant they sign in -- membership known, but NO active group scoped in yet.
const bootstrapMember = createLoginJWT({
  username: 'mona',
  permissions: { sitewidePermissions: [], groupPermissions: [], memberships: ['group-A'] },
})

// A NON-member: authenticates fine, belongs to nothing. The admit-case's mirror -- it must be refused.
const stranger = createLoginJWT({
  username: 'eve',
  permissions: { sitewidePermissions: [], groupPermissions: [], memberships: [] },
})

// An OLD token, issued before the memberships claim shipped: no `memberships` field at all, membership
// expressed only through the scoped groupPermissions. Must keep working after deploy (rollout safety).
const legacyScopedToken = createLoginJWT({
  username: 'oldsession',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: 'group-A', permissions: [] }] },
})

// The bug route, wired the way express-app.js does it.
function contentApp () {
  const app = express()
  app.use(express.json())
  app.use(cookieParser())
  app.use('/editor/:group/content', isAuthenticated, belongsToGroup, (req, res) => res.status(200).send({ ok: true }))
  return app
}

describe('membership claim -- Level 2, belongsToGroup on /editor/:group/content (bootstrap)', () => {
  const app = contentApp()

  it('allows a member whose bootstrap token has memberships but empty groupPermissions', async () => {
    const res = await request(app).get('/editor/group-A/content/app-config.json').set('Authorization', bootstrapMember)
    expect(res.status).toBe(200)
  })

  it('refuses a non-member (authenticated, belongs to nothing) with 403', async () => {
    const res = await request(app).get('/editor/group-A/content/app-config.json').set('Authorization', stranger)
    expect(res.status).toBe(403)
  })

  it('refuses the same member on a group they do not belong to (group-B) with 403', async () => {
    const res = await request(app).get('/editor/group-B/content/app-config.json').set('Authorization', bootstrapMember)
    expect(res.status).toBe(403)
  })

  it('still allows an OLD token that expresses membership only through scoped groupPermissions', async () => {
    const res = await request(app).get('/editor/group-A/content/app-config.json').set('Authorization', legacyScopedToken)
    expect(res.status).toBe(200)
  })
})

describe('membership claim -- Level 1, authentication', () => {
  const app = contentApp()

  it('refuses a request with no token 401', async () => {
    const res = await request(app).get('/editor/group-A/content/app-config.json')
    expect(res.status).toBe(401)
  })

  it('refuses a request with a garbage token 401', async () => {
    const res = await request(app).get('/editor/group-A/content/app-config.json').set('Authorization', 'not-a-jwt')
    expect(res.status).toBe(401)
  })
})

describe('membership claim -- Level 2, super-admin bypass', () => {
  const prev = process.env.T_USER1
  beforeAll(() => { process.env.T_USER1 = 'super1' })
  afterAll(() => { process.env.T_USER1 = prev })

  it('allows the site super-admin despite empty memberships and empty groupPermissions', async () => {
    const superToken = createLoginJWT({
      username: 'super1',
      permissions: { sitewidePermissions: [], groupPermissions: [], memberships: [] },
    })
    const res = await request(contentApp()).get('/editor/group-Z/content/app-config.json').set('Authorization', superToken)
    expect(res.status).toBe(200)
  })
})

describe('access vs permission -- Level 3, the two questions stay separate', () => {
  // Same bootstrap member. belongsToGroup (access) admits them; permitOnGroupIf (permission) does NOT,
  // because membership is not permission. This is the whole point of keeping the claims apart.
  function mgmtApp () {
    const app = express(); app.use(express.json()); app.use(cookieParser())
    app.post('/app/:groupId/media-upload', isAuthenticated, permitOnGroupIf('can_manage_media'), (req, res) => res.status(200).send({ ok: true }))
    return app
  }

  it('refuses a bare member on a permission-gated route even on their own group (403)', async () => {
    const res = await request(mgmtApp()).post('/app/group-A/media-upload').set('Authorization', bootstrapMember)
    expect(res.status).toBe(403)
  })

  it('allows a member who holds the permission in the active (scoped) group', async () => {
    const scopedWithPerm = createLoginJWT({
      username: 'mona',
      permissions: {
        sitewidePermissions: [],
        groupPermissions: [{ groupName: 'group-A', permissions: ['can_manage_media'] }],
        memberships: ['group-A'],
      },
    })
    const res = await request(mgmtApp()).post('/app/group-A/media-upload').set('Authorization', scopedWithPerm)
    expect(res.status).toBe(200)
  })
})
