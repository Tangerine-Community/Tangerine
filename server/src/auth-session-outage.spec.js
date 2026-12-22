/**
 * An unreadable users/groups database is an outage: login and extendSession answer
 * 503 { error: 'users_db_unavailable' } and set no cookie, never 401 or an empty-permission session.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} } }))
const mockUsers = { find: jest.fn() }
const mockGroups = { get: jest.fn() }
jest.mock('./db.js', () => function FakeDB (name) {
  if (name === 'users') return { find: (...a) => mockUsers.find(...a), createIndex: async () => ({}) }
  return { get: (...a) => mockGroups.get(...a) }
})
jest.mock('bcryptjs', () => ({ compare: async (p, h) => p === h, genSalt: async () => 's', hash: async (p) => p }))
const { login, extendSession } = require('./auth')

const DOWN = Object.assign(new Error('couch down'), { status: 500 })
const USER = { username: 'amina', password: 'pw', sitewidePermissions: [], groups: [{ groupName: 'g1', roles: ['Member'] }] }
const GROUP = { _id: 'g1', roles: [{ role: 'Member', permissions: ['can_access_forms'] }] }

function fakeRes () {
  const res = { statusCode: 200, body: undefined, cookies: [] }
  res.status = (c) => { res.statusCode = c; return res }
  res.send = (b) => { res.body = b; return res }
  res.cookie = (...a) => { res.cookies.push(a); return res }
  res.setHeader = () => res
  res.append = () => res
  return res
}

beforeEach(() => {
  mockUsers.find.mockReset()
  mockGroups.get.mockReset()
})

describe('login', () => {
  it('a users database outage answers 503, not 401 Invalid Credentials', async () => {
    mockUsers.find.mockRejectedValue(DOWN)
    const res = fakeRes()
    await login({ body: { username: 'amina', password: 'pw' } }, res)
    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({ error: 'users_db_unavailable' })
    expect(res.cookies).toHaveLength(0)
  })

  it('ADMIT: valid credentials sign in', async () => {
    mockUsers.find.mockResolvedValue({ docs: [USER] })
    const res = fakeRes()
    await login({ body: { username: 'amina', password: 'pw' } }, res)
    expect(res.statusCode).toBe(200)
  })

  it('a wrong password is still 401', async () => {
    mockUsers.find.mockResolvedValue({ docs: [USER] })
    const res = fakeRes()
    await login({ body: { username: 'amina', password: 'nope' } }, res)
    expect(res.statusCode).toBe(401)
  })
})

describe('extendSession', () => {
  const req = (groupPermissions = [{ groupName: 'g1', permissions: [] }]) => ({ user: { name: 'amina', groupPermissions } })

  it('a users database outage answers 503 and mints nothing', async () => {
    mockUsers.find.mockRejectedValue(DOWN)
    const res = fakeRes()
    await extendSession(req(), res)
    expect(res.statusCode).toBe(503)
    expect(res.body).toEqual({ error: 'users_db_unavailable' })
    expect(res.cookies).toHaveLength(0)
  })

  it('a groups database outage answers 503 instead of a session with no permissions', async () => {
    mockUsers.find.mockResolvedValue({ docs: [USER] })
    mockGroups.get.mockRejectedValue(DOWN)
    const res = fakeRes()
    await extendSession(req(), res)
    expect(res.statusCode).toBe(503)
    expect(res.cookies).toHaveLength(0)
  })

  it('ADMIT: re-mints the session with the group permissions', async () => {
    mockUsers.find.mockResolvedValue({ docs: [USER] })
    mockGroups.get.mockResolvedValue(GROUP)
    const res = fakeRes()
    await extendSession(req(), res)
    expect(res.statusCode).toBe(200)
    expect(res.body.permissions.groupPermissions[0].permissions).toEqual(['can_access_forms'])
  })

  it('ADMIT: a sitewide-only session re-mints too', async () => {
    mockUsers.find.mockResolvedValue({ docs: [USER] })
    const res = fakeRes()
    await extendSession(req([]), res)
    expect(res.statusCode).toBe(200)
  })
})
