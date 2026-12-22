/**
 * The httpOnly session cookie: login/extend set it (httpOnly, Path=/, SameSite), is-authenticated accepts it,
 * an expired token is 401, and logout expires it server-side.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('./db.js', () => class FakeDB {
  async find () { return { docs: [] } }
  async createIndex () { return {} }
})

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')

const { createLoginJWT, setAuthCookie, clearAuthCookie, tokenExpiry } = require('./auth-utils')

const capturingRes = () => {
  const res = { cookies: [], cleared: [] }
  res.cookie = jest.fn((name, value, opts) => { res.cookies.push({ name, value, opts }); return res })
  res.clearCookie = jest.fn((name, opts) => { res.cleared.push({ name, opts }); return res })
  res.status = jest.fn(() => res)
  res.send = jest.fn(() => res)
  return res
}

describe('auth cookie helpers', () => {
  it('setAuthCookie sets an httpOnly, Path=/, SameSite cookie carrying the token', () => {
    const token = createLoginJWT({ username: 'alice', permissions: {} })
    const res = capturingRes()
    setAuthCookie(res, token)
    expect(res.cookies).toHaveLength(1)
    const { name, value, opts } = res.cookies[0]
    expect(name).toBe('Authorization')
    expect(value).toBe(token)
    expect(opts.httpOnly).toBe(true)
    expect(opts.path).toBe('/')
    expect(opts.sameSite).toBe('lax')
    // A maxAge derived from the token's own lifetime (default 1h = 3600000ms).
    expect(opts.maxAge).toBe(3600000)
  })

  it('tokenExpiry returns the exp claim in ms', () => {
    const token = createLoginJWT({ username: 'alice', permissions: {} })
    const exp = tokenExpiry(token)
    expect(typeof exp).toBe('number')
    // ~1h out from now.
    expect(exp).toBeGreaterThan(Date.now())
    expect(exp).toBeLessThan(Date.now() + 3700000)
  })

  it('clearAuthCookie clears the cookie with a matching path', () => {
    const res = capturingRes()
    clearAuthCookie(res)
    expect(res.cleared).toHaveLength(1)
    expect(res.cleared[0].name).toBe('Authorization')
    expect(res.cleared[0].opts.path).toBe('/')
  })
})

describe('is-authenticated reads the cookie, not only the header', () => {
  const isAuthenticated = require('./middleware/is-authenticated.js')
  const app = express()
  app.use(cookieParser())
  app.get('/whoami', isAuthenticated, (req, res) => res.status(200).send({ name: req.user.name }))

  const token = createLoginJWT({ username: 'alice', permissions: { sitewidePermissions: [], groupPermissions: [] } })

  it('200s when the token arrives as the Authorization cookie', async () => {
    const res = await request(app).get('/whoami').set('Cookie', `Authorization=${token}`)
    expect(res.status).toBe(200)
    expect(res.body.name).toBe('alice')
  })

  it('still 401s when no cookie and no header are present', async () => {
    expect((await request(app).get('/whoami')).status).toBe(401)
  })
})

describe('an expired token is rejected', () => {
  it('401s a token whose exp has passed', async () => {
    await jest.isolateModulesAsync(async () => {
      process.env.T_JWT_EXPIRES_IN = '-1s' // already expired the instant it is signed
      const { createLoginJWT: mint } = require('./auth-utils')
      const isAuth = require('./middleware/is-authenticated.js')
      const app = express()
      app.use(cookieParser())
      app.get('/whoami', isAuth, (req, res) => res.status(200).send({ ok: true }))
      const expired = mint({ username: 'alice', permissions: {} })
      const res = await request(app).get('/whoami').set('Cookie', `Authorization=${expired}`)
      expect(res.status).toBe(401)
      delete process.env.T_JWT_EXPIRES_IN
    })
  })
})

describe('POST /login sets the session cookie end to end', () => {
  const { login } = require('./auth.js')
  const app = express()
  app.use(express.json())
  app.post('/login', login)

  beforeAll(() => { process.env.T_USER1 = 'superadmin'; process.env.T_USER1_PASSWORD = 'Sup3rSecret1' })
  afterAll(() => { delete process.env.T_USER1; delete process.env.T_USER1_PASSWORD })

  it('returns 200, an httpOnly Authorization cookie, and an exp in the body', async () => {
    const res = await request(app).post('/login').send({ username: 'superadmin', password: 'Sup3rSecret1' })
    expect(res.status).toBe(200)
    const setCookie = (res.headers['set-cookie'] || []).join(';')
    expect(setCookie).toMatch(/Authorization=/)
    expect(setCookie).toMatch(/HttpOnly/i)
    expect(setCookie).toMatch(/Path=\//)
    expect(typeof res.body.exp).toBe('number')
  })

  it('401s wrong credentials and sets no cookie', async () => {
    const res = await request(app).post('/login').send({ username: 'superadmin', password: 'wrong' })
    expect(res.status).toBe(401)
    expect(res.headers['set-cookie']).toBeUndefined()
  })
})

describe('logout expires the cookie', () => {
  const { logout } = require('./auth.js')
  it('calls clearCookie and returns 200', async () => {
    const res = capturingRes()
    await logout({}, res)
    expect(res.clearCookie).toHaveBeenCalledWith('Authorization', expect.objectContaining({ path: '/' }))
    expect(res.status).toHaveBeenCalledWith(200)
  })
})

// SameSite=lax still sends the cookie on a cross-site top-level GET navigation, which carries no Origin
// header, so the origin check never fires; Nest @All handlers answer GET, including deletes.
describe('a cross-site navigation cannot spend the session cookie', () => {
  const isAuthenticated = require('./middleware/is-authenticated.js')
  const app = express()
  app.use(cookieParser())
  app.all('/act', isAuthenticated, (req, res) => res.status(200).send({ name: req.user.name }))
  const token = createLoginJWT({ username: 'alice', permissions: { sitewidePermissions: [], groupPermissions: [] } })
  const get = (headers) => {
    let r = request(app).get('/act').set('Cookie', `Authorization=${token}`)
    Object.entries(headers).forEach(([k, v]) => { r = r.set(k, v) })
    return r
  }

  it('refuses a cookie GET that the browser marks cross-site', async () => {
    const res = await get({ 'Sec-Fetch-Site': 'cross-site', 'Sec-Fetch-Mode': 'navigate' })
    expect(res.status).toBe(403)
    expect(res.body.error).toBe('forbidden_origin')
  })

  it('admits the editor itself (same-origin)', async () => {
    expect((await get({ 'Sec-Fetch-Site': 'same-origin' })).status).toBe(200)
  })

  it('admits a typed URL or bookmark (none)', async () => {
    expect((await get({ 'Sec-Fetch-Site': 'none', 'Sec-Fetch-Mode': 'navigate' })).status).toBe(200)
  })

  it('admits a client that sends no fetch metadata (curl, older browsers)', async () => {
    expect((await get({})).status).toBe(200)
  })

  it('admits a cross-site request from an allowed origin (the APK WebView)', async () => {
    expect((await get({ 'Sec-Fetch-Site': 'cross-site', Origin: 'https://localhost' })).status).toBe(200)
  })

  it('a header token is not ambient, so cross-site metadata does not matter', async () => {
    const res = await request(app).get('/act').set('Authorization', token).set('Sec-Fetch-Site', 'cross-site')
    expect(res.status).toBe(200)
  })
})
