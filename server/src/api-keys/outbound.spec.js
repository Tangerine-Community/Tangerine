const crypto = require('crypto')
const { createOutbound, listOutbound, getOutboundForUse, revokeOutbound, replaceOutboundSecret } = require('./outbound')

const KEY = Buffer.alloc(32, 5)
const PEM = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'pem' })

// Map-backed stand-in for the PouchDB calls the store makes: get, put, allDocs over an id range.
function fakeDb () {
  const docs = new Map()
  return {
    docs,
    async get (id) { if (!docs.has(id)) { const e = new Error('missing'); e.status = 404; throw e } return JSON.parse(JSON.stringify(docs.get(id))) },
    async put (doc) { docs.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true } },
    async allDocs ({ startkey, endkey }) {
      return { rows: [...docs.keys()].sort().filter(k => k >= startkey && k <= endkey).map(id => ({ id, doc: docs.get(id) })) }
    }
  }
}

const input = (overrides = {}) => ({
  groupId: 'group-abc',
  module: 'form-sharing',
  label: 'Tangerine Central Library',
  baseUrl: 'https://library.example.org',
  filesHosts: ['Library.example.org', 'private.s3.example.com'],
  pins: { k1: PEM },
  secret: 'tlib_abcdefghijkl_SECRETSECRET',
  createdBy: 'admin1',
  ...overrides
})
const ctx = { key: KEY, now: '2026-11-03T12:00:00.000Z', newId: () => 'c1' }
const codeOf = async (p) => { try { await p; return 'NO_ERROR' } catch (e) { return e.code } }

describe('outbound connections', () => {
  it('stores the secret only as ciphertext and never returns it from create or list', async () => {
    const db = fakeDb()
    const created = await createOutbound(db, input(), ctx)
    expect(created).toEqual({
      id: 'c1', groupId: 'group-abc', module: 'form-sharing', scope: 'group', label: 'Tangerine Central Library',
      baseUrl: 'https://library.example.org', filesHosts: ['library.example.org', 'private.s3.example.com'],
      pinnedKeyIds: ['k1'], hasSecret: true, keyExpiresAt: null, createdBy: 'admin1', createdAt: ctx.now, revokedAt: null
    })
    expect(JSON.stringify([...db.docs.values()])).not.toContain('SECRETSECRET')
    expect(await listOutbound(db, { groupId: 'group-abc', module: 'form-sharing' })).toEqual([created])
  })

  it('decrypts for use only on its own group and module', async () => {
    const db = fakeDb()
    await createOutbound(db, input(), ctx)
    const use = await getOutboundForUse(db, 'c1', { groupId: 'group-abc', module: 'form-sharing', key: KEY })
    expect(use.secret).toBe('tlib_abcdefghijkl_SECRETSECRET')
    expect(use.pins).toEqual({ k1: PEM })
    expect(await codeOf(getOutboundForUse(db, 'c1', { groupId: 'group-other', module: 'form-sharing', key: KEY }))).toBe('NOT_FOUND')
    expect(await codeOf(getOutboundForUse(db, 'c1', { groupId: 'group-abc', module: 'roster', key: KEY }))).toBe('NOT_FOUND')
  })

  it('lets every group use a site-wide connection', async () => {
    const db = fakeDb()
    await createOutbound(db, input({ groupId: null, scope: 'site' }), ctx)
    expect((await getOutboundForUse(db, 'c1', { groupId: 'group-other', module: 'form-sharing', key: KEY })).id).toBe('c1')
    expect((await listOutbound(db, { groupId: 'group-other', module: 'form-sharing' })).map(c => c.id)).toEqual(['c1'])
  })

  it('stores a public-only connection with no secret', async () => {
    const db = fakeDb()
    const created = await createOutbound(db, input({ secret: undefined }), ctx)
    expect(created.hasSecret).toBe(false)
    expect((await getOutboundForUse(db, 'c1', { groupId: 'group-abc', module: 'form-sharing', key: KEY })).secret).toBeNull()
  })

  it('refuses a revoked connection and hides it from the list', async () => {
    const db = fakeDb()
    await createOutbound(db, input(), ctx)
    await revokeOutbound(db, 'c1', { groupId: 'group-abc', module: 'form-sharing', now: ctx.now })
    expect(await codeOf(getOutboundForUse(db, 'c1', { groupId: 'group-abc', module: 'form-sharing', key: KEY }))).toBe('NOT_FOUND')
    expect(await listOutbound(db, { groupId: 'group-abc', module: 'form-sharing' })).toEqual([])
  })

  const replaceCtx = { groupId: 'group-abc', module: 'form-sharing', key: KEY, now: '2026-11-04T00:00:00.000Z' }

  it('replace updates filesHosts when given', async () => {
    const db = fakeDb()
    await createOutbound(db, input(), ctx)
    const view = await replaceOutboundSecret(db, 'c1', { ...replaceCtx, secret: 'tlib_abcdefghijkl_NEW', filesHosts: ['Files.Example.org'] })
    expect(view.filesHosts).toEqual(['files.example.org'])
    expect((await getOutboundForUse(db, 'c1', replaceCtx)).secret).toBe('tlib_abcdefghijkl_NEW')
  })

  it('replace keeps filesHosts when none are given', async () => {
    const db = fakeDb()
    await createOutbound(db, input(), ctx)
    const view = await replaceOutboundSecret(db, 'c1', { ...replaceCtx, secret: 'tlib_abcdefghijkl_NEW' })
    expect(view.filesHosts).toEqual(['library.example.org', 'private.s3.example.com'])
  })

  it('replace refuses empty filesHosts', async () => {
    const db = fakeDb()
    await createOutbound(db, input(), ctx)
    for (const filesHosts of [[], 'files.example.org', ['not a host']]) {
      expect(await codeOf(replaceOutboundSecret(db, 'c1', { ...replaceCtx, secret: 'tlib_abcdefghijkl_NEW', filesHosts }))).toBe('BAD_CONNECTION')
    }
    expect((await getOutboundForUse(db, 'c1', replaceCtx)).secret).toBe('tlib_abcdefghijkl_SECRETSECRET')
  })

  it('cannot revoke another group\'s connection', async () => {
    const db = fakeDb()
    await createOutbound(db, input(), ctx)
    expect(await codeOf(revokeOutbound(db, 'c1', { groupId: 'group-other', module: 'form-sharing', now: ctx.now }))).toBe('NOT_FOUND')
  })

  it.each([
    ['http base url', { baseUrl: 'http://library.example.org' }],
    ['base url with credentials', { baseUrl: 'https://u:p@library.example.org' }],
    ['files host with a path', { filesHosts: ['library.example.org/x'] }],
    ['no files host', { filesHosts: [] }],
    ['three pinned keys', { pins: { a: PEM, b: PEM, c: PEM } }],
    ['a pin that is not a P-256 public key', { pins: { k1: crypto.generateKeyPairSync('ed25519').publicKey.export({ type: 'spki', format: 'pem' }) } }],
    ['an unsafe group id', { groupId: '_users' }],
    ['an empty secret', { secret: '' }]
  ])('refuses %s', async (_, overrides) => {
    expect(await codeOf(createOutbound(fakeDb(), input(overrides), ctx))).toBe('BAD_CONNECTION')
  })
})

// Another writer saves the row between our read and our write, once: CouchDB answers 409.
function conflictOnce (db, otherWrite) {
  const put = db.put.bind(db)
  let fired = false
  db.put = async (doc) => {
    if (!fired) { fired = true; await otherWrite(); const e = new Error('conflict'); e.status = 409; throw e }
    return put(doc)
  }
  return db
}

describe('outbound connections: a concurrent save', () => {
  const scope = { groupId: 'group-abc', module: 'form-sharing' }

  it('revoke retries on a conflict and keeps the change another writer made', async () => {
    const db = fakeDb()
    await createOutbound(db, input(), ctx)
    conflictOnce(db, async () => { const d = db.docs.get('outbound:c1'); db.docs.set('outbound:c1', { ...d, label: 'Renamed' }) })
    const view = await revokeOutbound(db, 'c1', { ...scope, now: ctx.now })
    expect(view.revokedAt).toBe(ctx.now)
    expect(db.docs.get('outbound:c1').revokedAt).toBe(ctx.now)
    expect(db.docs.get('outbound:c1').secretSealed).toBeNull()
    expect(db.docs.get('outbound:c1').label).toBe('Renamed')
  })

  it('revoke re-checks the fresh copy: revoked meanwhile is NOT_FOUND, not revoked twice', async () => {
    const db = fakeDb()
    await createOutbound(db, input(), ctx)
    conflictOnce(db, async () => { const d = db.docs.get('outbound:c1'); db.docs.set('outbound:c1', { ...d, revokedAt: 'earlier', secretSealed: null }) })
    expect(await codeOf(revokeOutbound(db, 'c1', { ...scope, now: ctx.now }))).toBe('NOT_FOUND')
    expect(db.docs.get('outbound:c1').revokedAt).toBe('earlier')
  })

  it('replacing the key retries on a conflict and keeps the change another writer made', async () => {
    const db = fakeDb()
    await createOutbound(db, input(), ctx)
    conflictOnce(db, async () => { const d = db.docs.get('outbound:c1'); db.docs.set('outbound:c1', { ...d, label: 'Renamed' }) })
    await replaceOutboundSecret(db, 'c1', { ...scope, secret: 'tlib_abcdefghijkl_NEW', key: KEY, now: ctx.now })
    const use = await getOutboundForUse(db, 'c1', { ...scope, key: KEY })
    expect(use.secret).toBe('tlib_abcdefghijkl_NEW')
    expect(use.label).toBe('Renamed')
  })

  it('a missing row is still NOT_FOUND (admit case: the error code callers map to 404)', async () => {
    expect(await codeOf(revokeOutbound(fakeDb(), 'nope', { ...scope, now: ctx.now }))).toBe('NOT_FOUND')
    expect(await codeOf(replaceOutboundSecret(fakeDb(), 'nope', { ...scope, secret: 's', key: KEY, now: ctx.now }))).toBe('NOT_FOUND')
  })
})
