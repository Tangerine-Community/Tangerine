/**
 * The CSRF check belongs where the ambient cookie is accepted (`middleware/is-authenticated.js`), once for every route behind it,
 * since a `text/plain` POST is not preflighted. A credential in the `Authorization` header is exempt (not ambient).
 */
const fs = require('fs')
const path = require('path')
const { createLoginJWT } = require('../auth-utils.js')

const isAuthenticated = require('../middleware/is-authenticated.js')

const OWN = 'https://pro.ddev.site'

// The signing secret is generated per process by auth-utils, so a token has to be minted through it.
const tokenFor = (username) => createLoginJWT({ username, permissions: { sitewidePermissions: [], groupPermissions: [] } })

const request = ({ cookieToken, headerToken, origin, fetchSite, method = 'POST', host = 'pro.ddev.site', protocol = 'https' }) => ({
  url: '/api/group-x/doc-1',
  originalUrl: '/api/group-x/doc-1',
  method,
  protocol,
  headers: headerToken ? { authorization: headerToken } : {},
  cookies: cookieToken ? { Authorization: cookieToken } : {},
  get: (name) => {
    const key = String(name).toLowerCase()
    if (key === 'origin') { return origin }
    if (key === 'sec-fetch-site') { return fetchSite }
    if (key === 'host') { return host }
    return undefined
  },
  app: { get: () => false }
})

const response = () => {
  const res = { statusCode: null, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}

describe('cookie-authenticated routes refuse a foreign origin', () => {
  it('refuses a cookie-authenticated POST from a hostile origin', () => {
    const res = response()
    let passed = false
    isAuthenticated(request({ cookieToken: tokenFor('admin'), origin: 'https://evil.example.com' }), res, () => { passed = true })
    expect(passed).toBe(false)
    expect(res.statusCode).toBe(403)
    expect(res.body.error).toBe('forbidden_origin')
  })

  it('refuses an origin that merely has this server as a prefix', () => {
    // `https://pro.ddev.site.evil.com` passes any `startsWith`/`indexOf` test.
    const res = response()
    let passed = false
    isAuthenticated(request({ cookieToken: tokenFor('admin'), origin: `${OWN}.evil.com` }), res, () => { passed = true })
    expect(passed).toBe(false)
    expect(res.statusCode).toBe(403)
  })

  it('allows the server its own origin', () => {
    let passed = false
    isAuthenticated(request({ cookieToken: tokenFor('admin'), origin: OWN }), response(), () => { passed = true })
    expect(passed).toBe(true)
  })

  it('allows a GET with no Origin and no fetch metadata (old-browser fallback)', () => {
    // Run-5 #13: a browser too old to send Sec-Fetch-Site (Safari before 16.4) still navigates and
    // reads. Safe only because a GET never writes (real verbs on every cookie route).
    let passed = false
    isAuthenticated(request({ cookieToken: tokenFor('admin'), method: 'GET' }), response(), () => { passed = true })
    expect(passed).toBe(true)
  })

  it('allows the APK WebView origin', () => {
    let passed = false
    isAuthenticated(request({ cookieToken: tokenFor('admin'), origin: 'https://localhost' }), response(), () => { passed = true })
    expect(passed).toBe(true)
  })

  it('does NOT apply the origin check to a credential sent in the Authorization header', () => {
    // Not ambient: page script cannot set this header cross-origin without a preflight, and a
    // server-to-server caller has a legitimate foreign origin or none.
    let passed = false
    isAuthenticated(request({ headerToken: tokenFor('admin'), origin: 'https://evil.example.com' }), response(), () => { passed = true })
    expect(passed).toBe(true)
  })

  it('still refuses an invalid cookie credential from an allowed origin', () => {
    // The origin check is ADDITIVE. It must never become the only check.
    const res = response()
    let passed = false
    isAuthenticated(request({ cookieToken: 'not-a-jwt', origin: OWN }), res, () => { passed = true })
    expect(passed).toBe(false)
    expect(res.statusCode).toBe(401)
  })

  it('refuses the foreign origin BEFORE it validates the credential', () => {
    // Cheaper, and it means a hostile page learns nothing about whether a session exists.
    const res = response()
    isAuthenticated(request({ cookieToken: 'not-a-jwt', origin: 'https://evil.example.com' }), res, () => {})
    expect(res.statusCode).toBe(403)
  })
})

// Run-5 #13: a cookie-only request must show it comes from this site. An allowed Origin, or
// Sec-Fetch-Site same-origin / none (typed URL, bookmark), proves it. With neither header (an old
// browser) only GET and HEAD pass, so a forged write has nothing to ride on.
describe('a cookie-only request must prove it comes from this site', () => {
  const run = (opts) => {
    const res = response()
    let passed = false
    isAuthenticated(request({ cookieToken: tokenFor('admin'), ...opts }), res, () => { passed = true })
    return { passed, res }
  }

  it.each(['same-origin', 'none'])('admits Sec-Fetch-Site: %s without Origin', (fetchSite) => {
    expect(run({ fetchSite, method: 'GET' }).passed).toBe(true)
    expect(run({ fetchSite, method: 'POST' }).passed).toBe(true)
  })

  it.each(['same-site', 'cross-site'])('refuses Sec-Fetch-Site: %s without Origin, whatever the verb', (fetchSite) => {
    for (const method of ['GET', 'POST']) {
      const { passed, res } = run({ fetchSite, method })
      expect(passed).toBe(false)
      expect(res.statusCode).toBe(403)
      expect(res.body.error).toBe('forbidden_origin')
    }
  })

  it('admits an allowed Origin even cross-site (the APK WebView is https://localhost)', () => {
    expect(run({ origin: 'https://localhost', fetchSite: 'cross-site', method: 'POST' }).passed).toBe(true)
    expect(run({ origin: OWN, fetchSite: 'same-origin', method: 'PUT' }).passed).toBe(true)
  })

  it.each(['POST', 'PUT', 'PATCH', 'DELETE'])('refuses a cookie %s with neither Origin nor Sec-Fetch-Site', (method) => {
    const { passed, res } = run({ method })
    expect(passed).toBe(false)
    expect(res.statusCode).toBe(403)
  })

  it('admits HEAD with neither header, like GET', () => {
    expect(run({ method: 'HEAD' }).passed).toBe(true)
  })

  it('refuses before checking the credential, so a forged write learns nothing', () => {
    const res = response()
    isAuthenticated(request({ cookieToken: 'not-a-jwt', method: 'POST' }), res, () => {})
    expect(res.statusCode).toBe(403)
  })

  it('leaves a header credential alone: no Origin, no fetch metadata, any verb', () => {
    let passed = false
    isAuthenticated(request({ headerToken: tokenFor('admin'), method: 'POST', fetchSite: 'cross-site' }), response(), () => { passed = true })
    expect(passed).toBe(true)
  })
})

describe('the control lives in the middleware, not in a route list', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'middleware', 'is-authenticated.js'), 'utf8')

  it('is-authenticated.js enforces the origin check itself', () => {
    // If this moves back out to individual routes, the next route added without it is the hole again.
    expect(source).toContain('same-origin.js')
  })

  it('reads the credential from the cookie and the header distinguishably', () => {
    // The exemption depends on knowing WHICH one carried the credential; collapsing them back into a
    // single `||` expression silently re-applies the check to header callers or drops it for cookies.
    expect(source).toContain('req.cookies')
    expect(source).toContain('req.headers.authorization')
  })
})
