/**
 * The character rule on the server's web registration route: tests that the route applies the shared rule
 * (`shared/identity/username-rule.js`, re-exported as `username-policy.js`), not the rule itself.
 * - Creation only: no sign-in path and no existing account is touched.
 */

const posted = []
let exists = false

jest.mock('../src/auth.js', () => ({
  doesUserExist: jest.fn(async () => exists),
  hashPassword: jest.fn(async (p) => 'hashed:' + p),
  USERS_DB: { post: jest.fn(async (doc) => { posted.push(doc); return { ok: true, id: 'u1' } }) },
  isSuperAdmin: jest.fn(async () => false),
  findUserByUsername: jest.fn(async () => null),
  areCredentialsValid: jest.fn(async () => true)
}), { virtual: true })

jest.mock('../src/password-policy.js', () => ({ validatePassword: () => ({ ok: true }) }), { virtual: true })

const { registerUser } = require('./users.js')
const { USERNAME_RECIPE } = require('./username-policy')

function res () {
  const out = { code: 200, body: null }
  return {
    status (c) { out.code = c; return this },
    send (b) { out.body = b; return this },
    out
  }
}

describe('registerUser -- the username character rule', () => {

  beforeEach(() => { posted.length = 0; exists = false })

  // ADMIT FIRST. Every refusal below passes against a route that refuses everything; this is the
  // assertion that fails if it does.
  it('creates an ordinary username', async () => {
    const r = res()
    await registerUser({ body: { username: 'janedoe', password: 'Tangerine#2026' } }, r)

    expect(posted.length).toBe(1)
    expect(posted[0].username).toBe('janedoe')
    expect(r.out.code).toBe(200)
  })

  it('stores the folded form of a name typed with a space and a capital', async () => {
    const r = res()
    await registerUser({ body: { username: 'Jane Doe', password: 'Tangerine#2026' } }, r)

    expect(posted.length).toBe(1)
    expect(posted[0].username).toBe('jane_doe')
  })

  it('refuses a character that would reach a document id, and writes nothing', async () => {
    const r = res()
    await registerUser({ body: { username: 'jane/../doe', password: 'Tangerine#2026' } }, r)

    expect(r.out.code).toBe(400)
    // Finding 85(b): the route used to answer with the recipe alone, which was also its answer to a
    // two-letter name, a leading dot and an accented letter. It now names the character it refused,
    // and still carries the whole rule after it.
    expect(r.out.body.data).toBe('A username cannot contain the character "/". ' + USERNAME_RECIPE)
    expect(posted.length).toBe(0)
  })

  it('refuses a name shorter than the rule allows', async () => {
    const r = res()
    await registerUser({ body: { username: 'jd', password: 'Tangerine#2026' } }, r)

    expect(r.out.code).toBe(400)
    expect(posted.length).toBe(0)
  })

  it('refuses an empty username', async () => {
    const r = res()
    await registerUser({ body: { username: '   ', password: 'Tangerine#2026' } }, r)

    expect(r.out.code).toBe(400)
    expect(posted.length).toBe(0)
  })

  // The rule must not become the reason an existing account is re-created: the route's own
  // "already exists" branch still owns that decision.
  it('does not create when the user already exists', async () => {
    exists = true
    const r = res()
    await registerUser({ body: { username: 'janedoe', password: 'Tangerine#2026' } }, r)

    expect(posted.length).toBe(0)
  })
})

describe('registerUser -- audit run-1 #8 and #9', () => {
  const { doesUserExist } = require('../src/auth.js')
  beforeEach(() => { posted.length = 0; exists = false; doesUserExist.mockImplementation(async () => exists) })

  it('checks existence on the folded name it will store, so "User1" cannot become a second user1', async () => {
    doesUserExist.mockImplementation(async (u) => u === 'user1')
    const r = res()
    await registerUser({ body: { username: 'User1', password: 'Tangerine#2026' } }, r)
    expect(posted.length).toBe(0)
    expect(r.out.code).toBe(409)
  })

  it('stores only the registration fields -- never permissions, groups or ids from the body', async () => {
    const r = res()
    await registerUser({ body: {
      username: 'janedoe', password: 'Tangerine#2026', email: 'j@example.org', firstName: 'Jane', lastName: 'Doe',
      sitewidePermissions: ['can_manage_users'], groups: [{ groupName: 'g', roles: ['admin'] }], isActive: false, _id: 'org.couchdb.user:x'
    } }, r)
    expect(r.out.code).toBe(200)
    expect(posted[0]).toEqual({
      username: 'janedoe', password: 'hashed:Tangerine#2026', email: 'j@example.org', firstName: 'Jane', lastName: 'Doe',
      isActive: true, groups: []
    })
  })
})

describe('looking up another user (audit run-1 #23)', () => {
  const { findUserByUsername } = require('../src/auth.js')
  const { findOneUserByUsername, getUserGroupsRoute } = require('./users.js')
  const jane = { _id: 'jane', username: 'jane', email: 'j@example.org', firstName: 'Jane', lastName: 'Doe', password: 'hash',
    groups: [{ groupName: 'g1', roles: ['teacher'] }, { groupName: 'g2', roles: ['admin'] }] }
  const caller = (name, sitewidePermissions = [], groupPermissions = []) => ({ name, sitewidePermissions, groupPermissions })
  const ask = async (handler, user, username = 'jane') => { const r = res(); await handler({ params: { username }, user }, r); return r.out }
  beforeEach(() => findUserByUsername.mockImplementation(async (u) => (u === 'jane' ? JSON.parse(JSON.stringify(jane)) : null)))

  it('tells an ordinary session only the username', async () => {
    const out = await ask(findOneUserByUsername, caller('bob'))
    expect(out.code).toBe(200)
    expect(out.body.data).toEqual({ username: 'jane' })
  })

  it('gives the full record to a user editor (the edit-user screen)', async () => {
    const out = await ask(findOneUserByUsername, caller('bob', ['can_edit_users']))
    expect(out.body.data).toEqual({ _id: 'jane', username: 'jane', email: 'j@example.org', firstName: 'Jane', lastName: 'Doe', groups: jane.groups })
  })

  it('shows a group admin only the memberships of the groups they manage', async () => {
    const out = await ask(findOneUserByUsername, caller('bob', [], [{ groupName: 'g1', permissions: ['can_manage_group_users'] }]))
    expect(out.body.data).toEqual({ _id: 'jane', username: 'jane', groups: [{ groupName: 'g1', roles: ['teacher'] }] })
  })

  it('refuses another user\'s group list to an ordinary session', async () => {
    expect((await ask(getUserGroupsRoute, caller('bob'))).code).toBe(403)
  })

  it('lists your own groups', async () => {
    const out = await ask(getUserGroupsRoute, caller('jane'))
    expect(out.code).toBe(200)
    expect(out.body.map(g => g.attributes.name)).toEqual(['g1', 'g2'])
  })

  it('shows a group admin only the groups they manage', async () => {
    const out = await ask(getUserGroupsRoute, caller('bob', [], [{ groupName: 'g2', permissions: ['can_manage_group_users'] }]))
    expect(out.body.map(g => g.attributes.name)).toEqual(['g2'])
  })
})
