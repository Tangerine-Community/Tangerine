const http = require('http')
const { providerGet, providerPost } = require('./provider')

describe('provider client', () => {
  let server, port, seen
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      let body = ''
      req.on('data', c => { body += c })
      req.on('end', () => {
        seen = { url: req.url, method: req.method, headers: req.headers, body }
        const json = (status, value) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
        if (req.url.startsWith('/api/form-sharing/v1/info')) return json(200, { apiVersion: '1' })
        if (req.url.startsWith('/api/form-sharing/v1/forms/lookup')) return json(200, { forms: [] })
        if (req.url.startsWith('/api/form-sharing/v1/expired')) return json(401, { error: { code: 'KEY_EXPIRED', message: 'key expired' } })
        if (req.url.startsWith('/api/form-sharing/v1/waf')) { res.writeHead(429, { 'content-type': 'text/html' }); return res.end('<html>slow down</html>') }
        if (req.url.startsWith('/api/form-sharing/v1/moved')) { res.writeHead(301, { Location: 'http://10.0.0.1/' }); return res.end() }
        if (req.url.startsWith('/api/form-sharing/v1/odd')) return json(418, { error: { code: 'ROOT_ACCESS', message: 'x' } })
        json(200, { ok: true })
      })
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    port = server.address().port
  })
  afterAll(() => new Promise(resolve => server.close(resolve)))

  const loopback = (host, o, cb) => o && o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)
  const conn = (secret = 'tlib_k_s') => ({ baseUrl: `http://library.example.org:${port}`, secret })
  const net = { transport: http, lookup: loopback }
  const codeOf = async (p) => { try { await p; return 'NO_ERROR' } catch (e) { return e.code } }

  it('sends the key as a Bearer header and encodes the query', async () => {
    await providerGet(conn(), '/forms', { query: { tag: ['a b', 'c'], country: 'KE', q: undefined } }, net)
    expect(seen.url).toBe('/api/form-sharing/v1/forms?tag=a+b&tag=c&country=KE')
    expect(seen.headers.authorization).toBe('Bearer tlib_k_s')
  })

  it('sends no Authorization for a public-only connection', async () => {
    expect(await providerGet(conn(null), '/info', {}, net)).toEqual({ apiVersion: '1' })
    expect(seen.headers.authorization).toBeUndefined()
  })

  it('posts JSON', async () => {
    expect(await providerPost(conn(), '/forms/lookup', { shareIds: ['a'] }, net)).toEqual({ forms: [] })
    expect(seen.method).toBe('POST')
    expect(JSON.parse(seen.body)).toEqual({ shareIds: ['a'] })
  })

  it('passes a contract error code through', async () => {
    expect(await codeOf(providerGet(conn(), '/expired', {}, net))).toBe('KEY_EXPIRED')
  })

  it('maps a non-JSON 429 to RATE_LIMITED', async () => {
    expect(await codeOf(providerGet(conn(), '/waf', {}, net))).toBe('RATE_LIMITED')
  })

  it('does not follow a redirect', async () => {
    expect(await codeOf(providerGet(conn(), '/moved', {}, net))).toBe('PROVIDER_ERROR')
  })

  it('does not pass through a code outside the contract', async () => {
    expect(await codeOf(providerGet(conn(), '/odd', {}, net))).toBe('PROVIDER_ERROR')
  })

  it('refuses a provider that resolves to a private address with the default guard', async () => {
    const { guardedLookup } = require('../../../util/outbound-request')
    const dns = (h, o, cb) => cb(null, [{ address: '10.0.0.7', family: 4 }])
    expect(await codeOf(providerGet(conn(), '/info', {}, { transport: http, lookup: guardedLookup(dns) }))).toBe('ADDRESS_REFUSED')
  })
})
