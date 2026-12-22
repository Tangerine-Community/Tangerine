/**
 * Custom role to member to sign-in token: do the resulting permissions open the doors they name.
 * Every case asserts the admit side as well as the refuse side, with a token the server minted.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const users = new Map()
const groups = new Map()

jest.mock('./db.js', () => jest.fn().mockImplementation((name) => {
  const store = name === 'users' ? users : groups
  return {
    async get (id) {
      if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return JSON.parse(JSON.stringify(store.get(id)))
    },
    async put (doc) { store.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true, id: doc._id } },
    async createIndex () { return { result: 'created' } },
    async find (query) {
      // Only the byUsername lookup matters here.
      const wanted = query && query.selector && query.selector.username
      return { docs: Array.from(store.values()).filter(d => !wanted || d.username === wanted) }
    },
    async allDocs () { return { rows: Array.from(store.values()).map(doc => ({ id: doc._id, doc })) } }
  }
}))

const request = require('supertest')
const express = require('express')
const bodyParser = require('body-parser')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('./auth-utils')
const isAuthenticated = require('./middleware/is-authenticated.js')
const { belongsToGroup, permitOnGroupIf, permitOnGroupIfAll, permitOnGroupIfEither } = require('./middleware/permitted.js')
const { permissionsList } = require('./permissions-list.js')
const { addRoleToGroup, getUserGroupPermissionsByGroupName, getAllRoles } = require('./auth.js')

const GROUP = 'group-sunrise'
const ADMIN = 'headteacher'
const TEACHER = 'salma'

/** The routes under test, wired the way express-app.js wires them. */
const app = express()
app.use(bodyParser.urlencoded({ extended: false }))
app.use(bodyParser.json())
app.use(cookieParser())
app.post('/permissions/addRoleToGroup/:groupId', isAuthenticated, permitOnGroupIfAll(['can_manage_group_roles']), addRoleToGroup)
app.get('/rolesByGroupId/:groupId/roles', isAuthenticated, permitOnGroupIfEither(['can_manage_group_roles', 'can_manage_group_users']), getAllRoles)
app.get('/users/groupPermissionsByGroupName/:groupName', isAuthenticated, getUserGroupPermissionsByGroupName)
// Two ordinary group routes standing in for "the doors a permission opens". Both are real pairings
// from express-app.js.
app.get('/app/:groupId/forms', isAuthenticated, permitOnGroupIf('can_manage_forms'), (req, res) => res.send({ ok: true }))
app.get('/app/:groupId/media-list', isAuthenticated, permitOnGroupIf('can_access_media'), (req, res) => res.send({ ok: true }))
// A membership-only (belongsToGroup) door, standing in for /editor/:group/content — the bootstrap route
// that must open for any group the caller belongs to, not just the one currently scoped in.
app.get('/member-check/:groupId', isAuthenticated, belongsToGroup, (req, res) => res.send({ ok: true }))

/** A site admin holding every group permission — the person who creates roles. */
const adminToken = createLoginJWT({
  username: ADMIN,
  permissions: {
    sitewidePermissions: [],
    groupPermissions: [{ groupName: GROUP, permissions: [...permissionsList.groupPermissions] }]
  }
})

/** A signed-in session that carries NO group permissions — all it can do is ask what it has. */
const bareToken = (username) => createLoginJWT({
  username, permissions: { sitewidePermissions: [], groupPermissions: [] }
})

const asAdmin = (r) => r.set('Authorization', adminToken)

/** Resolve the user's permissions the way the sign-in path does, and take the token it mints. */
async function signIn (username) {
  const res = await request(app)
    .get(`/users/groupPermissionsByGroupName/${GROUP}`)
    .set('Authorization', bareToken(username))
  return { status: res.status, permissions: res.body.permissions, token: res.body.data && res.body.data.token }
}

const inGroupWithRoles = (username, roles) => users.set(username, {
  _id: username, username, groups: [{ groupName: GROUP, roles }]
})

beforeEach(() => {
  users.clear()
  groups.clear()
  groups.set(GROUP, { _id: GROUP, groupName: GROUP, roles: [] })
  users.set(ADMIN, { _id: ADMIN, username: ADMIN, groups: [{ groupName: GROUP, roles: ['admin'] }] })
  delete process.env.T_USER1
})

describe('creating a custom role on a group', () => {

  it('stores it and reads it back', async () => {
    const created = await asAdmin(request(app).post(`/permissions/addRoleToGroup/${GROUP}`))
      .send({ data: { role: 'form-author', permissions: ['can_manage_forms'] } })
    expect(created.status).toBe(200)

    const listed = await asAdmin(request(app).get(`/rolesByGroupId/${GROUP}/roles`))
    expect(listed.status).toBe(200)
    expect(listed.body.data).toEqual([{ role: 'form-author', permissions: ['can_manage_forms'] }])
  })

  it('refuses a duplicate role name rather than replacing the first one', async () => {
    const post = (permissions) => asAdmin(request(app).post(`/permissions/addRoleToGroup/${GROUP}`))
      .send({ data: { role: 'form-author', permissions } })
    await post(['can_manage_forms'])
    const second = await post([...permissionsList.groupPermissions])
    expect(second.status).toBe(409)
    expect(groups.get(GROUP).roles[0].permissions).toEqual(['can_manage_forms'])
  })

  it('refuses a caller who cannot manage roles, and writes nothing', async () => {
    const res = await request(app).post(`/permissions/addRoleToGroup/${GROUP}`)
      .set('Authorization', bareToken(TEACHER))
      .send({ data: { role: 'sneaky', permissions: [...permissionsList.groupPermissions] } })
    expect(res.status).toBe(403)
    expect(groups.get(GROUP).roles).toEqual([])
  })

  it('refuses an anonymous caller', async () => {
    const res = await request(app).post(`/permissions/addRoleToGroup/${GROUP}`)
      .send({ data: { role: 'sneaky', permissions: ['can_access_security'] } })
    expect(res.status).toBe(401)
  })
})

describe('what a member of the group can actually reach', () => {

  const roleOf = (role, permissions) => groups.set(GROUP, {
    _id: GROUP, groupName: GROUP, roles: [...(groups.get(GROUP).roles || []), { role, permissions }]
  })

  it('gives a member exactly the permissions of the role they hold — and they open the door', async () => {
    roleOf('form-author', ['can_manage_forms'])
    inGroupWithRoles(TEACHER, ['form-author'])

    const { permissions, token } = await signIn(TEACHER)
    expect(permissions.groupPermissions).toEqual([{ groupName: GROUP, permissions: ['can_manage_forms'] }])

    // THE ADMIT CASE. Everything below it is worthless without this line.
    const allowed = await request(app).get(`/app/${GROUP}/forms`).set('Authorization', token)
    expect(allowed.status).toBe(200)

    // And the permission it does NOT hold stays shut.
    const refused = await request(app).get(`/app/${GROUP}/media-list`).set('Authorization', token)
    expect(refused.status).toBe(403)
  })

  it('unions two roles and does not duplicate a shared permission', async () => {
    roleOf('form-author', ['can_manage_forms', 'can_access_media'])
    roleOf('media-keeper', ['can_access_media'])
    inGroupWithRoles(TEACHER, ['form-author', 'media-keeper'])

    const { permissions, token } = await signIn(TEACHER)
    expect(permissions.groupPermissions[0].permissions.sort()).toEqual(['can_access_media', 'can_manage_forms'])
    expect((await request(app).get(`/app/${GROUP}/forms`).set('Authorization', token)).status).toBe(200)
    expect((await request(app).get(`/app/${GROUP}/media-list`).set('Authorization', token)).status).toBe(200)
  })

  // The PRODUCER level of the membership pattern: the token the server mints at sign-in must carry EVERY
  // group the user belongs to (stable "may I access?" set), not only the one it scoped permissions for.
  // That is what lets belongsToGroup admit a member at bootstrap, before the group is scoped in.
  it('carries every group the user belongs to in memberships, so the minted token reaches a group it is not scoped into', async () => {
    const OTHER = 'group-westside'
    groups.set(OTHER, { _id: OTHER, groupName: OTHER, roles: [] })
    users.set(TEACHER, { _id: TEACHER, username: TEACHER, groups: [{ groupName: GROUP, roles: [] }, { groupName: OTHER, roles: [] }] })

    const { permissions, token } = await signIn(TEACHER)
    // The producer populated the stable set with BOTH groups...
    expect([...permissions.memberships].sort()).toEqual([GROUP, OTHER].sort())
    // ...and the volatile permission slice is still scoped to only the one group asked for.
    expect(permissions.groupPermissions).toEqual([{ groupName: GROUP, permissions: [] }])

    // THE ADMIT CASE: the token opens a membership-only door on OTHER, which it holds NO groupPermissions
    // for — exactly the bootstrap situation. This fails if belongsToGroup reads only groupPermissions.
    const reached = await request(app).get(`/member-check/${OTHER}`).set('Authorization', token)
    expect(reached.status).toBe(200)

    // And a group the user does NOT belong to stays shut.
    const shut = await request(app).get(`/member-check/group-nowhere`).set('Authorization', token)
    expect(shut.status).toBe(403)
  })

  it('gives a member of the group with NO role nothing, and refuses them everywhere', async () => {
    inGroupWithRoles(TEACHER, [])
    const { permissions, token } = await signIn(TEACHER)
    expect(permissions.groupPermissions).toEqual([{ groupName: GROUP, permissions: [] }])
    expect((await request(app).get(`/app/${GROUP}/forms`).set('Authorization', token)).status).toBe(403)
  })

  it('gives a user who is in no group at all nothing', async () => {
    users.set(TEACHER, { _id: TEACHER, username: TEACHER })
    const { permissions } = await signIn(TEACHER)
    expect(permissions.groupPermissions).toEqual([])
  })

  it('does not leak another group\'s role into this group\'s answer', async () => {
    roleOf('form-author', ['can_manage_forms'])
    users.set(TEACHER, {
      _id: TEACHER, username: TEACHER,
      groups: [{ groupName: 'group-elsewhere', roles: ['admin'] }, { groupName: GROUP, roles: ['form-author'] }]
    })
    const { permissions } = await signIn(TEACHER)
    expect(permissions.groupPermissions).toEqual([{ groupName: GROUP, permissions: ['can_manage_forms'] }])
  })

  it('keeps a role edit and the member in step: adding a permission to the role grants it at next sign-in', async () => {
    // Permissions live in the TOKEN, so this is what an admin actually experiences after changing a
    // role: the change lands on the next sign-in, not retroactively on the token already out there.
    roleOf('form-author', ['can_manage_forms'])
    inGroupWithRoles(TEACHER, ['form-author'])
    const before = await signIn(TEACHER)
    expect((await request(app).get(`/app/${GROUP}/media-list`).set('Authorization', before.token)).status).toBe(403)

    const group = groups.get(GROUP)
    group.roles[0].permissions.push('can_access_media')
    groups.set(GROUP, group)

    const after = await signIn(TEACHER)
    expect((await request(app).get(`/app/${GROUP}/media-list`).set('Authorization', after.token)).status).toBe(200)
    expect((await request(app).get(`/app/${GROUP}/media-list`).set('Authorization', before.token)).status).toBe(403)
  })
})

describe('the site super-admin', () => {

  it('gets every group permission without holding a role anywhere', async () => {
    process.env.T_USER1 = 'root'
    const { permissions } = await signIn('root')
    expect(permissions.groupPermissions[0].permissions).toEqual(permissionsList.groupPermissions)
    // ...except the marker that says "not user1", which is how the rest of the code tells them apart.
    expect(permissions.sitewidePermissions).not.toContain('non_user1_user')
  })

  it('marks everybody else as a non-user1 user', async () => {
    inGroupWithRoles(TEACHER, [])
    const { permissions } = await signIn(TEACHER)
    expect(permissions.sitewidePermissions).toContain('non_user1_user')
  })
})

describe('a role name that no longer exists on the group', () => {

  it('drops the stale role and keeps the rest of the member\'s permissions', async () => {
    // A user doc can name a role the group no longer has; that must not strip the user's other permissions.
    groups.set(GROUP, {
      _id: GROUP, groupName: GROUP, roles: [{ role: 'form-author', permissions: ['can_manage_forms'] }]
    })
    inGroupWithRoles(TEACHER, ['form-author', 'role-that-was-deleted'])

    const { permissions, token } = await signIn(TEACHER)
    expect(permissions.groupPermissions).toEqual([{ groupName: GROUP, permissions: ['can_manage_forms'] }])
    expect((await request(app).get(`/app/${GROUP}/forms`).set('Authorization', token)).status).toBe(200)
  })

  it('gives nothing when EVERY role the member holds is stale', async () => {
    groups.set(GROUP, { _id: GROUP, groupName: GROUP, roles: [] })
    inGroupWithRoles(TEACHER, ['gone'])
    const { permissions } = await signIn(TEACHER)
    expect(permissions.groupPermissions).toEqual([{ groupName: GROUP, permissions: [] }])
  })
})

describe('signing in to a group the user does not belong to', () => {

  it('mints NO entry for that group, so a membership-only door stays shut', async () => {
    // The user doc lists a DIFFERENT group. The resolution used to emit
    // `[{ groupName: <asked-for group>, permissions: [] }]` for it anyway, and belongsToGroup admits
    // on any groupPermissions entry whose name matches -- so asking was enough to become a member.
    users.set(TEACHER, { _id: TEACHER, username: TEACHER, groups: [{ groupName: 'group-elsewhere', roles: [] }] })
    const { status, permissions, token } = await signIn(TEACHER)
    expect(status).toBe(200)
    expect(permissions.groupPermissions).toEqual([])
    expect((await request(app).get(`/member-check/${GROUP}`).set('Authorization', token)).status).toBe(403)
  })

  it('still admits a member who holds no role in the group', async () => {
    inGroupWithRoles(TEACHER, [])
    const { token } = await signIn(TEACHER)
    expect((await request(app).get(`/member-check/${GROUP}`).set('Authorization', token)).status).toBe(200)
  })
})

describe('extending a session', () => {
  const { extendSession } = require('./auth.js')
  const extendApp = express()
  extendApp.use(bodyParser.json())
  extendApp.post('/extendSession', isAuthenticated, extendSession)
  const { decodeJWT } = require('./auth-utils')

  it('re-mints for the caller in the token, not the username in the body', async () => {
    process.env.T_USER1 = 'user1'
    inGroupWithRoles(TEACHER, [])
    const res = await request(extendApp).post('/extendSession')
      .set('Authorization', bareToken(TEACHER)).send({ username: 'user1' })
    expect(res.status).toBe(200)
    expect(res.body.username).toBe(TEACHER)
    expect(decodeJWT(res.body.data.token).username).toBe(TEACHER)
    expect(res.body.permissions.sitewidePermissions).not.toContain('can_manage_users')
  })

  // Audit run-1 #22: login refuses an inactive account, but a still-valid token could keep re-minting
  // itself forever. Deactivation must end the session at the next refresh.
  it('refuses to extend the session of a deactivated account', async () => {
    users.set(TEACHER, { _id: TEACHER, username: TEACHER, isActive: false, groups: [{ groupName: GROUP, roles: [] }] })
    const res = await request(extendApp).post('/extendSession').set('Authorization', bareToken(TEACHER))
    expect(res.status).toBe(401)
    expect(res.body.data).toBeUndefined()
  })

  it('refuses to re-mint group permissions for a deactivated account', async () => {
    users.set(TEACHER, { _id: TEACHER, username: TEACHER, isActive: false, groups: [{ groupName: GROUP, roles: [] }] })
    const res = await request(app).get(`/users/groupPermissionsByGroupName/${GROUP}`).set('Authorization', bareToken(TEACHER))
    expect(res.status).toBe(401)
    expect(res.body.data).toBeUndefined()
  })

  it('still re-mints group permissions for an active account', async () => {
    inGroupWithRoles(TEACHER, [])
    const res = await request(app).get(`/users/groupPermissionsByGroupName/${GROUP}`).set('Authorization', bareToken(TEACHER))
    expect(res.status).toBe(200)
    expect(res.body.data.token).toBeTruthy()
  })

  it('extends the caller\'s own session', async () => {
    inGroupWithRoles(TEACHER, [])
    const res = await request(extendApp).post('/extendSession')
      .set('Authorization', bareToken(TEACHER)).send({ username: TEACHER })
    expect(res.status).toBe(200)
    expect(decodeJWT(res.body.data.token).username).toBe(TEACHER)
  })
})

describe('adding a user to a group (audit run-1 #7)', () => {
  const addUserToGroup = require('./routes/group-add-user.js')
  const addApp = express()
  addApp.use(bodyParser.json())
  addApp.post('/groups/:groupName/addUserToGroup', isAuthenticated, permitOnGroupIf('can_manage_group_users'), addUserToGroup)

  // The route grants only roles the group defines; a real group document defines these.
  beforeEach(() => { groups.set(GROUP, { ...groups.get(GROUP), roles: [{ role: 'admin', permissions: [] }, { role: 'form-author', permissions: ['can_manage_forms'] }] }) })

  it('binds the stored membership to the group in the URL, whatever group the body names', async () => {
    users.set(TEACHER, { _id: TEACHER, username: TEACHER, groups: [] })
    const res = await request(addApp).post(`/groups/${GROUP}/addUserToGroup`).set('Authorization', adminToken)
      .send({ username: TEACHER, role: { groupName: 'group-someone-elses', roles: ['admin'] } })
    expect(res.status).toBe(200)
    expect(users.get(TEACHER).groups).toEqual([{ groupName: GROUP, roles: ['admin'] }])
  })

  it('updates the existing entry for the URL group instead of adding a second one', async () => {
    users.set(TEACHER, { _id: TEACHER, username: TEACHER, groups: [{ groupName: GROUP, roles: ['old'] }] })
    await request(addApp).post(`/groups/${GROUP}/addUserToGroup`).set('Authorization', adminToken)
      .send({ username: TEACHER, role: { groupName: GROUP, roles: ['form-author'] } })
    expect(users.get(TEACHER).groups).toEqual([{ groupName: GROUP, roles: ['form-author'] }])
  })

  it('refuses a body with no role list', async () => {
    users.set(TEACHER, { _id: TEACHER, username: TEACHER, groups: [] })
    const res = await request(addApp).post(`/groups/${GROUP}/addUserToGroup`).set('Authorization', adminToken)
      .send({ username: TEACHER, role: { groupName: GROUP } })
    expect(res.status).toBe(400)
    expect(users.get(TEACHER).groups).toEqual([])
  })
})
