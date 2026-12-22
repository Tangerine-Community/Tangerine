/**
 * Conformance: every mounted policy is proven to admit and to refuse (none/wrong/other group), and
 * each group route binds to its group or is a registered exemption. Admit is asserted first.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
// The upload-token policies admit only a group listed in `groups` (audit run-3 #19). Keyed
// `<dbName>/<docId>`; the two groups this suite names exist, nothing else does.
jest.mock('../db.js', () => function DB (name) {
  return { get: async (id) => {
    if (name === 'groups' && ['group-sunrise', 'group-harbour'].includes(id)) { return { _id: id } }
    throw Object.assign(new Error('missing'), { status: 404 })
  } }
})

const fs = require('fs')
const path = require('path')
const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')

const { POLICIES, policyOf, bindsToRouteGroup } = require('./policy.js')
const { routeRegistrations, requireAliases, policiesForRoute, GROUP_PARAM } = require('./route-source.js')
const exemptions = require('./group-route-exemptions.js')
const { createLoginJWT } = require('../auth-utils')

const SRC = path.join(__dirname, '..')

// The app under test: each policy on a real-shaped route; `admitted` in the body means next() was called.
const isAuthenticated = require('../middleware/is-authenticated.js')
const hasUploadToken = require('../middleware/has-upload-token.js')
const sessionOrUploadToken = require('../middleware/is-authenticated-or-has-upload-token.js')
const { belongsToGroup, permitOnGroupIf, permitOnGroupIfAll, permitOnGroupIfEither, permit } = require('../middleware/permitted.js')

const OK = (req, res) => res.status(200).send({ admitted: true, group: req.params.groupId })

const app = express()
app.use(cookieParser())
app.use(express.json())
app.get('/probe/session/:groupId', isAuthenticated, OK)
app.get('/probe/group-member/:groupId', isAuthenticated, belongsToGroup, OK)
app.get('/probe/group-permission/:groupId', isAuthenticated, permitOnGroupIf('can_manage_forms'), OK)
app.get('/probe/group-permission-all/:groupId', isAuthenticated, permitOnGroupIfAll(['can_manage_forms', 'can_access_media']), OK)
app.get('/probe/group-permission-either/:groupId', isAuthenticated, permitOnGroupIfEither(['can_manage_forms', 'can_access_media']), OK)
app.get('/probe/sitewide-permission/:groupId', isAuthenticated, permit(['can_manage_users']), OK)
app.post('/probe/site-upload-token/:groupId', hasUploadToken, OK)
app.get('/probe/session-or-site-upload-token/:groupId', sessionOrUploadToken, OK)

const MINE = 'group-sunrise'
const THEIRS = 'group-harbour'

const tokenFor = (groups, sitewide = []) => createLoginJWT({
  username: 'tester',
  permissions: {
    sitewidePermissions: sitewide,
    groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions }))
  }
})

const get = (url, token) => {
  const req = request(app).get(url)
  return token ? req.set('Authorization', token) : req
}

// ── 1. structural ───────────────────────────────────────────────────────────────────────────────

const routes = routeRegistrations()
const aliases = requireAliases()
const groupRoutes = routes.filter(r => GROUP_PARAM.test(r.path))
const keyOf = r => `${r.method} ${r.path}`
const exemptKeys = new Set(exemptions.map(e => `${e.method.toUpperCase()} ${e.path}`))
const resolved = groupRoutes.map(r => ({ ...r, policies: policiesForRoute(r, aliases) }))

describe('the route table resolves to policies, not to spellings', () => {

  it('finds the routes to audit, so a parser that matches nothing fails instead of passing', () => {
    expect(routes.length).toBeGreaterThan(100)
    expect(groupRoutes.length).toBeGreaterThan(30)
  })

  it('resolves at least one policy on almost every group route', () => {
    // The only routes with no policy at all are the pre-authentication ones, which have no control by
    // design. If this number grows, a control has lost its tag or an alias has stopped resolving.
    const bare = resolved.filter(r => r.policies.length === 0).map(keyOf)
    expect(bare.every(k => exemptKeys.has(k))).toBe(true)
    expect(bare.length).toBeLessThanOrEqual(3)
  })

  it('every group route either binds to its own group or is a registered exemption', () => {
    const open = resolved
      .filter(r => !r.policies.some(bindsToRouteGroup))
      .filter(r => !exemptKeys.has(keyOf(r)))
      .map(keyOf)
    expect(open).toEqual([])
  })

  it('no exemption sits on a route that already binds to its group', () => {
    // Such an entry is worse than useless: it tells the next reader the route is unguarded.
    const redundant = resolved
      .filter(r => r.policies.some(bindsToRouteGroup))
      .filter(r => exemptKeys.has(keyOf(r)))
      .map(keyOf)
    expect(redundant).toEqual([])
  })

  it('a site-wide policy on a group route is registered as an exemption', () => {
    // Every site-wide control on a group route has to appear in the registry with a reason.
    const unregistered = resolved
      .filter(r => r.policies.some(p => p.scope === 'site-wide'))
      .filter(r => !exemptKeys.has(keyOf(r)))
      .map(keyOf)
    expect(unregistered).toEqual([])
  })
})

describe('every mounted policy names a proof, and the proof exists', () => {

  const mounted = [...new Set(resolved.flatMap(r => r.policies.map(p => p.name)))]

  it('mounts the policies this suite knows about', () => {
    expect(mounted.length).toBeGreaterThanOrEqual(6)
  })

  it.each(POLICIES.size ? [...POLICIES.values()].map(p => [p.name, p]) : [])(
    '%s declares a scope, a description and a proof file that exists', (name, policy) => {
      expect(policy.scope).toBeTruthy()
      expect(policy.describe && policy.describe.length).toBeGreaterThan(20)
      expect(policy.proof).toBeTruthy()
      expect(fs.existsSync(path.join(SRC, policy.proof))).toBe(true)
    })

  // A `proof` pointing at an unrelated file would be finding 46 again: a reason nobody checked. The
  // check is a shallow heuristic on text, and named as one: its job is to catch a proof that never
  // exercises the control at all. Whether an admit case is MEANINGFUL is a review question.
  const provedElsewhere = [...POLICIES.values()]
    .filter(p => p.proof !== 'security/policy-conformance.spec.js')
    .map(p => [p.name, p])

  it('delegates at least one policy to a spec of its own', () => {
    expect(provedElsewhere.length).toBeGreaterThan(0)
  })

  it.each(provedElsewhere)('%s: its proof both admits and refuses', (name, policy) => {
    const text = fs.readFileSync(path.join(SRC, policy.proof), 'utf8')
    expect(text).toMatch(/admits?|toBe\(200\)|toHaveBeenCalled/)
    expect(text).toMatch(/40[0-9]/)
  })
})

// ── 2. behavioural ──────────────────────────────────────────────────────────────────────────────

describe('policy: session (scope self-only)', () => {

  it('admits a valid session', async () => {
    expect((await get(`/probe/session/${MINE}`, tokenFor({}))).status).toBe(200)
  })

  it('refuses no credential', async () => {
    expect((await get(`/probe/session/${MINE}`)).status).toBe(401)
  })

  it('refuses a garbage token', async () => {
    expect((await get(`/probe/session/${MINE}`, 'not-a-jwt')).status).toBe(401)
  })

  it('does NOT bind to the group in the route, which is why it is never a group gate on its own', async () => {
    // Stated as a test so nobody "simplifies" a route down to isAuthenticated and calls it scoped.
    const token = tokenFor({ [THEIRS]: ['can_manage_forms'] })
    expect((await get(`/probe/session/${MINE}`, token)).status).toBe(200)
    expect(policyOf(isAuthenticated).scope).toBe('self-only')
  })
})

describe('policy: group-member (scope group-from-route)', () => {

  it('admits a member of the group in the route', async () => {
    const token = tokenFor({ [MINE]: [] })
    expect((await get(`/probe/group-member/${MINE}`, token)).status).toBe(200)
  })

  it('refuses a member of a DIFFERENT group -- the case the whole scope claim rests on', async () => {
    const token = tokenFor({ [THEIRS]: ['can_manage_forms'] })
    expect((await get(`/probe/group-member/${MINE}`, token)).status).toBe(403)
  })

  it('refuses a session with no group at all', async () => {
    expect((await get(`/probe/group-member/${MINE}`, tokenFor({}))).status).toBe(403)
  })

  it('refuses no credential', async () => {
    expect((await get(`/probe/group-member/${MINE}`)).status).toBe(401)
  })
})

describe('policy: group-permission (scope group-from-route)', () => {

  it('admits the permission held INSIDE the membership entry for this group', async () => {
    const token = tokenFor({ [MINE]: ['can_manage_forms'] })
    expect((await get(`/probe/group-permission/${MINE}`, token)).status).toBe(200)
  })

  it('refuses the same permission held on another group', async () => {
    // This is the assertion that makes `permitOnGroupIf` a membership check and not just a permission
    // check. It has been questioned more than once; it is settled here.
    const token = tokenFor({ [THEIRS]: ['can_manage_forms'] })
    expect((await get(`/probe/group-permission/${MINE}`, token)).status).toBe(403)
  })

  it('refuses a member of this group who lacks the permission', async () => {
    const token = tokenFor({ [MINE]: ['can_access_media'] })
    expect((await get(`/probe/group-permission/${MINE}`, token)).status).toBe(403)
  })

  it('requires ALL of them in the all-variant, and refuses on a partial hold', async () => {
    const both = tokenFor({ [MINE]: ['can_manage_forms', 'can_access_media'] })
    const one = tokenFor({ [MINE]: ['can_manage_forms'] })
    expect((await get(`/probe/group-permission-all/${MINE}`, both)).status).toBe(200)
    expect((await get(`/probe/group-permission-all/${MINE}`, one)).status).toBe(403)
  })

  it('requires ANY of them in the either-variant, and still refuses another group', async () => {
    const one = tokenFor({ [MINE]: ['can_access_media'] })
    const other = tokenFor({ [THEIRS]: ['can_access_media'] })
    expect((await get(`/probe/group-permission-either/${MINE}`, one)).status).toBe(200)
    expect((await get(`/probe/group-permission-either/${MINE}`, other)).status).toBe(403)
  })
})

describe('policy: sitewide-permission (scope self-only)', () => {

  it('admits a sitewide holder', async () => {
    expect((await get(`/probe/sitewide-permission/${MINE}`, tokenFor({}, ['can_manage_users']))).status).toBe(200)
  })

  it('refuses someone holding it only inside a group', async () => {
    const token = tokenFor({ [MINE]: ['can_manage_users'] })
    expect((await get(`/probe/sitewide-permission/${MINE}`, token)).status).toBe(403)
  })

  it('admits regardless of which group the route names, which is why it is not a group gate', async () => {
    const token = tokenFor({}, ['can_manage_users'])
    expect((await get(`/probe/sitewide-permission/${THEIRS}`, token)).status).toBe(200)
  })
})

describe('policy: site-upload-token (scope site-wide)', () => {

  const REAL = 'the-upload-token'
  let saved

  beforeAll(() => { saved = process.env.T_UPLOAD_TOKEN; process.env.T_UPLOAD_TOKEN = REAL })
  afterAll(() => { process.env.T_UPLOAD_TOKEN = saved })

  const post = (group, token) => {
    const req = request(app).post(`/probe/site-upload-token/${group}`)
    return (token === undefined ? req : req.set('Authorization', token)).send({})
  }

  it('admits the token', async () => {
    expect((await post(MINE, REAL)).status).toBe(200)
  })

  it('refuses no token', async () => {
    expect((await post(MINE)).status).toBe(401)
  })

  it('refuses a wrong token', async () => {
    expect((await post(MINE, 'wrong')).status).toBe(401)
  })

  it('admits the SAME token on any other group, which is exactly why its scope is site-wide', async () => {
    // Site-wide scope is declared and registered as an exemption; this pins it so retiring the token
    // changes this test, not a route audit.
    expect((await post(THEIRS, REAL)).status).toBe(200)
    expect(policyOf(hasUploadToken).scope).toBe('site-wide')
  })

  it('refuses the token on a name that is not a group (audit run-3 #19)', async () => {
    expect((await post('group-not-listed', REAL)).status).toBe(404)
  })

  it('refuses when the platform has no token configured, rather than admitting an empty header', async () => {
    delete process.env.T_UPLOAD_TOKEN
    try {
      expect((await post(MINE, '')).status).toBe(401)
      expect((await post(MINE)).status).toBe(401)
    } finally {
      process.env.T_UPLOAD_TOKEN = REAL
    }
  })
})

describe('policy: session-or-site-upload-token (scope site-wide)', () => {

  const REAL = 'the-upload-token'
  let saved

  beforeAll(() => { saved = process.env.T_UPLOAD_TOKEN; process.env.T_UPLOAD_TOKEN = REAL })
  afterAll(() => { process.env.T_UPLOAD_TOKEN = saved })

  it('admits the upload token', async () => {
    expect((await get(`/probe/session-or-site-upload-token/${MINE}`, REAL)).status).toBe(200)
  })

  it('admits a valid session', async () => {
    expect((await get(`/probe/session-or-site-upload-token/${MINE}`, tokenFor({ [MINE]: [] }))).status).toBe(200)
  })

  it('refuses neither', async () => {
    expect((await get(`/probe/session-or-site-upload-token/${MINE}`)).status).toBe(401)
    expect((await get(`/probe/session-or-site-upload-token/${MINE}`, 'wrong')).status).toBe(401)
  })

  it('refuses a session for another group: the session branch is bound to the route group', async () => {
    const token = tokenFor({ [THEIRS]: ['can_manage_forms'] })
    expect((await get(`/probe/session-or-site-upload-token/${MINE}`, token)).status).toBe(403)
  })
})
