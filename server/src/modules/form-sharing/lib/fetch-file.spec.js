const http = require('http')
const crypto = require('crypto')
const { checkFileUrl, downloadFile } = require('./fetch-file')
const { guardedLookup } = require('../../../util/outbound-request')

const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')
const codeOf = async (p) => { try { await p; return 'NO_ERROR' } catch (e) { return e.code } }

describe('checkFileUrl', () => {
  const hosts = ['files.example.org', 'private.s3.example.com']

  it('admits https on an allowed host', () => {
    expect(checkFileUrl('https://files.example.org/a/b?sig=1', hosts).hostname).toBe('files.example.org')
  })

  it.each([
    ['http://files.example.org:${port}/a', 'http'],
    ['https://evil.example.org/a', 'other host'],
    ['https://files.example.org.evil.net/a', 'suffix trick'],
    ['https://user:pw@files.example.org/a', 'userinfo'],
    ['https://files.example.org:8443/a', 'odd port'],
    ['not a url', 'garbage']
  ])('refuses %s (%s)', (url) => {
    expect(() => checkFileUrl(url, hosts)).toThrow(expect.objectContaining({ code: 'URL_REFUSED' }))
  })
})

describe('downloadFile', () => {
  let server, port, seen
  const body = Buffer.from('hello media')
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      seen = req
      if (req.url.startsWith('/redirect')) { res.writeHead(302, { Location: 'http://169.254.169.254/' }); return res.end() }
      // Chunked, no Content-Length: only our own count can stop it.
      if (req.url.startsWith('/lie')) { res.writeHead(200); res.write(Buffer.alloc(64)); return res.end() }
      if (req.url.startsWith('/missing')) { res.writeHead(404); return res.end() }
      res.writeHead(200)
      res.end(body)
    })
    await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
    port = server.address().port
  })
  afterAll(() => new Promise(resolve => server.close(resolve)))

  // The spec server is on loopback, which the real guard refuses. Tests that exercise the stream get a
  // plain lookup and http; the last test keeps the real guard to prove refusal happens before connect.
  const loopback = (host, o, cb) => o && o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)
  const opts = (extra = {}) => ({ transport: http, lookup: loopback, size: body.length, sha256: sha(body), ...extra })

  it('admits a file whose bytes match the release hash, sending no Authorization', async () => {
    const out = await downloadFile(new URL(`http://files.example.org:${port}/ok?sig=s`), opts())
    expect(out.equals(body)).toBe(true)
    expect(seen.headers.authorization).toBeUndefined()
  })

  it('refuses bytes that do not match the release hash', async () => {
    expect(await codeOf(downloadFile(new URL(`http://files.example.org:${port}/ok`), opts({ sha256: sha('other') })))).toBe('HASH_MISMATCH')
  })

  it('stops reading past the declared size of the release', async () => {
    expect(await codeOf(downloadFile(new URL(`http://files.example.org:${port}/lie`), opts({ size: 3 })))).toBe('TOO_LARGE')
  })

  it('does not follow a redirect', async () => {
    expect(await codeOf(downloadFile(new URL(`http://files.example.org:${port}/redirect`), opts()))).toBe('HTTP_STATUS')
  })

  it('refuses a non-200 status', async () => {
    expect(await codeOf(downloadFile(new URL(`http://files.example.org:${port}/missing`), opts()))).toBe('HTTP_STATUS')
  })

  it('never puts the query string in an error message', async () => {
    try {
      await downloadFile(new URL(`http://files.example.org:${port}/missing?X-Amz-Signature=SECRET`), opts())
    } catch (e) {
      expect(e.message).not.toContain('SECRET')
      expect(e.message).toContain('/missing')
    }
    expect.hasAssertions()
  })

  it('with the default guard, refuses a host that resolves to loopback before connecting', async () => {
    seen = null
    const dns = (host, o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }])
    expect(await codeOf(downloadFile(new URL(`http://files.example.org:${port}/ok`), opts({ lookup: guardedLookup(dns) })))).toBe('ADDRESS_REFUSED')
    expect(seen).toBeNull()
  })
})
