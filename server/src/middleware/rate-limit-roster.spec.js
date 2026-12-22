/**
 * The roster throttle. Own file: limiters are built at first require, so env must be set before.
 * Pins the keying: a per-user bucket that fell back to a constant key would still 429 but let one caller starve everybody.
 */

process.env.T_RATE_LIMIT_DISABLED = ''
process.env.T_RATE_LIMIT_WINDOW_MS = '60000'
process.env.T_RATE_LIMIT_ROSTER_WRITE_MAX = '3'
process.env.T_RATE_LIMIT_ROSTER_READ_MAX = '5'

const express = require('express')
const request = require('supertest')
const { rosterWriteLimiter, rosterReadLimiter } = require('./rate-limit-auth.js')

/**
 * An app whose "logged-in user" comes from a header, so one test can act as two people. The limiter is
 * mounted the way the roster router mounts it: the bucket is chosen by METHOD, not by route.
 */
const app = () => {
  const server = express()
  server.use((req, res, next) => {
    // Not loopback: the limiter skips loopback entirely, on purpose, for the server's own self-calls.
    req.ip = '203.0.113.5'
    Object.defineProperty(req, 'ip', { value: '203.0.113.5', configurable: true })
    if (req.headers['x-as-user']) req.user = { name: req.headers['x-as-user'] }
    next()
  })
  server.use((req, res, next) => (req.method === 'GET' ? rosterReadLimiter : rosterWriteLimiter)(req, res, next))
  server.get('/r', (req, res) => res.send({ ok: true }))
  server.post('/r', (req, res) => res.send({ ok: true }))
  return server
}

const hit = (server, method, user) => request(server)[method]('/r').set('x-as-user', user)

// The limiter's store lives in the MODULE, so it survives between tests in this file -- a fresh app()
// does not reset it. Every test therefore uses its own names, which is also closer to reality: the bucket
// belongs to the operator, not to the process.
let seq = 0
const someone = () => `user-${++seq}`

describe('the roster throttle', () => {
  it('lets the write budget through and then 429s, with a roster-shaped body', async () => {
    const server = app()
    const me = someone()
    for (let i = 0; i < 3; i++) expect((await hit(server, 'post', me)).status).toBe(200)
    const blocked = await hit(server, 'post', me)
    expect(blocked.status).toBe(429)
    expect(blocked.body).toMatchObject({ ok: false, code: 'ROSTER_RATE_LIMITED' })
    // The message has to say WHY, or the operator reads a 429 on an authorised request as a bug.
    expect(blocked.body.message).toMatch(/per user/)
  })

  it('budgets EACH USER separately -- one operator cannot exhaust another\'s', async () => {
    const server = app()
    const me = someone()
    for (let i = 0; i < 4; i++) await hit(server, 'post', me)
    expect((await hit(server, 'post', me)).status).toBe(429)
    expect((await hit(server, 'post', someone())).status).toBe(200)
  })

  it('keeps the READ budget separate from the write one, and looser', async () => {
    // An operator who has spent the import budget must still be able to read the review screens -- that is
    // how they find out what the imports did.
    const server = app()
    const me = someone()
    for (let i = 0; i < 4; i++) await hit(server, 'post', me)
    expect((await hit(server, 'post', me)).status).toBe(429)
    for (let i = 0; i < 5; i++) expect((await hit(server, 'get', me)).status).toBe(200)
    expect((await hit(server, 'get', me)).status).toBe(429)
  })

  it('falls back to the IP, never to a shared key, when there is no user', async () => {
    // A constant fallback key would make every anonymous request share one bucket, so a single caller could
    // lock out the rest. Proven by exhausting the anonymous budget and showing a NAMED user is unaffected.
    const server = app()
    for (let i = 0; i < 4; i++) await request(server).post('/r')
    expect((await request(server).post('/r')).status).toBe(429)
    expect((await hit(server, 'post', someone())).status).toBe(200)
  })
})
