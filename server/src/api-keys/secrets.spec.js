const fs = require('fs')
const os = require('os')
const path = require('path')
const { loadMasterKey, seal, open } = require('./secrets')

const KEY = Buffer.alloc(32, 7)
const codeOf = (fn) => { try { fn(); return 'NO_ERROR' } catch (e) { return e.code } }

describe('seal / open', () => {
  it('round-trips a secret bound to its row', () => {
    const sealed = seal('tlib_abc_secret', KEY, 'outbound:conn-1')
    expect(sealed).toMatch(/^v1\./)
    expect(sealed).not.toContain('secret')
    expect(open(sealed, KEY, 'outbound:conn-1')).toBe('tlib_abc_secret')
  })

  it('uses a fresh nonce every time', () => {
    expect(seal('s', KEY, 'a')).not.toBe(seal('s', KEY, 'a'))
  })

  it('refuses a ciphertext moved to another row', () => {
    expect(codeOf(() => open(seal('s', KEY, 'outbound:conn-1'), KEY, 'outbound:conn-2'))).toBe('SECRET_UNREADABLE')
  })

  it('refuses a tampered ciphertext', () => {
    const sealed = seal('secret', KEY, 'a')
    const raw = Buffer.from(sealed.slice(3), 'base64url')
    raw[raw.length - 1] ^= 1
    expect(codeOf(() => open(`v1.${raw.toString('base64url')}`, KEY, 'a'))).toBe('SECRET_UNREADABLE')
  })

  it('refuses the wrong master key', () => {
    expect(codeOf(() => open(seal('s', KEY, 'a'), Buffer.alloc(32, 8), 'a'))).toBe('SECRET_UNREADABLE')
  })
})

describe('loadMasterKey', () => {
  let dir
  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tng-secrets-')) })
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }))

  it('creates a 32-byte key file on first use and reuses it after', () => {
    const file = path.join(dir, '.secrets-key')
    const first = loadMasterKey({ file })
    expect(first.length).toBe(32)
    expect(loadMasterKey({ file }).equals(first)).toBe(true)
  })

  it('prefers T_SECRETS_KEY when set', () => {
    const env = Buffer.alloc(32, 3).toString('base64')
    expect(loadMasterKey({ file: path.join(dir, 'k'), env }).equals(Buffer.alloc(32, 3))).toBe(true)
    expect(fs.existsSync(path.join(dir, 'k'))).toBe(false)
  })

  it('refuses a key of the wrong length instead of using it', () => {
    const file = path.join(dir, 'short')
    fs.writeFileSync(file, Buffer.alloc(8).toString('base64'))
    expect(codeOf(() => loadMasterKey({ file }))).toBe('MASTER_KEY_INVALID')
  })

  it('refuses to run with no durable key rather than an ephemeral one', () => {
    expect(codeOf(() => loadMasterKey({ file: path.join(dir, 'missing-dir', 'k') }))).toBe('MASTER_KEY_UNAVAILABLE')
  })
})
