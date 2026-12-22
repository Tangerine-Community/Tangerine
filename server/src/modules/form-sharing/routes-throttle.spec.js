/**
 * The form-sharing throttle, in its own file: limiters are built when rate-limit-auth.js is first required,
 * so the maxima must be set before that, and routes.spec.js fires dozens of requests as one user.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

process.env.T_RATE_LIMIT_DISABLED = ''
process.env.T_RATE_LIMIT_FORM_SHARING_READ_MAX = '2'
process.env.T_RATE_LIMIT_FORM_SHARING_WRITE_MAX = '1'

const request = require('supertest')
const express = require('express')
const { createLoginJWT } = require('../../auth-utils')
const routes = require('./routes')

const GROUP = 'group-sunrise'
const tokenFor = (username) => createLoginJWT({
  username,
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: GROUP, permissions: ['can_view_shared_forms', 'can_manage_form_sharing'] }] }
})
const ANN = tokenFor('ann')
const BEN = tokenFor('ben')

let app
beforeAll(() => {
  app = express()
  // Not loopback: the limiter skips loopback, on purpose, for the server's own self-calls.
  app.use((req, res, next) => { Object.defineProperty(req, 'ip', { value: '203.0.113.5', configurable: true }); next() })
  routes.register(app, { isEnabled: async () => true, env: {} })
})

const url = `/api/v1/${GROUP}/form-sharing`

it('budgets reads per user and answers 429 in the module\'s error shape', async () => {
  expect((await request(app).get(`${url}/permissions`).set('Authorization', ANN)).status).toBe(200)
  expect((await request(app).get(`${url}/permissions`).set('Authorization', ANN)).status).toBe(200)
  const third = await request(app).get(`${url}/permissions`).set('Authorization', ANN)
  expect(third.status).toBe(429)
  expect(third.body).toEqual({ ok: false, code: 'FORM_SHARING_RATE_LIMITED', message: expect.stringMatching(/wait a few minutes/) })
  // Another person behind the same address keeps their own budget.
  expect((await request(app).get(`${url}/permissions`).set('Authorization', BEN)).status).toBe(200)
})

it('budgets writes separately and more tightly', async () => {
  expect((await request(app).post(`${url}/connections`).set('Authorization', BEN).send({})).status).toBe(400)
  expect((await request(app).post(`${url}/connections`).set('Authorization', BEN).send({})).status).toBe(429)
})
