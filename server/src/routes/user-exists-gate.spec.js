jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const fs = require('fs')
const path = require('path')
const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { permit } = require('../middleware/permitted.js')

/**
 * `GET /users/userExists/:username` — the username-availability probe. It takes the same `can_create_users` permission as the
 * registration screen and `POST /users/register-user`; tablets are unaffected. Self-registration needs its own rate-limited check, not this route re-opened.
 */

const tokenFor = (sitewidePermissions) =>
  createLoginJWT({ username: 'someone', permissions: { sitewidePermissions, groupPermissions: [] } })

const app = express()
app.use(express.json())
app.use(cookieParser())
app.get('/users/userExists/:username', isAuthenticated, permit(['can_create_users']),
  (req, res) => res.status(200).send({ statusCode: 200, data: false }))

const fire = (token) => {
  const req = request(app).get('/users/userExists/jane')
  return token ? req.set('Authorization', token) : req
}

describe('GET /users/userExists/:username is gated to people who may create a user', () => {

  // ADMIT FIRST — this probe runs on every keystroke of the registration form, and a gate that
  // refuses the person the screen is FOR passes every refusal test ever written.
  it('admits a caller holding can_create_users', async () => {
    expect((await fire(tokenFor(['can_create_users']))).status).toBe(200)
  })

  it('refuses a signed-in caller holding no sitewide permissions', async () => {
    expect((await fire(tokenFor([]))).status).toBe(403)
  })

  it('refuses a caller holding a DIFFERENT sitewide permission', async () => {
    expect((await fire(tokenFor(['can_view_users_list']))).status).toBe(403)
  })

  it('refuses an unauthenticated caller', async () => {
    expect((await fire(null)).status).toBe(401)
  })

  // The behavioural tests above prove the middleware; this proves it is actually MOUNTED, which is
  // the half that silently regresses when somebody edits the route table.
  it('is mounted with that gate in express-app.js', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
    const line = source.split('\n').find(l => l.includes("'/users/userExists/:username'"))

    expect(line).toBeDefined()
    expect(line).toContain('isAuthenticated')
    expect(line).toContain("permit(['can_create_users'])")
  })

})
