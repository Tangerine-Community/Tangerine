/**
 * POST /groups/:groupName/addUserToGroup: a can_manage_group_users holder may grant any role the group defines;
 * an undefined role name is refused. Database mock keyed `<dbName>/<docId>`.
 */
const users = new Map()
jest.mock('../auth.js', () => ({
  findUserByUsername: async (name) => users.has(name) ? JSON.parse(JSON.stringify(users.get(name))) : null,
  USERS_DB: { put: async (doc) => { users.set(doc.username, doc); return { ok: true } } }
}))
const docs = new Map()
jest.mock('../db.js', () => function DB (name) {
  return {
    get: async (id) => {
      if (docs.has(`${name}/${id}`)) return docs.get(`${name}/${id}`)
      throw Object.assign(new Error('missing'), { status: 404 })
    }
  }
})

const addUserToGroup = require('./group-add-user.js')
const G = 'group-g'
const MANAGER_PERMS = ['can_manage_group_users', 'can_access_forms']

function call (caller, body) {
  const out = { status: 200 }
  const res = { status (c) { out.status = c; return this }, send (b) { out.body = b; return this }, sendStatus (c) { out.status = c; return this } }
  return addUserToGroup({ params: { groupName: G }, body, user: caller }, res).then(() => out)
}
const manager = { name: 'mgr', groupPermissions: [{ groupName: G, permissions: MANAGER_PERMS }] }

beforeEach(() => {
  users.clear(); docs.clear()
  docs.set(`groups/${G}`, { _id: G, roles: [
    { role: 'Admin', permissions: ['can_manage_group_users', 'can_access_forms', 'can_access_releases'] },
    { role: 'Member', permissions: ['can_access_forms'] },
    { role: 'Manager', permissions: MANAGER_PERMS }
  ] })
  users.set('teacher', { username: 'teacher', groups: [] })
  users.set('boss', { username: 'boss', groups: [{ groupName: G, roles: ['Admin'] }] })
})

test('admit: a manager adds a user as Member', async () => {
  const out = await call(manager, { username: 'teacher', role: { roles: ['Member'] } })
  expect(out.status).toBe(200)
  expect(users.get('teacher').groups).toEqual([{ groupName: G, roles: ['Member'] }])
})

test('admit: a manager grants Admin', async () => {
  const out = await call(manager, { username: 'teacher', role: { roles: ['Admin'] } })
  expect(out.status).toBe(200)
  expect(users.get('teacher').groups).toEqual([{ groupName: G, roles: ['Admin'] }])
})

test('admit: a manager grants Admin to themselves', async () => {
  users.set('mgr', { username: 'mgr', groups: [{ groupName: G, roles: ['Manager'] }] })
  const out = await call(manager, { username: 'mgr', role: { roles: ['Admin'] } })
  expect(out.status).toBe(200)
  expect(users.get('mgr').groups).toEqual([{ groupName: G, roles: ['Admin'] }])
})

test('admit: a manager changes the roles of an Admin', async () => {
  const out = await call(manager, { username: 'boss', role: { roles: ['Member'] } })
  expect(out.status).toBe(200)
  expect(users.get('boss').groups).toEqual([{ groupName: G, roles: ['Member'] }])
})

test('admit: a super admin grants Admin', async () => {
  const out = await call({ name: 'root', isSuperAdmin: true }, { username: 'teacher', role: { roles: ['Admin'] } })
  expect(out.status).toBe(200)
})

test('refuses a role name the group does not define', async () => {
  const out = await call(manager, { username: 'teacher', role: { roles: ['Ghost'] } })
  expect(out.status).toBe(400)
  expect(users.get('teacher').groups).toEqual([])
})


test('admit: a super admin updating a legacy `name` entry leaves exactly one entry for the group', async () => {
  users.set('old', { username: 'old', groups: [{ name: G, roles: ['Member'] }, { groupName: 'group-x', roles: ['Member'] }] })
  const out = await call({ name: 'root', isSuperAdmin: true }, { username: 'old', role: { roles: ['Admin'] } })
  expect(out.status).toBe(200)
  expect(users.get('old').groups).toEqual([{ groupName: G, roles: ['Admin'] }, { groupName: 'group-x', roles: ['Member'] }])
})
