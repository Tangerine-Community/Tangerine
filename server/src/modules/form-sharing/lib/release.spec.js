const crypto = require('crypto')
const { canonicalJson, verifyManifest } = require('./release')

const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
const PINS = { k1: publicKey.export({ type: 'spki', format: 'pem' }) }
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex')

function release (overrides = {}) {
  return {
    shareId: 'egra-kenya',
    version: '3',
    publishedAt: '2026-11-03T10:00:00Z',
    visibility: 'public',
    licence: 'CC-BY-4.0',
    form: { id: 'egra' },
    files: [
      { path: 'form.html', contentType: 'text/html', size: 10, sha256: sha('form') },
      { path: 'media/cat.png', contentType: 'image/png', size: 20, sha256: sha('cat') }
    ],
    requires: { elements: ['tangy-input'] },
    ...overrides
  }
}

function sign (rel, keyId = 'k1', key = privateKey) {
  return { alg: 'ES256', keyId, value: crypto.sign('sha256', Buffer.from(canonicalJson(rel)), key).toString('base64') }
}

function manifest (rel = release(), { signature = sign(rel), urls } = {}) {
  return {
    apiVersion: '1',
    release: rel,
    ...(signature ? { signature } : {}),
    expiresAt: '2026-11-03T10:15:00Z',
    urls: urls || Object.fromEntries(rel.files.map(f => [f.path, `https://files.example.org/${f.sha256}?sig=x`]))
  }
}

const codeOf = (fn) => { try { fn(); return 'NO_ERROR' } catch (e) { return e.code } }

describe('canonicalJson (RFC 8785)', () => {
  it('matches the library canonicalize byte for byte', () => {
    // Vector produced by D:/TC org/InstrumentLibraryApi node_modules/canonicalize on 2026-11-03.
    const value = { z: 1, 'é': 2, a: { 'é': 'x', A: [3, '\u2028', null, false] }, '\ud83d\ude00': 's', b: 'q"\\', '\u00ff': 'y', n: 1.5 }
    expect(canonicalJson(value)).toBe('{"a":{"A":[3,"\u2028",null,false],"\u00e9":"x"},"b":"q\\"\\\\","n":1.5,"z":1,"\u00e9":2,"\u00ff":"y","\ud83d\ude00":"s"}')
  })
})

describe('verifyManifest', () => {
  it('admits a signed release under a pinned key and pairs every file with its url', () => {
    const out = verifyManifest(manifest(), { pins: PINS })
    expect(out.signed).toBe(true)
    expect(out.release.shareId).toBe('egra-kenya')
    expect(out.files.map(f => [f.path, f.url])).toEqual([
      ['form.html', `https://files.example.org/${sha('form')}?sig=x`],
      ['media/cat.png', `https://files.example.org/${sha('cat')}?sig=x`]
    ])
  })

  it('refuses a release changed after signing', () => {
    const rel = release()
    const m = manifest(rel, { signature: sign(rel) })
    m.release.licence = 'Tampered'
    expect(codeOf(() => verifyManifest(m, { pins: PINS }))).toBe('SIGNATURE_INVALID')
  })

  it('refuses a signature by a key that is not pinned', () => {
    const other = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey
    const rel = release()
    expect(codeOf(() => verifyManifest(manifest(rel, { signature: sign(rel, 'k2', other) }), { pins: PINS }))).toBe('SIGNATURE_INVALID')
  })

  it('refuses a pinned keyId whose signature came from another key', () => {
    const other = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey
    const rel = release()
    expect(codeOf(() => verifyManifest(manifest(rel, { signature: sign(rel, 'k1', other) }), { pins: PINS }))).toBe('SIGNATURE_INVALID')
  })

  it('refuses an unsigned release when the connection pinned a key', () => {
    expect(codeOf(() => verifyManifest(manifest(release(), { signature: null }), { pins: PINS }))).toBe('SIGNATURE_MISSING')
  })

  it('admits an unsigned release only when nothing is pinned, and says so', () => {
    const out = verifyManifest(manifest(release(), { signature: null }), { pins: {} })
    expect(out.signed).toBe(false)
  })

  // Owner, 2026-11-11: the server config holds one key (no id); it checks every signature, whatever keyId it names.
  describe('with one configured key', () => {
    const KEY = PINS.k1
    it('admits a release signed with that key, under any keyId', () => {
      const rel = release()
      for (const id of ['k1', 'library-local-1', 'next']) expect(verifyManifest(manifest(rel, { signature: sign(rel, id) }), { key: KEY }).signed).toBe(true)
    })

    it('refuses a signature from another key', () => {
      const other = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).privateKey
      const rel = release()
      expect(codeOf(() => verifyManifest(manifest(rel, { signature: sign(rel, 'k1', other) }), { key: KEY }))).toBe('SIGNATURE_INVALID')
    })

    it('refuses an unsigned release', () => {
      expect(codeOf(() => verifyManifest(manifest(release(), { signature: null }), { key: KEY }))).toBe('SIGNATURE_MISSING')
    })
  })

  it('refuses an apiVersion it does not speak', () => {
    const m = manifest()
    m.apiVersion = '2'
    expect(codeOf(() => verifyManifest(m, { pins: PINS }))).toBe('UNSUPPORTED_VERSION')
  })

  it('refuses a url for a path the release does not list', () => {
    const m = manifest()
    m.urls['media/extra.png'] = 'https://files.example.org/x'
    expect(codeOf(() => verifyManifest(m, { pins: PINS }))).toBe('MANIFEST_MISMATCH')
  })

  it('refuses a release file with no url', () => {
    const m = manifest()
    delete m.urls['media/cat.png']
    expect(codeOf(() => verifyManifest(m, { pins: PINS }))).toBe('MANIFEST_MISMATCH')
  })

  it.each([
    'media/../server.js', 'media/.hidden', 'media/a/b.png', 'media/', '../form.html', 'Form.html', 'media\\x.png', 'media/%2e%2e'
  ])('refuses the file path %s', (path) => {
    const rel = release({ files: [release().files[0], { path, contentType: 'image/png', size: 1, sha256: sha('x') }] })
    expect(codeOf(() => verifyManifest(manifest(rel), { pins: PINS }))).toBe('BAD_RELEASE')
  })

  it('refuses a release without exactly one form.html', () => {
    const none = release({ files: [release().files[1]] })
    const two = release({ files: [release().files[0], release().files[0]] })
    expect(codeOf(() => verifyManifest(manifest(none), { pins: PINS }))).toBe('BAD_RELEASE')
    expect(codeOf(() => verifyManifest(manifest(two), { pins: PINS }))).toBe('BAD_RELEASE')
  })

  it.each([
    ['media/x.svg', 'image/svg+xml'],
    ['media/x.png', 'text/html'],
    ['form.html', 'image/png']
  ])('refuses %s served as %s', (path, contentType) => {
    const files = path === 'form.html'
      ? [{ path, contentType, size: 1, sha256: sha('x') }]
      : [release().files[0], { path, contentType, size: 1, sha256: sha('x') }]
    expect(codeOf(() => verifyManifest(manifest(release({ files })), { pins: PINS }))).toBe('BAD_RELEASE')
  })

  // The static server picks a content type from the EXTENSION, so `x.html` declared image/png would be
  // served as HTML on the editor origin.
  it.each([
    ['media/x.html', 'image/png'],
    ['media/x.png.html', 'image/png'],
    ['media/x.svg', 'image/png'],
    ['media/x', 'image/png'],
    ['media/x.jpg', 'image/png'],
    ['media/x.png', 'audio/mpeg']
  ])('refuses %s declared as %s', (path, contentType) => {
    const rel = release({ files: [release().files[0], { path, contentType, size: 1, sha256: sha('x') }] })
    expect(codeOf(() => verifyManifest(manifest(rel), { pins: PINS }))).toBe('BAD_RELEASE')
  })

  it.each([
    ['media/a.PNG', 'image/png'], ['media/a.jpg', 'image/jpeg'], ['media/a.jpeg', 'image/jpeg'], ['media/a.gif', 'image/gif'],
    ['media/a.webp', 'image/webp'], ['media/a.mp3', 'audio/mpeg'], ['media/a.m4a', 'audio/mp4'], ['media/a.wav', 'audio/wav']
  ])('admits %s declared as %s', (path, contentType) => {
    const rel = release({ files: [release().files[0], { path, contentType, size: 1, sha256: sha('x') }] })
    expect(codeOf(() => verifyManifest(manifest(rel), { pins: PINS }))).toBe('NO_ERROR')
  })

  it('refuses a file over 50 MB or with a malformed hash', () => {
    const big = release({ files: [release().files[0], { path: 'media/a.mp4', contentType: 'audio/mp4', size: 52428801, sha256: sha('a') }] })
    const badHash = release({ files: [{ ...release().files[0], sha256: 'ABC' }] })
    expect(codeOf(() => verifyManifest(manifest(big), { pins: PINS }))).toBe('BAD_RELEASE')
    expect(codeOf(() => verifyManifest(manifest(badHash), { pins: PINS }))).toBe('BAD_RELEASE')
  })

  it('refuses an unsafe suggested form id', () => {
    const rel = release({ form: { id: '_design', title: 'x' } })
    expect(codeOf(() => verifyManifest(manifest(rel), { pins: PINS }))).toBe('BAD_RELEASE')
  })
})
