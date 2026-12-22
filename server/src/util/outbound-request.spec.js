/**
 * The outbound guard: fetches of server-supplied URLs go through requestCapped, refusing private addresses, redirects and oversized bodies.
 * Streaming rules are proven in modules/form-sharing/lib/fetch-file.spec.js.
 */
const { isPublicAddress, guardedLookup, redactUrl, requestCapped, OutboundError } = require('./outbound-request')

describe('isPublicAddress', () => {
  it.each(['8.8.8.8', '52.95.1.1', '2600:1f18::1'])('admits %s', (ip) => expect(isPublicAddress(ip)).toBe(true))
  it.each([
    '127.0.0.1', '10.1.2.3', '172.16.0.1', '192.168.1.1', '169.254.169.254', '100.64.0.1', '0.0.0.0',
    '::1', 'fc00::1', 'fe80::1', '::ffff:127.0.0.1', '::ffff:10.0.0.1', '224.0.0.1'
  ])('refuses %s', (ip) => expect(isPublicAddress(ip)).toBe(false))
})

describe('guardedLookup', () => {
  const fakeDns = (addresses) => (host, opts, cb) => cb(null, addresses.map(address => ({ address, family: address.includes(':') ? 6 : 4 })))

  it('passes a public address through', (done) => {
    guardedLookup(fakeDns(['8.8.8.8']))('x', {}, (err, address) => {
      expect(err).toBeNull()
      expect(address).toBe('8.8.8.8')
      done()
    })
  })

  it('refuses when any resolved address is private (rebinding)', (done) => {
    guardedLookup(fakeDns(['8.8.8.8', '10.0.0.5']))('x', {}, (err) => {
      expect(err.code).toBe('ADDRESS_REFUSED')
      done()
    })
  })
})

describe('redactUrl', () => {
  it('drops the query string and fragment', () => {
    expect(redactUrl('https://h.example/p/a.png?X-Amz-Signature=abc#f')).toBe('https://h.example/p/a.png')
  })
})

describe('requestCapped', () => {
  it('refuses a host that resolves to a private address before connecting', async () => {
    const dns = (host, o, cb) => cb(null, [{ address: '10.0.0.5', family: 4 }])
    await expect(requestCapped(new URL('https://files.example.org/x'), { maxBytes: 10, lookup: guardedLookup(dns) }))
      .rejects.toEqual(expect.objectContaining({ code: 'ADDRESS_REFUSED' }))
  })

  it('rejects with an OutboundError', async () => {
    const dns = (host, o, cb) => cb(null, [{ address: '127.0.0.1', family: 4 }])
    await expect(requestCapped(new URL('https://files.example.org/x'), { maxBytes: 10, lookup: guardedLookup(dns) }))
      .rejects.toBeInstanceOf(OutboundError)
  })
})
