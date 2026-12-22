/**
 * The brute-force throttle. Proves the login limiter actually blocks after the window budget is spent,
 * that the reset limiter is independent, and that T_RATE_LIMIT_DISABLED turns it into a pass-through
 * (so a load test / dev rig can opt out without a code change).
 */
const request = require('supertest')
const express = require('express')

function appWith (envOverrides) {
  jest.resetModules()
  const saved = {}
  for (const k of Object.keys(envOverrides)) { saved[k] = process.env[k]; process.env[k] = envOverrides[k] }
  const { authLimiter, resetLimiter } = require('./rate-limit-auth.js')
  const app = express()
  // Trust the forwarded IP so a test can present a non-loopback client (the limiter exempts loopback,
  // which is where the server's own internal self-logins come from).
  app.set('trust proxy', true)
  app.post('/login', authLimiter, (req, res) => res.status(200).send({ ok: true }))
  app.post('/reset', resetLimiter, (req, res) => res.status(200).send({ ok: true }))
  const restore = () => { for (const k of Object.keys(saved)) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k] } }
  return { app, restore }
}

describe('auth rate limiting', () => {
  it('blocks login attempts past the per-window max with 429', async () => {
    const { app, restore } = appWith({ T_RATE_LIMIT_MAX: '3', T_RATE_LIMIT_WINDOW_MS: '60000', T_RATE_LIMIT_DISABLED: 'false' })
    try {
      for (let i = 0; i < 3; i++) {
        const ok = await request(app).post('/login').set('X-Forwarded-For', '1.2.3.4').send({})
        expect(ok.status).toBe(200)
      }
      const blocked = await request(app).post('/login').set('X-Forwarded-For', '1.2.3.4').send({})
      expect(blocked.status).toBe(429)
    } finally { restore() }
  })

  it('exempts loopback (the server\'s own internal self-login) from the budget', async () => {
    const { app, restore } = appWith({ T_RATE_LIMIT_MAX: '2', T_RATE_LIMIT_WINDOW_MS: '60000', T_RATE_LIMIT_DISABLED: 'false' })
    try {
      // No X-Forwarded-For → req.ip is loopback (127.0.0.1) → never throttled, however many attempts.
      for (let i = 0; i < 6; i++) {
        expect((await request(app).post('/login').send({})).status).toBe(200)
      }
    } finally { restore() }
  })

  it('reset limiter has its own independent budget', async () => {
    const { app, restore } = appWith({ T_RATE_LIMIT_MAX: '1', T_RATE_LIMIT_RESET_MAX: '2', T_RATE_LIMIT_WINDOW_MS: '60000', T_RATE_LIMIT_DISABLED: 'false' })
    try {
      // Spend the whole login budget (max 1) — reset must still be usable. Non-loopback client so the
      // throttle actually applies.
      const xff = (p) => request(app).post(p).set('X-Forwarded-For', '5.6.7.8').send({})
      await xff('/login')
      expect((await xff('/login')).status).toBe(429)
      expect((await xff('/reset')).status).toBe(200)
      expect((await xff('/reset')).status).toBe(200)
      expect((await xff('/reset')).status).toBe(429)
    } finally { restore() }
  })

  it('is a pass-through when T_RATE_LIMIT_DISABLED=true', async () => {
    const { app, restore } = appWith({ T_RATE_LIMIT_MAX: '1', T_RATE_LIMIT_DISABLED: 'true' })
    try {
      for (let i = 0; i < 5; i++) {
        expect((await request(app).post('/login').send({})).status).toBe(200)
      }
    } finally { restore() }
  })
})
