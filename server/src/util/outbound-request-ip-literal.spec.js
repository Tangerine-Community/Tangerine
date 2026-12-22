// Security regression: guardedLookup:ip-literal-host-skips-lookup. Real https + real guard; only the TCP connect is observed.
const net = require('net')
const dns = require('dns')
const { requestCapped, guardedLookup } = require('./outbound-request')

describe('requestCapped refuses IP-literal hosts before any socket connect', () => {
  it('admit: a public hostname passes the guard (DNS stubbed, stops before connect)', async () => {
    const lookup = guardedLookup((h, o, cb) => cb(null, [{ address: '93.184.216.34', family: 4 }]))
    const got = await new Promise((resolve, reject) => lookup('example.test', {}, (e, a, f) => e ? reject(e) : resolve([a, f])))
    expect(got).toEqual(['93.184.216.34', 4])
  })

  it('refusal: https://127.0.0.1:<port> never reaches the listener', async () => {
    let connections = 0
    const server = net.createServer(s => { connections++; s.destroy() })
    await new Promise(r => server.listen(0, '127.0.0.1', r))
    const { port } = server.address()
    const lookupSpy = jest.spyOn(dns, 'lookup')
    let err
    try { await requestCapped(`https://127.0.0.1:${port}/x`, { maxBytes: 10, timeoutMs: 2000 }) } catch (e) { err = e }
    await new Promise(r => setTimeout(r, 100))
    server.close()
    lookupSpy.mockRestore()
    expect({ connections, code: err && err.code }).toEqual({ connections: 0, code: 'ADDRESS_REFUSED' })
  })

  it('refusal: https://10.0.0.1/ never calls Socket.connect', async () => {
    const calls = []
    const spy = jest.spyOn(net.Socket.prototype, 'connect').mockImplementation(function (...args) {
      calls.push(args)
      process.nextTick(() => this.destroy(Object.assign(new Error('stub'), { code: 'STUBBED' })))
      return this
    })
    let err
    try { await requestCapped('https://10.0.0.1/x', { maxBytes: 10, timeoutMs: 2000 }) } catch (e) { err = e }
    spy.mockRestore()
    expect({ connects: calls.length, code: err && err.code }).toEqual({ connects: 0, code: 'ADDRESS_REFUSED' })
  })
})
