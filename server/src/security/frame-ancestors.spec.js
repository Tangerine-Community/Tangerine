const express = require('express')
const helmet = require('helmet')
const request = require('supertest')
const { allowListedFraming } = require('./same-origin.js')

function appWith (corsValue) {
  if (corsValue === undefined) { delete process.env.T_CORS_ALLOWED_ORIGINS } else { process.env.T_CORS_ALLOWED_ORIGINS = corsValue }
  const app = express()
  app.use(helmet({ contentSecurityPolicy: false, crossOriginEmbedderPolicy: false, crossOriginResourcePolicy: false }))
  app.use('/releases/', allowListedFraming)
  app.get('/releases/prod/pwas/g/', (req, res) => res.send('app'))
  app.get('/editor/', (req, res) => res.send('editor'))
  return app
}

describe('framing of released apps follows T_CORS_ALLOWED_ORIGINS', () => {
  const before = process.env.T_CORS_ALLOWED_ORIGINS
  afterAll(() => {
    if (before === undefined) { delete process.env.T_CORS_ALLOWED_ORIGINS } else { process.env.T_CORS_ALLOWED_ORIGINS = before }
  })

  it('lets a listed origin frame a released app', async () => {
    const res = await request(appWith('["https://childhoodcostdata.org"]')).get('/releases/prod/pwas/g/')
    expect(res.status).toBe(200)
    expect(res.headers['x-frame-options']).toBeUndefined()
    expect(res.headers['content-security-policy']).toBe("frame-ancestors 'self' https://childhoodcostdata.org")
  })

  it('does not let the APK WebView origins frame the app', async () => {
    const res = await request(appWith('["https://childhoodcostdata.org"]')).get('/releases/prod/pwas/g/')
    expect(res.headers['content-security-policy']).not.toContain('localhost')
  })

  it('keeps SAMEORIGIN on released apps when no origin is listed', async () => {
    const res = await request(appWith(undefined)).get('/releases/prod/pwas/g/')
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN')
    expect(res.headers['content-security-policy']).toBeUndefined()
  })

  it('keeps SAMEORIGIN outside /releases/ even with a listed origin', async () => {
    const res = await request(appWith('["https://childhoodcostdata.org"]')).get('/editor/')
    expect(res.headers['x-frame-options']).toBe('SAMEORIGIN')
  })

  it('drops entries that are not a bare origin', async () => {
    const res = await request(appWith('["*", "https://a.example/path", "https://b.example; script-src *", "https://ok.example"]')).get('/releases/prod/pwas/g/')
    expect(res.headers['content-security-policy']).toBe("frame-ancestors 'self' https://ok.example")
  })

  it('is mounted on /releases/ before the static release files in express-app.js', () => {
    const src = require('fs').readFileSync(require.resolve('../express-app.js'), 'utf8')
    const mount = src.indexOf("app.use('/releases/', allowListedFraming)")
    const files = src.indexOf("app.use('/releases/', express.static(")
    expect(mount).toBeGreaterThan(-1)
    expect(mount).toBeLessThan(files)
  })
})
