/**
 * Checks the roster throttle's default budgets when config.sh leaves both T_RATE_LIMIT_ROSTER_* empty, as start.sh passes them.
 */

process.env.T_RATE_LIMIT_DISABLED = ''
delete process.env.T_RATE_LIMIT_WINDOW_MS
process.env.T_RATE_LIMIT_ROSTER_WRITE_MAX = ''
process.env.T_RATE_LIMIT_ROSTER_READ_MAX = ''

const express = require('express')
const request = require('supertest')
const { rosterWriteLimiter, rosterReadLimiter } = require('./rate-limit-auth.js')

const app = express()
app.use((req, res, next) => {
  Object.defineProperty(req, 'ip', { value: '203.0.113.9', configurable: true })
  req.user = { name: 'defaults-user' }
  next()
})
app.use((req, res, next) => (req.method === 'GET' ? rosterReadLimiter : rosterWriteLimiter)(req, res, next))
app.get('/r', (req, res) => res.send({ ok: true }))
app.post('/r', (req, res) => res.send({ ok: true }))

describe('roster throttle defaults', () => {
  it('allows 90 roster writes per window, per user', async () => {
    const res = await request(app).post('/r')
    expect(res.status).toBe(200)
    expect(res.headers['ratelimit-limit']).toBe('90')
  })

  it('allows 900 roster reads per window, per user', async () => {
    const res = await request(app).get('/r')
    expect(res.status).toBe(200)
    expect(res.headers['ratelimit-limit']).toBe('900')
  })
})
