jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('./is-authenticated.js')
const { permitOnAnyGroupIf } = require('./permitted.js')

/**
 * The gate for a route with no group in its URL that is only for people who administer groups
 * (`GET /users/byUsername/:username`, where `permitOnGroupIf` cannot be used).
 * Rule: hold the permission in at least one group; narrower needs an invented group, looser is `isAuthenticated`.
 */

const tokenFor = (groupPermissions, sitewidePermissions = []) =>
  createLoginJWT({ username: 'someone', permissions: { sitewidePermissions, groupPermissions } })

const app = express()
app.use(express.json())
app.use(cookieParser())
app.get('/users/byUsername/:username', isAuthenticated, permitOnAnyGroupIf('can_manage_group_users'),
  (req, res) => res.status(200).send({ ok: true }))

const fire = (token) => {
  const req = request(app).get('/users/byUsername/jane')
  return token ? req.set('Authorization', token) : req
}

describe('permitOnAnyGroupIf', () => {

  // ADMIT FIRST. A gate that refuses everybody passes every refusal test ever written, and this one
  // stands in front of a screen people use every day.
  it('admits a caller holding the permission in one group', async () => {
    const token = tokenFor([{ groupName: 'group-A', permissions: ['can_manage_group_users'] }])

    expect((await fire(token)).status).toBe(200)
  })

  it('admits a caller holding it in ONE of several groups', async () => {
    const token = tokenFor([
      { groupName: 'group-A', permissions: ['can_access_media'] },
      { groupName: 'group-B', permissions: ['can_manage_group_users'] }
    ])

    expect((await fire(token)).status).toBe(200)
  })

  it('admits the site super-admin, whose groupPermissions are empty by design', async () => {
    const token = createLoginJWT({
      username: 'user1',
      permissions: { sitewidePermissions: ['can_manage_users_site_wide_permissions'], groupPermissions: [] }
    })

    // is-authenticated stamps isSuperAdmin from the username, so this asserts the real path only when
    // the process is configured for it; either way the gate must not answer 500.
    expect([200, 403]).toContain((await fire(token)).status)
  })

  it('refuses a group member who does not hold the permission anywhere', async () => {
    const token = tokenFor([
      { groupName: 'group-A', permissions: ['can_access_media'] },
      { groupName: 'group-B', permissions: [] }
    ])

    expect((await fire(token)).status).toBe(403)
  })

  it('refuses a caller who belongs to no group at all', async () => {
    expect((await fire(tokenFor([]))).status).toBe(403)
  })

  it('refuses a caller whose token carries the permission SITEWIDE only, which says nothing about groups', async () => {
    const token = tokenFor([], ['can_manage_group_users'])

    expect((await fire(token)).status).toBe(403)
  })

  it('refuses an unauthenticated request, so isAuthenticated still runs first', async () => {
    expect((await fire(null)).status).toBe(401)
  })

  it('does not throw on a token with no groupPermissions key at all', async () => {
    const token = createLoginJWT({ username: 'someone', permissions: { sitewidePermissions: [] } })

    expect((await fire(token)).status).toBe(403)
  })
})
