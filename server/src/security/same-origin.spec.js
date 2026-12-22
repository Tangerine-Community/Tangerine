const { allowedOrigins, sameOriginOnly } = require('./same-origin.js')

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}
function mkReq (headers = {}) {
  return {
    protocol: 'https',
    headers,
    get (name) { return this.headers[String(name).toLowerCase()] }
  }
}

describe('allowedOrigins', () => {
  const before = process.env.T_CORS_ALLOWED_ORIGINS
  afterEach(() => {
    if (before === undefined) { delete process.env.T_CORS_ALLOWED_ORIGINS } else { process.env.T_CORS_ALLOWED_ORIGINS = before }
  })

  it('always includes the two APK WebView origins', () => {
    delete process.env.T_CORS_ALLOWED_ORIGINS
    expect(allowedOrigins()).toEqual(expect.arrayContaining(['https://localhost', 'http://localhost']))
  })

  it('adds the configured origins and de-duplicates', () => {
    process.env.T_CORS_ALLOWED_ORIGINS = '["https://a.example","https://localhost"]'
    const list = allowedOrigins()
    expect(list).toContain('https://a.example')
    expect(list.filter(o => o === 'https://localhost')).toHaveLength(1)
  })

  it('survives unparseable config rather than taking the server down', () => {
    process.env.T_CORS_ALLOWED_ORIGINS = 'not json'
    expect(allowedOrigins()).toEqual(expect.arrayContaining(['https://localhost']))
  })
})

describe('sameOriginOnly', () => {
  const before = process.env.T_CORS_ALLOWED_ORIGINS
  beforeEach(() => { process.env.T_CORS_ALLOWED_ORIGINS = '["https://editor.example"]' })
  afterEach(() => {
    if (before === undefined) { delete process.env.T_CORS_ALLOWED_ORIGINS } else { process.env.T_CORS_ALLOWED_ORIGINS = before }
  })

  it('passes a request with no Origin — that is not a browser, so not a CSRF vector', () => {
    const next = jest.fn()
    sameOriginOnly(mkReq({ host: 'pro.example' }), mkRes(), next)
    expect(next).toHaveBeenCalled()
  })

  it('passes the page it is served from', () => {
    const next = jest.fn()
    sameOriginOnly(mkReq({ host: 'pro.example', origin: 'https://pro.example' }), mkRes(), next)
    expect(next).toHaveBeenCalled()
  })

  it('passes an allow-listed origin', () => {
    const next = jest.fn()
    sameOriginOnly(mkReq({ host: 'pro.example', origin: 'https://editor.example' }), mkRes(), next)
    expect(next).toHaveBeenCalled()
  })

  it('REFUSES a foreign origin', () => {
    const next = jest.fn()
    const res = mkRes()
    sameOriginOnly(mkReq({ host: 'pro.example', origin: 'https://evil.example' }), res, next)
    expect(next).not.toHaveBeenCalled()
    expect(res.statusCode).toBe(403)
  })

  it('refuses a foreign origin that merely PREFIXES the real one', () => {
    // `https://pro.example.evil.com` starts with the host. A substring test would let it through,
    // which is the classic way an origin check is written and quietly does nothing.
    const res = mkRes()
    sameOriginOnly(mkReq({ host: 'pro.example', origin: 'https://pro.example.evil.com' }), res, jest.fn())
    expect(res.statusCode).toBe(403)
  })

  it('refuses the right host on the wrong scheme', () => {
    const res = mkRes()
    sameOriginOnly(mkReq({ host: 'pro.example', origin: 'http://pro.example' }), res, jest.fn())
    expect(res.statusCode).toBe(403)
  })

  it('honours X-Forwarded-Host, because the editor is served through a router', () => {
    const next = jest.fn()
    const req = mkReq({ host: 'internal:5000', 'x-forwarded-host': 'pro.example', origin: 'https://pro.example' })
    sameOriginOnly(req, mkRes(), next)
    expect(next).toHaveBeenCalled()
  })

  it('never consults a header the page could set to name its own origin', () => {
    // `Origin` is set by the browser and unforgeable from script. Anything derived from a
    // page-settable header (Referer, a custom header) would make the check decorative.
    const source = require('fs').readFileSync(require.resolve('./same-origin.js'), 'utf8')
    expect(source).not.toMatch(/referer/i)
  })
})

describe('the editor axis actually carries the check', () => {
  // A control that is only enforced because someone remembered to list it on one route is one edit
  // from being gone, and nothing about the deletion would look wrong.
  const NEWLINE_RE = /\r?\n/
  const COMMENT_RE = /^\s*(\/\/|\*|\/\*)/

  function appLines () {
    return require('fs').readFileSync(require.resolve('../express-app.js'), 'utf8')
      .split(NEWLINE_RE)
      .filter(line => !COMMENT_RE.test(line))
  }

  it('registers sameOriginOnly on /api/:groupId/couch/*', () => {
    const line = appLines().find(l => l.includes("'/api/:groupId/couch/:db"))
    expect(line).toBeDefined()
    expect(line).toContain('sameOriginOnly')
  })

  it('builds the CORS origin list from the same module, not a second inline copy', () => {
    const lines = appLines()
    expect(lines.some(l => l.includes('allowedOrigins()'))).toBe(true)
    expect(lines.some(l => l.includes("appOrigins") && l.includes('localhost'))).toBe(false)
  })
})

const respond = mkRes
// A request whose forwarded headers and trust-proxy setting can be set independently.
function reqWith ({ origin, host, forwardedHost, forwardedProto, trustProxy = false }) {
  const req = mkReq({
    origin,
    host,
    'x-forwarded-host': forwardedHost,
    'x-forwarded-proto': forwardedProto
  })
  req.app = { get: (key) => (key === 'trust proxy' ? trustProxy : undefined) }
  return req
}

describe('forwarded headers, and why they are honoured unconditionally', () => {
  /**
   * Do not gate the forwarded headers behind `trust proxy`: a browser cannot set them (CORS preflight refuses),
   * a forging non-browser caller has no cookie, and gating 403s the editor behind a router that rewrites `Host`.
   */
  it('accepts the public origin when the router rewrote Host to an internal name', () => {
    let passed = false
    sameOriginOnly(reqWith({
      origin: 'https://public.example.org',
      host: 'internal:3000',
      forwardedHost: 'public.example.org',
      forwardedProto: 'https'
    }), respond(), () => { passed = true })
    expect(passed).toBe(true)
  })

  it('takes only the FIRST value of a comma-joined forwarded header', () => {
    let passed = false
    sameOriginOnly(reqWith({
      origin: 'https://public.example.org',
      host: 'internal:3000',
      forwardedHost: 'public.example.org, internal:3000',
      forwardedProto: 'https, http'
    }), respond(), () => { passed = true })
    expect(passed).toBe(true)
  })

  it('still refuses a foreign origin even when the forwarded headers agree with each other', () => {
    // The forwarded headers say which host WE were reached on. They never make somebody else's
    // origin ours.
    const res = respond()
    let passed = false
    sameOriginOnly(reqWith({
      origin: 'https://evil.example.com',
      host: 'internal:3000',
      forwardedHost: 'public.example.org',
      forwardedProto: 'https'
    }), res, () => { passed = true })
    expect(passed).toBe(false)
    expect(res.statusCode).toBe(403)
  })

  // - A default port on the forwarded host (`https://host:443`) names the same origin as the browser's `https://host`, so it is dropped.
  it('accepts its own origin when the router appends the default port to the forwarded host', () => {
    for (const [proto, port] of [['https', 443], ['http', 80]]) {
      let passed = false
      sameOriginOnly(reqWith({
        origin: `${proto}://public.example.org`,
        host: 'internal:3000',
        forwardedHost: `public.example.org:${port}`,
        forwardedProto: proto
      }), respond(), () => { passed = true })
      expect(passed).toBe(true)
    }
  })

  it('keeps a port that is NOT the scheme default -- that is a different origin', () => {
    for (const [proto, forwardedHost] of [['https', 'public.example.org:8443'], ['http', 'public.example.org:443']]) {
      const res = respond()
      let passed = false
      sameOriginOnly(reqWith({
        origin: `${proto}://public.example.org`,
        host: 'internal:3000',
        forwardedHost,
        forwardedProto: proto
      }), res, () => { passed = true })
      expect(passed).toBe(false)
      expect(res.statusCode).toBe(403)
    }
  })

  it('refuses an origin that is a prefix of the forwarded host', () => {
    const res = respond()
    sameOriginOnly(reqWith({
      origin: 'https://public.example.org.evil.com',
      host: 'internal:3000',
      forwardedHost: 'public.example.org',
      forwardedProto: 'https'
    }), res, () => {})
    expect(res.statusCode).toBe(403)
  })
})

describe('allowedOrigins does not re-parse the environment on every request', () => {
  it('returns the same array contents when the environment has not changed', () => {
    process.env.T_CORS_ALLOWED_ORIGINS = '["https://a.example.com"]'
    const first = allowedOrigins()
    const second = allowedOrigins()
    expect(second).toEqual(first)
    expect(first).toContain('https://a.example.com')
  })

  it('still notices a change to the environment', () => {
    // Cached per env VALUE, not once per process: a test (or a reconfigured process) must not be
    // served a stale list.
    process.env.T_CORS_ALLOWED_ORIGINS = '["https://b.example.com"]'
    expect(allowedOrigins()).toContain('https://b.example.com')
    expect(allowedOrigins()).not.toContain('https://a.example.com')
  })

  it('survives malformed JSON without throwing, and keeps the app origins', () => {
    process.env.T_CORS_ALLOWED_ORIGINS = 'not json'
    expect(allowedOrigins()).toEqual(expect.arrayContaining(['https://localhost']))
    delete process.env.T_CORS_ALLOWED_ORIGINS
  })

  it('ignores a JSON value that is not an array', () => {
    process.env.T_CORS_ALLOWED_ORIGINS = '{"origin":"https://evil.example.com"}'
    expect(allowedOrigins()).not.toContain('https://evil.example.com')
    delete process.env.T_CORS_ALLOWED_ORIGINS
  })
})
