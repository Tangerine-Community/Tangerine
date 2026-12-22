/**
 * Cross-cutting security regression suite: JWT boundary, permission gating, credential parameter
 * injection, and server-side password policy. Handler/middleware level, no live CouchDB.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('./db.js', () => class FakeDB {
  async find () { return { docs: [] } }
  async createIndex () { return {} }
  async post (d) { return { id: 'x', ok: true } }
  async put (d) { return { id: 'x', ok: true } }
})

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')

const { createLoginJWT } = require('./auth-utils')
const isAuthenticated = require('./middleware/is-authenticated.js')
const { permit } = require('./middleware/permitted.js')

function protectedApp () {
  const app = express()
  app.use(cookieParser())
  app.use(express.json())
  app.get('/whoami', isAuthenticated, (req, res) => res.status(200).send({ name: req.user.name }))
  app.get('/admin-only', isAuthenticated, permit(['can_manage_users_site_wide_permissions']),
    (req, res) => res.status(200).send({ ok: true }))
  return app
}

const validToken = (perms = []) =>
  createLoginJWT({ username: 'alice', permissions: { sitewidePermissions: perms, groupPermissions: [] } })

describe('JWT auth boundary', () => {
  const app = protectedApp()

  it('401s a request with no token', async () => {
    expect((await request(app).get('/whoami')).status).toBe(401)
  })

  it('401s a garbage token', async () => {
    expect((await request(app).get('/whoami').set('authorization', 'not-a-jwt')).status).toBe(401)
  })

  it('401s a token forged with the wrong secret', async () => {
    const jwt = require('jsonwebtoken')
    const forged = jwt.sign({ username: 'attacker', permissions: {} }, 'attacker-secret', { issuer: 'Tangerine', expiresIn: '1h' })
    expect((await request(app).get('/whoami').set('authorization', forged)).status).toBe(401)
  })

  it('401s a tampered token (payload edited after signing)', async () => {
    const t = validToken()
    const parts = t.split('.')
    // Flip the last char of the payload segment — signature no longer matches.
    parts[1] = parts[1].slice(0, -1) + (parts[1].slice(-1) === 'A' ? 'B' : 'A')
    expect((await request(app).get('/whoami').set('authorization', parts.join('.'))).status).toBe(401)
  })

  it('200s a valid token and exposes the identity', async () => {
    const res = await request(app).get('/whoami').set('authorization', validToken())
    expect(res.status).toBe(200)
    expect(res.body.name).toBe('alice')
  })
})

describe('permission gating', () => {
  const app = protectedApp()

  it('403s a valid user lacking the required permission', async () => {
    const res = await request(app).get('/admin-only').set('authorization', validToken([]))
    expect(res.status).toBe(403)
  })

  it('200s a user holding the permission', async () => {
    const res = await request(app).get('/admin-only').set('authorization', validToken(['can_manage_users_site_wide_permissions']))
    expect(res.status).toBe(200)
  })
})

describe('credential parameter injection', () => {
  const { login } = require('./auth.js')

  const mockRes = () => {
    const res = {}
    res.status = jest.fn(() => res)
    res.send = jest.fn(() => res)
    return res
  }

  it('rejects a non-string (object) username before it reaches the DB selector', async () => {
    const res = mockRes()
    await login({ body: { username: { $gt: '' }, password: 'whatever' } }, res)
    expect(res.status).toHaveBeenCalledWith(400)
  })

  it('rejects a non-string password', async () => {
    const res = mockRes()
    await login({ body: { username: 'alice', password: { $ne: null } } }, res)
    expect(res.status).toHaveBeenCalledWith(400)
  })
})

describe('server-side password policy enforcement', () => {
  const { updateUser } = require('./users.js')

  const mockRes = () => {
    const res = {}
    res.status = jest.fn(() => res)
    res.send = jest.fn(() => res)
    return res
  }

  it('400s an updateUser that sets a weak password via the API', async () => {
    const res = mockRes()
    await updateUser({
      params: { username: 'alice' },
      body: { firstName: 'A', lastName: 'B', email: 'a@b.c', password: 'weak', confirmPassword: 'weak', updateUserPassword: true }
    }, res)
    expect(res.status).toHaveBeenCalledWith(400)
  })
})
