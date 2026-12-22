/**
 * Form-sharing consumer routes over real HTTP with the real gates mounted, against a local provider server.
 * A transport rewrites https to http on the test port; the SSRF guard is proven in lib/fetch-file.spec.js.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
// The copy queue's deadline, short enough to reach in a test (production: the shared default).
jest.mock('../../../../shared/util/serialise.js', () => {
  const real = jest.requireActual('../../../../shared/util/serialise.js')
  return { createSerializer: () => real.createSerializer({ timeoutMs: 100 }) }
})
// Group databases, by name, for the real module gate (it reads the group's module-registry doc).
const mockGroupDocs = {}
jest.mock('../../db.js', () => function DB (name) {
  return {
    get: async (id) => {
      const doc = (mockGroupDocs[name] || {})[id]
      if (!doc) throw Object.assign(new Error('missing'), { status: 404, name: 'not_found' })
      return doc
    }
  }
})

const fs = require('fs')
const os = require('os')
const path = require('path')
const http = require('http')
const crypto = require('crypto')
const request = require('supertest')
const express = require('express')
const { createLoginJWT } = require('../../auth-utils')
const { canonicalJson } = require('./lib/release')
const routes = require('./routes')
const { LIBRARY_SIGNING_KEY } = routes
const { createOutbound } = require('../../api-keys/outbound')
const editorPresence = require('../../routes/editor-presence.js')

const GROUP = 'group-sunrise'
const OTHER = 'group-harbour'
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex')

const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' })
const PIN = publicKey.export({ type: 'spki', format: 'pem' })

const FORM = '<tangy-form id="egra" title="EGRA">\n  <tangy-form-item id="i1" on-change="inputEnable(\'q2\')">\n    <img src="./assets/media/cat.png">\n  </tangy-form-item>\n</tangy-form>'
const CAT = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.from('cat pixels')])

// ---- fake provider ---------------------------------------------------------------------------------
let providerSeen = []
let serveFiles = { form: Buffer.from(FORM), cat: CAT }
let signReleases = true
let formBody = FORM
let declaredCatSize = CAT.length
// Extra 50 MB media files (the contract's per-file ceiling), to build a release past the copy limit.
let bulk = 0
const bulkFiles = () => Array.from({ length: bulk }, (_, i) => ({ path: `media/bulk${i}.png`, contentType: 'image/png', size: 50 * 1024 * 1024, sha256: sha(CAT) }))

function release () {
  return {
    shareId: 'egra-kenya',
    version: '3',
    publishedAt: '2026-11-03T10:00:00Z',
    visibility: 'public',
    licence: 'CC-BY-4.0',
    form: { id: 'egra' },
    files: [
      { path: 'form.html', contentType: 'text/html', size: Buffer.byteLength(formBody), sha256: sha(formBody) },
      { path: 'media/cat.png', contentType: 'image/png', size: declaredCatSize, sha256: sha(CAT) },
      ...bulkFiles()
    ],
    requires: { elements: ['tangy-form', 'tangy-form-item'] }
  }
}

let catalogueStatus = 200
let catalogueTemplate = null
let noFilesHosts = false
let providerCallers = []
let keyRequired = false
let rejectKeys = false
const PDF_URL = 'https://files.library.test/pdf/egra-kenya/guide.pdf?sig=p1'
let pdfUrl = PDF_URL
let editDuringDownload = false
// A 60 s file link can expire mid-copy: expireFirstGet = paths answering 403 once; alwaysExpire = paths always 403;
// versionAfterRefetch = the second bundle call carries version 4; revokeOnExpire = the key is revoked when a link expires.
// expiredLinks = '<path>@<n>': the link issued by the n-th bundle/preview call answers 403 (time passing past its 60 s).
let expireFirstGet = new Set()
let expiredLinks = new Set()
// growAfterRefetch = every bundle call after the first declares cat's true (larger) size, same sha256.
let growAfterRefetch = false
let alwaysExpire = new Set()
let versionAfterRefetch = false
let revokeOnExpire = false

const provider = http.createServer((req, res) => {
  providerSeen.push({ url: req.url, auth: req.headers.authorization })
  providerCallers.push({ server: req.headers['x-tangerine-server'], group: req.headers['x-tangerine-group'] })
  const json = (status, v) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(v)) }
  const u = new URL(req.url, 'http://x')
  if (req.headers.authorization === 'Bearer tlib_badbadbadbad_WRONG') return json(401, { error: { code: 'UNAUTHORIZED', message: 'unknown key' } })
  if (u.pathname === '/api/form-sharing/v1/info') {
    const expiresAt = /NEW/.test(req.headers.authorization) ? '2027-05-01T00:00:00Z' : '2027-02-01T00:00:00Z'
    const key = req.headers.authorization ? { key: { expiresAt } } : {}
    return json(200, { apiVersion: '1', supportedVersions: ['1'], provider: { name: 'Library', kind: 'library' }, ...(noFilesHosts ? {} : { filesHosts: ['files.library.test'] }), scope: { label: 'Public' }, ...key })
  }
  // The library's rule since 2026-11-11: every call needs a key (only /info above is open).
  if (keyRequired && !req.headers.authorization && u.pathname.startsWith('/api/')) return json(401, { error: { code: 'UNAUTHORIZED', message: 'a key is required' } })
  if (rejectKeys && req.headers.authorization && u.pathname.startsWith('/api/')) return json(401, { error: { code: rejectKeys === true ? 'UNAUTHORIZED' : rejectKeys, message: 'unknown key' } })
  if (u.pathname === '/api/form-sharing/v1/forms/egra-kenya') {
    if (catalogueStatus !== 200) return json(catalogueStatus, { error: { code: catalogueStatus === 404 ? 'NOT_FOUND' : 'INTERNAL', message: 'down' } })
    return json(200, { shareId: 'egra-kenya', title: 'EGRA', description: 'Early grade reading', searchSettings: { shouldIndex: true, ...(catalogueTemplate ? { primaryTemplate: catalogueTemplate } : {}) }, pdfs: [] })
  }
  if (u.pathname === '/api/form-sharing/v1/forms') return json(200, { forms: [{ shareId: 'egra-kenya', title: 'EGRA', version: '3' }], nextCursor: null })
  if (['/api/form-sharing/v1/forms/egra-kenya/bundle', '/api/form-sharing/v1/forms/egra-kenya/preview'].includes(u.pathname)) {
    const rel = release()
    const n = providerSeen.filter(s => /\/(bundle|preview)$/.test(s.url.split('?')[0])).length
    if (growAfterRefetch && n > 1) rel.files.find(f => f.path === 'media/cat.png').size = CAT.length
    if (versionAfterRefetch && providerSeen.filter(s => s.url.endsWith('/bundle')).length > 1) rel.version = '4'
    const signature = signReleases ? { alg: 'ES256', keyId: 'k1', value: crypto.sign('sha256', Buffer.from(canonicalJson(rel)), privateKey).toString('base64') } : undefined
    return json(200, {
      apiVersion: '1', release: rel, signature, expiresAt: '2026-11-03T10:15:00Z',
      urls: {
        'form.html': `https://files.library.test/f/form?X-Amz-Signature=s1&n=${n}`,
        'media/cat.png': `https://files.library.test/f/cat?X-Amz-Signature=s2&n=${n}`,
        ...Object.fromEntries(bulkFiles().map((f, i) => [f.path, `https://files.library.test/f/cat?X-Amz-Signature=b${i}`]))
      }
    })
  }
  if (u.pathname === '/api/form-sharing/v1/forms/egra-kenya/pdfs/guide-1') return json(200, { url: pdfUrl, expiresAt: '2026-11-03T12:05:00Z' })
  if (u.pathname === '/api/form-sharing/v1/forms/missing/bundle') return json(404, { error: { code: 'NOT_FOUND', message: 'no' } })
  if (expireFirstGet.has(u.pathname) || alwaysExpire.has(u.pathname) || expiredLinks.has(`${u.pathname}@${u.searchParams.get('n')}`)) {
    expireFirstGet.delete(u.pathname)
    if (revokeOnExpire) rejectKeys = true
    res.writeHead(403); return res.end('expired')
  }
  if (u.pathname === '/f/form') { res.writeHead(200); return res.end(serveFiles.form) }
  if (u.pathname === '/f/cat') {
    if (editDuringDownload) editorPresence.touch('grace', GROUP, 'form-x')
    res.writeHead(200); return res.end(serveFiles.cat)
  }
  json(404, { error: { code: 'NOT_FOUND', message: 'no' } })
})

let port
const net = {
  transport: { request: (url, opts, cb) => { const u = new URL(url); u.protocol = 'http:'; u.port = String(port); return http.request(u, opts, cb) } },
  lookup: (host, o, cb) => o && o.all ? cb(null, [{ address: '127.0.0.1', family: 4 }]) : cb(null, '127.0.0.1', 4)
}

// ---- fake api-keys database (keyed by doc id; one database) ----------------------------------------
function fakeDb () {
  const docs = new Map()
  return {
    docs,
    async get (id) { if (!docs.has(id)) throw Object.assign(new Error('missing'), { status: 404 }); return JSON.parse(JSON.stringify(docs.get(id))) },
    async put (doc) { docs.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true } },
    async allDocs ({ startkey, endkey }) { return { rows: [...docs.keys()].sort().filter(k => k >= startkey && k <= endkey).map(id => ({ id, doc: docs.get(id) })) } }
  }
}

// ---- app --------------------------------------------------------------------------------------------
let root, keysDb, app
const clientDir = (g) => path.join(root, g, 'client')
const formsJson = (g) => JSON.parse(fs.readFileSync(path.join(clientDir(g), 'forms.json'), 'utf8'))

const tokenFor = (groups) => createLoginJWT({
  username: 'author',
  permissions: { sitewidePermissions: [], groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions })) }
})
const MANAGER = tokenFor({ [GROUP]: ['can_manage_form_sharing', 'can_view_shared_forms'] })
const VIEWER = tokenFor({ [GROUP]: ['can_view_shared_forms'] })
const COPIER = tokenFor({ [GROUP]: ['can_view_shared_forms', 'can_copy_shared_forms', 'can_manage_forms'] })
const COPY_ONLY = tokenFor({ [GROUP]: ['can_view_shared_forms', 'can_copy_shared_forms'] })
const STRANGER = tokenFor({ [OTHER]: ['can_manage_form_sharing', 'can_view_shared_forms', 'can_copy_shared_forms', 'can_manage_forms'] })

const as = (token, method, url) => request(app)[method](url).set('Authorization', token)
const base = (g = GROUP) => `/api/v1/${g}/form-sharing`

// A manager adds a key with a label; the library is set in config.sh.
async function connect (secret = 'tlib_abcdefghijkl_SECRET', label = 'Central library') {
  const res = await as(MANAGER, 'post', `${base()}/connections`).send({ label, secret })
  expect(res.status).toBe(200)
  return res.body.id
}

const KEY = Buffer.alloc(32, 9)
// A row made outside the screen (an older build, or by hand).
const row = (over = {}) => createOutbound(keysDb, {
  groupId: GROUP, module: 'form-sharing', label: 'Old', baseUrl: 'https://library.test', filesHosts: ['files.library.test'], pins: {}, createdBy: 'root', ...over
}, { key: KEY, now: '2026-11-01T00:00:00.000Z' }).then(r => r.id)

// The server's settings, as config.sh hands them to the container.
const ENV = { T_HOST_NAME: 'tangerine.test', T_PROTOCOL: 'https', T_FORM_SHARING_LIBRARY_URL: 'https://library.test', T_FORM_SHARING_LIBRARY_SIGNING_KEY: PIN }
function mount (env = {}, extra = {}) {
  app = express()
  routes.register(app, {
    keysDb, masterKey: () => KEY, net, groupsRoot: root, now: () => '2026-11-03T12:00:00.000Z', isEnabled: async () => true,
    env: { ...ENV, ...env }, ...extra
  })
}

beforeAll(async () => {
  await new Promise(resolve => provider.listen(0, '127.0.0.1', resolve))
  port = provider.address().port
})
afterAll(() => new Promise(resolve => provider.close(resolve)))

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'tng-share-'))
  for (const g of [GROUP, OTHER]) {
    fs.mkdirSync(path.join(root, g, 'client', 'media'), { recursive: true })
    fs.writeFileSync(path.join(root, g, 'client', 'forms.json'), JSON.stringify([{ id: 'user-profile', src: './assets/user-profile/form.html', listed: false }]))
  }
  keysDb = fakeDb()
  providerSeen = []
  providerCallers = []
  keyRequired = false
  noFilesHosts = false
  rejectKeys = false
  catalogueStatus = 200
  catalogueTemplate = null
  serveFiles = { form: Buffer.from(FORM), cat: CAT }
  signReleases = true
  formBody = FORM
  declaredCatSize = CAT.length
  bulk = 0
  pdfUrl = PDF_URL
  editDuringDownload = false
  expireFirstGet = new Set()
  expiredLinks = new Set()
  growAfterRefetch = false
  alwaysExpire = new Set()
  versionAfterRefetch = false
  revokeOnExpire = false
  mount()
})
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
  editorPresence.release('grace', GROUP, null)
  editorPresence.release('grace', GROUP, 'form-x')
  editorPresence.release('author', GROUP, null)
})

describe('module enablement', () => {
  it('answers 404 on every route in a group that has not enabled form-sharing', async () => {
    mount({}, { isEnabled: async (g) => g !== GROUP })
    const god = tokenFor({ [GROUP]: ['can_manage_form_sharing', 'can_view_shared_forms', 'can_copy_shared_forms', 'can_manage_forms'] })
    expect((await as(god, 'get', `${base()}/connections`)).status).toBe(404)
    expect((await as(god, 'post', `${base()}/connections`).send({ label: 'x', secret: 'tlib_abcdefghijkl_SECRET' })).status).toBe(404)
    expect((await as(god, 'post', `${base()}/copy`).send({ connectionId: 'c', shareId: 'egra-kenya' })).status).toBe(404)
    expect(providerSeen).toEqual([])
  })

  // The real gate, not the stub: the same rule as GET /api/:groupId/modules. Every way in, every way out.
  describe('the real gate (module-registry + T_MODULES)', () => {
    const god = () => tokenFor({ [GROUP]: ['can_manage_form_sharing', 'can_view_shared_forms', 'can_copy_shared_forms', 'can_manage_forms'] })
    const registry = (doc) => { mockGroupDocs[GROUP] = { 'module-registry': { _id: 'module-registry', ...doc } } }
    const gate = (instanceModules) => mount({}, { isEnabled: undefined, instanceModules })
    const status = async () => (await as(god(), 'get', `${base()}/connections`)).status
    afterEach(() => { for (const k of Object.keys(mockGroupDocs)) delete mockGroupDocs[k] })

    it('admits a group when form-sharing is on instance-wide (T_MODULES), with no registry doc', async () => {
      gate(['form-sharing'])
      expect(await status()).toBe(200)
    })
    it('admits a group that enabled it in its own registry', async () => {
      registry({ modules: [{ id: 'form-sharing' }], disabled: [] })
      gate([])
      expect(await status()).toBe(200)
    })
    it('refuses (404) a group that opted out of an instance-wide form-sharing', async () => {
      registry({ modules: [], disabled: ['form-sharing'] })
      gate(['form-sharing'])
      expect(await status()).toBe(404)
    })
    it('refuses (404) when it is on nowhere: no registry doc, or a registry naming other modules', async () => {
      gate([])
      expect(await status()).toBe(404)
      registry({ modules: [{ id: 'roster' }] })
      expect(await status()).toBe(404)
    })
    it('the opt-out is per group: the other group still has it', async () => {
      registry({ modules: [], disabled: ['form-sharing'] })
      gate(['form-sharing'])
      const other = tokenFor({ [OTHER]: ['can_manage_form_sharing', 'can_view_shared_forms'] })
      expect((await as(other, 'get', `/api/v1/${OTHER}/form-sharing/connections`)).status).toBe(200)
    })
  })
})

// The library is set in config.sh; a group holds one or more keys for it.
describe('the library connection', () => {
  it('lists nothing until a key is entered', async () => {
    const res = await as(VIEWER, 'get', `${base()}/connections`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual([])
  })

  it('stores the key against the configured library with its files hosts, and never returns the key', async () => {
    const id = await connect()
    expect(providerSeen[0]).toEqual({ url: '/api/form-sharing/v1/info', auth: 'Bearer tlib_abcdefghijkl_SECRET' })
    const res = await as(VIEWER, 'get', `${base()}/connections`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual([expect.objectContaining({
      id, baseUrl: 'https://library.test', filesHosts: ['files.library.test'], hasSecret: true, keyExpiresAt: '2027-02-01T00:00:00Z'
    })])
    expect(JSON.stringify(res.body)).not.toContain('SECRET')
    expect(JSON.stringify([...keysDb.docs.values()])).not.toContain('SECRET')
  })

  it('no longer offers the single-key route', async () => {
    expect((await as(MANAGER, 'put', `${base()}/key`).send({ secret: 'tlib_abcdefghijkl_SECRET' })).status).toBe(404)
    expect(providerSeen).toEqual([])
  })

  it('refuses a key when the configured library address is not a URL, calling nothing and storing nothing', async () => {
    mount({ T_FORM_SHARING_LIBRARY_URL: 'not a url' })
    const res = await as(MANAGER, 'post', `${base()}/connections`).send({ label: 'Central library', secret: 'tlib_abcdefghijkl_SECRET' })
    expect(res.status).toBe(400)
    expect(res.body.message).toMatch(/no library is configured/i)
    expect(providerSeen).toEqual([])
    expect(keysDb.docs.size).toBe(0)
  })

  it('shows and uses only this group\'s own connection to the configured library', async () => {
    const site = await row({ scope: 'site', groupId: null, secret: 'tlib_abcdefghijkl_SECRET' })
    const elsewhere = await row({ baseUrl: 'https://other.test', secret: 'tlib_abcdefghijkl_SECRET' })
    const id = await connect()
    expect((await as(VIEWER, 'get', `${base()}/connections`)).body.map(c => c.id)).toEqual([id])
    for (const c of [site, elsewhere]) expect((await as(VIEWER, 'get', `${base()}/connections/${c}/forms`)).status).toBe(404)
    expect((await as(VIEWER, 'get', `${base()}/connections/${id}/forms`)).status).toBe(200)
  })

  // The library logs usage per site and group (owner, 2026-11-04): the group id only, never its name.
  it('tells the library which server and group is calling, on every call', async () => {
    const id = await connect()
    await as(VIEWER, 'get', `${base()}/connections/${id}/forms`)
    await as(VIEWER, 'get', `${base()}/connections/${id}/forms/egra-kenya/preview`)
    const apiCalls = providerCallers.filter((_, i) => providerSeen[i].url.startsWith('/api/'))
    expect(apiCalls.length).toBe(4)
    for (const c of apiCalls) expect(c).toEqual({ server: 'https://tangerine.test', group: GROUP })
    // File downloads go to the storage host and carry nothing about the caller.
    const fileCalls = providerCallers.filter((_, i) => providerSeen[i].url.startsWith('/f/'))
    expect(fileCalls).toEqual([{ server: undefined, group: undefined }])
  })

  it('does not list another group\'s connection', async () => {
    await connect()
    expect((await as(STRANGER, 'get', `${base(OTHER)}/connections`)).body).toEqual([])
    expect((await as(STRANGER, 'get', `${base()}/connections`)).status).toBe(403)
  })
})

// A replaced key goes into the same connection; its id stays.
describe('entering a new key', () => {
  const NEW = 'tlib_newnewnewnew_NEWSECRET'
  const enter = (token, secret, id, g = GROUP) => as(token, 'put', `${base(g)}/connections/${id}/key`).send({ secret })

  it('checks the new key with the library and stores it in the same connection with its expiry', async () => {
    const id = await connect()
    const res = await enter(MANAGER, NEW, id)
    expect(res.status).toBe(200)
    expect(res.body).toMatchObject({ id, hasSecret: true, keyExpiresAt: '2027-05-01T00:00:00Z' })
    expect(JSON.stringify(res.body)).not.toContain('NEWSECRET')
    expect(providerSeen[providerSeen.length - 1]).toEqual({ url: '/api/form-sharing/v1/info', auth: `Bearer ${NEW}` })
    await as(VIEWER, 'get', `${base()}/connections/${id}/forms`)
    expect(providerSeen[providerSeen.length - 1].auth).toBe(`Bearer ${NEW}`)
    expect(keysDb.docs.size).toBe(1)
    expect(JSON.stringify([...keysDb.docs.values()])).not.toContain('NEWSECRET')
  })

  it('puts the key into a keyless connection made earlier instead of adding another', async () => {
    const id = await row()
    expect((await enter(MANAGER, NEW, id)).body).toMatchObject({ id, hasSecret: true })
    expect(keysDb.docs.size).toBe(1)
  })

  it('keeps the old key when the library refuses the new one', async () => {
    const id = await connect()
    const res = await enter(MANAGER, 'tlib_badbadbadbad_WRONG', id)
    expect(res.status).toBe(502)
    expect(res.body.code).toBe('UNAUTHORIZED')
    await as(VIEWER, 'get', `${base()}/connections/${id}/forms`)
    expect(providerSeen[providerSeen.length - 1].auth).toBe('Bearer tlib_abcdefghijkl_SECRET')
    expect((await as(VIEWER, 'get', `${base()}/connections`)).body[0].keyExpiresAt).toBe('2027-02-01T00:00:00Z')
  })

  it('refuses an empty key without calling the library', async () => {
    const id = await row()
    expect((await enter(MANAGER, '  ', id)).status).toBe(400)
    expect(providerSeen).toEqual([])
  })

  it('needs can_manage_form_sharing', async () => {
    const id = await row()
    expect((await enter(VIEWER, NEW, id)).status).toBe(403)
    expect(providerSeen).toEqual([])
  })

  it('cannot replace the key of another group\'s connection', async () => {
    const id = await connect()
    const before = providerSeen.length
    expect((await enter(STRANGER, NEW, id, OTHER)).status).toBe(404)
    expect(providerSeen.length).toBe(before)
    await as(VIEWER, 'get', `${base()}/connections/${id}/forms`)
    expect(providerSeen[providerSeen.length - 1].auth).toBe('Bearer tlib_abcdefghijkl_SECRET')
  })
})

describe('several keys', () => {
  const B = 'tlib_bbbbbbbbbbbb_BSECRET'
  const NEWB = 'tlib_newbnewbnewb_NEWBSECRET'
  const authOfLast = () => providerSeen[providerSeen.length - 1].auth

  it('lists every key of the group, oldest first, and each one browses with its own key', async () => {
    let tick = 0
    mount({}, { now: () => `2026-11-03T12:00:0${tick++}.000Z` })
    const a = await connect()
    const b = await connect(B, 'Partner workspace')
    const list = (await as(VIEWER, 'get', `${base()}/connections`)).body
    expect(list.map(c => [c.id, c.label])).toEqual([[a, 'Central library'], [b, 'Partner workspace']])
    await as(VIEWER, 'get', `${base()}/connections/${a}/forms`)
    expect(authOfLast()).toBe('Bearer tlib_abcdefghijkl_SECRET')
    await as(VIEWER, 'get', `${base()}/connections/${b}/forms`)
    expect(authOfLast()).toBe(`Bearer ${B}`)
    expect(JSON.stringify(list)).not.toContain('SECRET')
  })

  it('replacing one key leaves the other untouched', async () => {
    const a = await connect()
    const b = await connect(B, 'Partner workspace')
    expect((await as(MANAGER, 'put', `${base()}/connections/${b}/key`).send({ secret: NEWB })).status).toBe(200)
    await as(VIEWER, 'get', `${base()}/connections/${a}/forms`)
    expect(authOfLast()).toBe('Bearer tlib_abcdefghijkl_SECRET')
    await as(VIEWER, 'get', `${base()}/connections/${b}/forms`)
    expect(authOfLast()).toBe(`Bearer ${NEWB}`)
  })

  it('refuses the same key twice in a group (409), and admits a different one', async () => {
    await connect()
    const dup = await as(MANAGER, 'post', `${base()}/connections`).send({ label: 'Again', secret: 'tlib_abcdefghijkl_OTHERSECRET' })
    expect(dup.status).toBe(409)
    expect(dup.body.code).toBe('DUPLICATE_KEY')
    expect(keysDb.docs.size).toBe(1)
    expect((await as(MANAGER, 'post', `${base()}/connections`).send({ label: 'Partner', secret: B })).status).toBe(200)
    expect(keysDb.docs.size).toBe(2)
  })

  it('refuses replacing a key with one another connection of the group already holds', async () => {
    await connect()
    const b = await connect(B, 'Partner workspace')
    const res = await as(MANAGER, 'put', `${base()}/connections/${b}/key`).send({ secret: 'tlib_abcdefghijkl_SECRET' })
    expect(res.status).toBe(409)
    await as(VIEWER, 'get', `${base()}/connections/${b}/forms`)
    expect(authOfLast()).toBe(`Bearer ${B}`)
  })

  it('the same key may sit in another group', async () => {
    await connect()
    expect((await as(STRANGER, 'post', `${base(OTHER)}/connections`).send({ label: 'Theirs', secret: 'tlib_abcdefghijkl_SECRET' })).status).toBe(200)
  })

  it('needs a label of 1 to 60 characters, calling nothing', async () => {
    for (const label of [undefined, '   ', 'x'.repeat(61)]) {
      expect((await as(MANAGER, 'post', `${base()}/connections`).send({ label, secret: B })).status).toBe(400)
    }
    expect(providerSeen).toEqual([])
    expect(keysDb.docs.size).toBe(0)
    const ok = await as(MANAGER, 'post', `${base()}/connections`).send({ label: '  Partner  ', secret: B })
    expect(ok.status).toBe(200)
    expect(ok.body.label).toBe('Partner')
  })

  it('a key the library refuses is not added', async () => {
    const res = await as(MANAGER, 'post', `${base()}/connections`).send({ label: 'Bad', secret: 'tlib_badbadbadbad_WRONG' })
    expect(res.status).toBe(502)
    expect(keysDb.docs.size).toBe(0)
  })

  it('removing a key drops it from the list and from use; earlier copies stay', async () => {
    const a = await connect()
    const b = await connect(B, 'Partner workspace')
    expect((await as(COPIER, 'post', `${base()}/copy`).send({ connectionId: b, shareId: 'egra-kenya' })).status).toBe(201)
    const del = await as(MANAGER, 'delete', `${base()}/connections/${b}`)
    expect(del.status).toBe(200)
    expect((await as(VIEWER, 'get', `${base()}/connections`)).body.map(c => c.id)).toEqual([a])
    const before = providerSeen.length
    expect((await as(VIEWER, 'get', `${base()}/connections/${b}/forms`)).status).toBe(404)
    expect((await as(VIEWER, 'get', `${base()}/connections/${b}/forms/egra-kenya/preview`)).status).toBe(404)
    expect((await as(COPIER, 'post', `${base()}/copy`).send({ connectionId: b, shareId: 'egra-kenya' })).status).toBe(404)
    expect(providerSeen.length).toBe(before)
    expect(formsJson(GROUP).find(f => f.id === 'egra').sharedFrom).toMatchObject({ connectionId: b })
    expect(JSON.stringify([...keysDb.docs.values()])).not.toContain('BSECRET')
  })

  it('cannot remove another group\'s connection', async () => {
    const a = await connect()
    expect((await as(STRANGER, 'delete', `${base(OTHER)}/connections/${a}`)).status).toBe(404)
    expect((await as(VIEWER, 'get', `${base()}/connections`)).body.map(c => c.id)).toEqual([a])
  })

  it('a viewer cannot add, replace or remove a key', async () => {
    const a = await connect()
    const before = providerSeen.length
    expect((await as(VIEWER, 'post', `${base()}/connections`).send({ label: 'x', secret: B })).status).toBe(403)
    expect((await as(VIEWER, 'put', `${base()}/connections/${a}/key`).send({ secret: B })).status).toBe(403)
    expect((await as(VIEWER, 'delete', `${base()}/connections/${a}`)).status).toBe(403)
    expect(providerSeen.length).toBe(before)
    expect((await as(VIEWER, 'get', `${base()}/connections`)).body.map(c => c.id)).toEqual([a])
  })
})

// The screen hides what the caller cannot do; the gates on each route still refuse it.
describe('permissions', () => {
  it.each([
    ['a manager', MANAGER, { view: true, copy: false, manage: true }],
    ['a copier', COPIER, { view: true, copy: true, manage: false }],
    ['a copier without can_manage_forms', COPY_ONLY, { view: true, copy: false, manage: false }],
    ['a member of another group', STRANGER, { view: false, copy: false, manage: false }]
  ])('tells %s what the screen may offer', async (_, token, expected) => {
    const res = await as(token, 'get', `${base()}/permissions`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ ...expected, libraryUrl: 'https://library.test' })
  })

  // The screen links to the library's free sign-up (owner, 2026-11-12); the address is the configured one, public anyway.
  // Owner, 2026-11-13: with no setting, the server uses the Tangerine Central library.
  it('uses the Tangerine Central library when T_FORM_SHARING_LIBRARY_URL is not set', async () => {
    mount({ T_FORM_SHARING_LIBRARY_URL: undefined })
    const res = await as(MANAGER, 'get', `${base()}/permissions`)
    expect(res.body.libraryUrl).toBe('https://library.tangerinecentral.org')
  })
})

describe('browsing', () => {
  it('proxies the listing with the key server-side, passing only known filters', async () => {
    const id = await connect()
    const res = await as(VIEWER, 'get', `${base()}/connections/${id}/forms?country=KE&tag=reading&evil=1`)
    expect(res.status).toBe(200)
    expect(res.body.forms[0].shareId).toBe('egra-kenya')
    expect(providerSeen[1]).toEqual({ url: '/api/form-sharing/v1/forms?country=KE&tag=reading', auth: 'Bearer tlib_abcdefghijkl_SECRET' })
  })

  describe('copiedVersion: the version this group already copied', () => {
    const listed = async (sharedFroms) => {
      const id = await connect()
      fs.writeFileSync(path.join(clientDir(GROUP), 'forms.json'), JSON.stringify(sharedFroms.map((sharedFrom, i) => ({ id: `f${i}`, sharedFrom }))))
      const res = await as(VIEWER, 'get', `${base()}/connections/${id}/forms`)
      expect(res.status).toBe(200)
      return res.body.forms[0]
    }
    it('is the newest copy in this group, compared as numbers', async () => {
      expect((await listed([{ shareId: 'egra-kenya', version: '9' }, { shareId: 'egra-kenya', version: '10' }, { shareId: 'egra-kenya', version: '2' }])).copiedVersion).toBe(10)
    })
    it('is absent when this group has no copy, whatever another group or form has', async () => {
      fs.writeFileSync(path.join(clientDir(OTHER), 'forms.json'), JSON.stringify([{ id: 'x', sharedFrom: { shareId: 'egra-kenya', version: '2' } }]))
      expect(await listed([undefined, { shareId: 'other-form', version: '2' }, { shareId: 'egra-kenya', version: 'bad' }])).toEqual({ shareId: 'egra-kenya', title: 'EGRA', version: '3' })
    })
    it('still lists the forms when the form list cannot be read', async () => {
      const id = await connect()
      fs.rmSync(path.join(clientDir(GROUP), 'forms.json'))
      const res = await as(VIEWER, 'get', `${base()}/connections/${id}/forms`)
      expect(res.status).toBe(200)
      expect(res.body.forms).toHaveLength(1)
    })
    it('a real copy records the version the listing then returns', async () => {
      const connectionId = await connect()
      expect((await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })).status).toBe(201)
      const res = await as(VIEWER, 'get', `${base()}/connections/${connectionId}/forms`)
      expect(res.body.forms[0].copiedVersion).toBe(3)
    })
  })
})

describe('preview', () => {
  it('prints the form without rendering it or fetching its media, and returns no urls', async () => {
    const id = await connect()
    const res = await as(VIEWER, 'get', `${base()}/connections/${id}/forms/egra-kenya/preview`)
    expect(res.status).toBe(200)
    expect(res.body.metadata).toMatchObject({ shareId: 'egra-kenya', title: 'EGRA', description: 'Early grade reading', version: '3', licence: 'CC-BY-4.0', signed: true })
    expect(res.body.scripts).toEqual([expect.objectContaining({ attribute: 'on-change', level: 'simple' })])
    expect(res.body.checks).toEqual({ copyable: true })
    expect(providerSeen.map(s => s.url)).toContain('/api/form-sharing/v1/forms/egra-kenya/preview')
    expect(providerSeen.some(s => s.url === '/f/cat')).toBe(false)
    expect(JSON.stringify(res.body)).not.toMatch(/X-Amz|files\.library\.test|SECRET/)
  })

  it('prints a form the checks refuse, with the reason, instead of failing', async () => {
    const id = await connect()
    formBody = FORM.replace('</tangy-form>', '<!-- note --></tangy-form>')
    serveFiles.form = Buffer.from(formBody)
    const res = await as(VIEWER, 'get', `${base()}/connections/${id}/forms/egra-kenya/preview`)
    expect(res.status).toBe(200)
    expect(res.body.checks).toMatchObject({ copyable: false, code: 'FORM_REFUSED' })
  })

  it('refuses a shareId that is not a contract id', async () => {
    const id = await connect()
    expect((await as(VIEWER, 'get', `${base()}/connections/${id}/forms/a.b/preview`)).status).toBe(400)
  })

  it('says a key is needed when the library refuses a keyless preview', async () => {
    keyRequired = true
    const id = await row()
    const preview = await as(VIEWER, 'get', `${base()}/connections/${id}/forms/egra-kenya/preview`)
    expect(preview.status).toBe(403)
    expect(preview.body).toEqual({ ok: false, code: 'KEY_REQUIRED', message: expect.stringMatching(/register .*library.*key/i) })
  })

  it('a keyless connection cannot list forms', async () => {
    keyRequired = true
    const id = await row()
    const list = await as(VIEWER, 'get', `${base()}/connections/${id}/forms`)
    expect(list.status).toBe(403)
    expect(list.body.code).toBe('KEY_REQUIRED')
  })

  it('still reports a refused key as UNAUTHORIZED, not as a missing key', async () => {
    const id = await connect()
    rejectKeys = true
    const res = await as(VIEWER, 'get', `${base()}/connections/${id}/forms/egra-kenya/preview`)
    expect(res.status).toBe(502)
    expect(res.body.code).toBe('UNAUTHORIZED')
    expect(res.body.message).toMatch(/refused this key.*replaced your key.*new key here/i)
  })

  // Owner, 2026-11-09: a renewed key cuts the old one short; the screen must say where the new one goes.
  it('tells the user to enter a replaced key here when the library says the key expired', async () => {
    const id = await connect()
    rejectKeys = 'KEY_EXPIRED'
    const res = await as(VIEWER, 'get', `${base()}/connections/${id}/forms/egra-kenya/preview`)
    expect(res.status).toBe(502)
    expect(res.body.code).toBe('KEY_EXPIRED')
    expect(res.body.message).toMatch(/key has expired.*replaced your key.*new key here/i)
  })

  // Owner, 2026-11-11: the administrator sets the library's signing key in config.sh with its address;
  // a group never pastes it, and a new signing key needs no new connection.
  describe('the signing key comes from the server config', () => {
    const OTHER_PIN = crypto.generateKeyPairSync('ec', { namedCurve: 'P-256' }).publicKey.export({ type: 'spki', format: 'pem' })
    const preview = (id) => as(VIEWER, 'get', `${base()}/connections/${id}/forms/egra-kenya/preview`)

    it('verifies against the configured key, not the one the stored connection pins', async () => {
      const id = await row({ secret: 'tlib_abcdefghijkl_SECRET', pins: { k1: OTHER_PIN } })
      expect((await preview(id)).body.metadata.signed).toBe(true)
      mount({ T_FORM_SHARING_LIBRARY_SIGNING_KEY: OTHER_PIN })
      const res = await preview(id)
      expect(res.status).toBe(502)
      expect(res.body.code).toBe('SIGNATURE_INVALID')
    })

    // Owner, 2026-11-11 (option 1): one setting, the public key; no key id.
    it('reads T_FORM_SHARING_LIBRARY_SIGNING_KEY alone, \\n standing for a line break', async () => {
      mount({ T_FORM_SHARING_LIBRARY_SIGNING_KEY: PIN.trim().replace(/\n/g, '\\n') })
      const id = await connect()
      expect((await preview(id)).body.metadata.signed).toBe(true)
      mount({ T_FORM_SHARING_LIBRARY_SIGNING_KEY: OTHER_PIN.trim().replace(/\n/g, '\\n') })
      expect((await preview(id)).body.code).toBe('SIGNATURE_INVALID')
    })

    // Owner, 2026-11-13: the library's public key ships in the code, so no setup step; the setting overrides it.
    // Security review 2026-11-12 still holds: an unsigned release, or one signed by another key, never passes.
    it('with no setting, checks against the built-in Tangerine Central key and refuses anything else', async () => {
      expect(LIBRARY_SIGNING_KEY).toMatch(/^-----BEGIN PUBLIC KEY-----\nMFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE\/sSM1lQTuU\+gD9tOsckCcASgkGpB\n/)
      mount({ T_FORM_SHARING_LIBRARY_SIGNING_KEY: undefined })
      const connectionId = await connect()
      expect((await preview(connectionId)).body.code).toBe('SIGNATURE_INVALID')
      signReleases = false
      const shown = await preview(connectionId)
      expect(shown.status).toBe(502)
      const copied = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
      expect(copied.status).toBe(502)
    })
  })

  it('names elements this server does not define without refusing the form', async () => {
    const id = await connect()
    formBody = FORM.replace('</tangy-form-item>', '<acme-widget></acme-widget></tangy-form-item>')
    serveFiles.form = Buffer.from(formBody)
    const res = await as(VIEWER, 'get', `${base()}/connections/${id}/forms/egra-kenya/preview`)
    expect(res.body.checks).toEqual({ copyable: true })
    expect(res.body.unknownElements).toEqual(['acme-widget'])
  })
})

// With the group's key the screen opens a PDF the library attached to the form. The link is
// short-lived and goes to the browser; the key never does.
describe('View PDF', () => {
  const pdf = (id, pdfId = 'guide-1', shareId = 'egra-kenya') => as(VIEWER, 'get', `${base()}/connections/${id}/forms/${shareId}/pdfs/${pdfId}`)

  it('returns the library pdf link, asked with the group key', async () => {
    const id = await connect()
    const res = await pdf(id)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ url: PDF_URL, expiresAt: '2026-11-03T12:05:00Z' })
    expect(providerSeen[providerSeen.length - 1]).toEqual({ url: '/api/form-sharing/v1/forms/egra-kenya/pdfs/guide-1', auth: 'Bearer tlib_abcdefghijkl_SECRET' })
    expect(JSON.stringify(res.body)).not.toContain('SECRET')
  })

  it('refuses a link that is not https', async () => {
    const id = await connect()
    for (const url of ['javascript:alert(1)', 'http://files.library.test/x', 'not a url', undefined]) {
      pdfUrl = url
      const res = await pdf(id)
      expect(res.status).toBe(502)
      expect(res.body.code).toBe('PROVIDER_ERROR')
    }
  })

  it('refuses an unsafe pdf id before calling the library', async () => {
    const id = await connect()
    const before = providerSeen.length
    for (const bad of ['A.b', 'a_b', 'x'.repeat(65)]) expect((await pdf(id, bad)).status).toBe(400)
    expect(providerSeen.length).toBe(before)
  })

  it('refuses a shareId that is not a contract id before calling the library', async () => {
    const id = await connect()
    const before = providerSeen.length
    expect((await pdf(id, 'guide-1', 'a.b')).status).toBe(400)
    expect(providerSeen.length).toBe(before)
  })

  it('says a key is needed when the connection has none', async () => {
    keyRequired = true
    const res = await pdf(await row())
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('KEY_REQUIRED')
  })

  it('needs can_view_shared_forms', async () => {
    const id = await connect()
    expect((await as(STRANGER, 'get', `${base()}/connections/${id}/forms/egra-kenya/pdfs/guide-1`)).status).toBe(403)
  })

  it('the printout route is gone', async () => {
    const id = await connect()
    expect((await as(VIEWER, 'get', `${base()}/connections/${id}/forms/egra-kenya/printout`)).status).toBe(404)
  })
})

describe('copy: a file link that expires mid-copy', () => {
  const bundles = () => providerSeen.filter(s => s.url.endsWith('/bundle')).length
  const gets = (p) => providerSeen.filter(s => s.url.split('?')[0] === p).length
  const copy = async () => as(COPIER, 'post', `${base()}/copy`).send({ connectionId: await connect(), shareId: 'egra-kenya' })

  it('a copy with no expired link calls the bundle once', async () => {
    const res = await copy()
    expect(res.status).toBe(201)
    expect(bundles()).toBe(1)
  })

  it('a copy whose file link expired mid-copy re-fetches the bundle once and succeeds', async () => {
    expireFirstGet = new Set(['/f/form'])
    const res = await copy()
    expect(res.status).toBe(201)
    expect(bundles()).toBe(2)
  })

  it('two expired files in one copy share one re-fetch', async () => {
    expiredLinks = new Set(['/f/form@1', '/f/cat@1'])
    const res = await copy()
    expect(res.status).toBe(201)
    expect(bundles()).toBe(2)
  })

  it('a second expiry at a later file (copy > ~120 s) re-fetches again and succeeds', async () => {
    // form's first link expired; by the time cat is reached the second manifest's links have expired too.
    expiredLinks = new Set(['/f/form@1', '/f/cat@1', '/f/cat@2'])
    const res = await copy()
    expect(res.status).toBe(201)
    expect(bundles()).toBe(3)
    expect(gets('/f/cat')).toBe(2)
  })

  it('a re-fetched manifest that declares a larger size for a file does not raise its cap', async () => {
    // The signed first manifest budgets cat one byte short; only the fresh link may come from the re-fetch.
    declaredCatSize = CAT.length - 1
    growAfterRefetch = true
    expiredLinks = new Set(['/f/cat@1'])
    const res = await copy()
    expect(res.status).toBe(413)
    expect(bundles()).toBe(2)
    expect(gets('/f/cat')).toBe(2)
    expect(fs.existsSync(path.join(clientDir(GROUP), 'egra'))).toBe(false)
  })

  it('a file still refused after the re-fetch fails the copy (no loop)', async () => {
    alwaysExpire = new Set(['/f/form'])
    const res = await copy()
    expect(res.status).toBe(502)
    expect(gets('/f/form')).toBe(2)
    expect(bundles()).toBe(2)
  })

  it('a version change between the two manifests aborts with 409 VERSION_CHANGED', async () => {
    expireFirstGet = new Set(['/f/form'])
    versionAfterRefetch = true
    const res = await copy()
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('VERSION_CHANGED')
  })

  it('a revoked key on the re-fetch aborts the copy', async () => {
    expireFirstGet = new Set(['/f/form'])
    revokeOnExpire = true
    const res = await copy()
    expect(res.status).toBe(502)
    expect(res.body.code).toBe('UNAUTHORIZED')
    expect(fs.existsSync(path.join(clientDir(GROUP), 'egra'))).toBe(false)
  })
})

describe('copy', () => {
  it('entering the key again refreshes filesHosts from /info, so the copy succeeds', async () => {
    const connectionId = await row({ filesHosts: ['old.host'], secret: 'tlib_abcdefghijkl_OLDKEY' })
    const before = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(before.status).not.toBe(201)
    const res = await as(MANAGER, 'put', `${base()}/connections/${connectionId}/key`).send({ secret: 'tlib_abcdefghijkl_NEWKEY' })
    expect(res.status).toBe(200)
    expect(res.body.id).toBe(connectionId)
    expect(res.body.filesHosts).toEqual(['files.library.test'])
    const after = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(after.status).toBe(201)
  })

  it('falls back to the library hostname when /info lists no filesHosts on a key replace', async () => {
    noFilesHosts = true
    const connectionId = await row({ filesHosts: ['old.host'], secret: 'tlib_abcdefghijkl_OLDKEY' })
    const res = await as(MANAGER, 'put', `${base()}/connections/${connectionId}/key`).send({ secret: 'tlib_abcdefghijkl_NEWKEY' })
    expect(res.status).toBe(200)
    expect(res.body.id).toBe(connectionId)
    expect(res.body.filesHosts).toEqual(['library.test'])
  })

  it('copies a signed release into the group, unlisted, with flat media and a review list', async () => {
    const connectionId = await connect()
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(201)
    expect(res.body).toMatchObject({ formId: 'egra', signed: true, scripts: [{ element: 'tangy-form-item', attribute: 'on-change', level: 'simple' }] })
    const html = fs.readFileSync(path.join(clientDir(GROUP), 'egra', 'form.html'), 'utf8')
    expect(html).toContain('src="./assets/media/egra__cat.png"')
    expect(fs.readFileSync(path.join(clientDir(GROUP), 'media', 'egra__cat.png')).equals(CAT)).toBe(true)
    const entry = formsJson(GROUP).find(f => f.id === 'egra')
    expect(entry).toMatchObject({ listed: false, src: './assets/egra/form.html', sharedFrom: { connectionId, shareId: 'egra-kenya', version: '3', signed: true } })
    expect(JSON.stringify(formsJson(GROUP))).not.toMatch(/library\.test|SECRET|tlib_/)
    // The file downloads carried no key.
    expect(providerSeen.filter(s => s.url.startsWith('/f/')).every(s => s.auth === undefined)).toBe(true)
  })

  it('copy writes the catalogue title and description into forms.json', async () => {
    const connectionId = await connect()
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(201)
    expect(formsJson(GROUP).find(f => f.id === 'egra')).toMatchObject({ title: 'EGRA', description: 'Early grade reading', searchSettings: { shouldIndex: true } })
  })

  it('copy never writes a search template from the unsigned catalogue', async () => {
    const connectionId = await connect()
    catalogueTemplate = '${alert(1)}'
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(201)
    const entry = formsJson(GROUP).find(f => f.id === 'egra')
    expect(entry.searchSettings).toEqual({ shouldIndex: true })
    expect(JSON.stringify(formsJson(GROUP))).not.toContain('alert(1)')
  })

  it('copy refuses and writes nothing when the catalogue read fails', async () => {
    const connectionId = await connect()
    catalogueStatus = 500
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBeGreaterThanOrEqual(500)
    expect(providerSeen.some(s => s.url.includes('/bundle') || s.url.startsWith('/f/'))).toBe(false)
    nothingWritten()
  })

  it('copy refuses and writes nothing when the catalogue says the form is gone', async () => {
    const connectionId = await connect()
    catalogueStatus = 404
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(404)
    expect(providerSeen.some(s => s.url.includes('/bundle') || s.url.startsWith('/f/'))).toBe(false)
    nothingWritten()
  })

  it('copies a form with elements this server does not define, naming them', async () => {
    const connectionId = await connect()
    formBody = FORM.replace('</tangy-form-item>', '<acme-widget></acme-widget></tangy-form-item>')
    serveFiles.form = Buffer.from(formBody)
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(201)
    expect(res.body.unknownElements).toEqual(['acme-widget'])
    expect(fs.readFileSync(path.join(clientDir(GROUP), 'egra', 'form.html'), 'utf8')).toContain('<acme-widget></acme-widget>')
  })

  it('gives a second copy a new id', async () => {
    const connectionId = await connect()
    await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(201)
    expect(res.body.formId).toMatch(/^egra-[0-9a-z]{6}$/)
    expect(fs.readFileSync(path.join(clientDir(GROUP), res.body.formId, 'form.html'), 'utf8')).toContain(`<tangy-form id="${res.body.formId}"`)
    expect(formsJson(GROUP).map(f => f.id)).toEqual(['user-profile', 'egra', res.body.formId])
  })

  // Owner, 2026-11-13: a queue must never wait forever, and a caller it turns away must be told and able
  // to try again. Another copy into this group is held mid-write; this one is answered, not parked.
  it('a copy behind one that is stuck is told BUSY (503) with a try-again message, writes nothing, and works on retry', async () => {
    const connectionId = await connect()
    let release
    const stuck = require('./lib/write-copy').serialised(GROUP, () => new Promise(resolve => { release = resolve })).catch(() => {}) // its own 504 is not the subject
    const before = formsJson(GROUP).map(f => f.id)
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    release()
    await stuck
    expect(res.status).toBe(503)
    expect(res.body).toMatchObject({ ok: false, code: 'BUSY' })
    expect(res.body.message).toMatch(/try again/i)
    expect(formsJson(GROUP).map(f => f.id)).toEqual(before)
    const retry = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(retry.status).toBe(201)
  })

  it('needs can_manage_forms as well as can_copy_shared_forms', async () => {
    const connectionId = await connect()
    expect((await as(COPY_ONLY, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })).status).toBe(403)
  })

  it('cannot use another group\'s connection', async () => {
    const connectionId = await connect()
    const res = await as(STRANGER, 'post', `${base(OTHER)}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(404)
    expect(fs.existsSync(path.join(clientDir(OTHER), 'egra'))).toBe(false)
  })

  const nothingWritten = () => {
    expect(formsJson(GROUP).map(f => f.id)).toEqual(['user-profile'])
    expect(fs.existsSync(path.join(clientDir(GROUP), 'egra'))).toBe(false)
    expect(fs.readdirSync(path.join(clientDir(GROUP), 'media'))).toEqual([])
  }

  it('refuses a file whose bytes do not match the signed release, writing nothing', async () => {
    const connectionId = await connect()
    serveFiles.cat = Buffer.from('swapped after signing')
    declaredCatSize = 64
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(502)
    expect(res.body.code).toBe('HASH_MISMATCH')
    expect(JSON.stringify(res.body)).not.toContain('X-Amz-Signature')
    nothingWritten()
  })

  it('refuses an unsigned release on a connection that pins a key, writing nothing', async () => {
    const connectionId = await connect()
    signReleases = false
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(502)
    expect(res.body.code).toBe('SIGNATURE_MISSING')
    nothingWritten()
  })

  it('refuses a signed form.html the destination checks reject, writing nothing', async () => {
    const connectionId = await connect()
    // Signed and hash-correct: the source vouches for it, the destination still refuses it.
    formBody = FORM.replace('</tangy-form>', '<!-- note --></tangy-form>')
    serveFiles.form = Buffer.from(formBody)
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(422)
    expect(res.body.code).toBe('FORM_REFUSED')
    nothingWritten()
  })

  it('refuses a shareId that is not a contract id before calling the provider', async () => {
    const connectionId = await connect()
    const before = providerSeen.length
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: '../info' })
    expect(res.status).toBe(400)
    expect(providerSeen.length).toBe(before)
  })

  it('says a key is needed when the library refuses a keyless copy, writing nothing', async () => {
    keyRequired = true
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId: await row(), shareId: 'egra-kenya' })
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('KEY_REQUIRED')
    expect(formsJson(GROUP).map(f => f.id)).toEqual(['user-profile'])
  })

  it('passes a provider NOT_FOUND through as 404', async () => {
    const connectionId = await connect()
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'missing' })
    expect(res.status).toBe(404)
  })

  it('refuses a release larger than the copy cap before downloading anything', async () => {
    const connectionId = await connect()
    declaredCatSize = 50 * 1024 * 1024
    mount({ T_FORM_SHARING_MAX_COPY_BYTES: String(1024 * 1024) })
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(413)
    expect(res.body.message).toMatch(/^This form and its media are 50 MB. This server copies at most 1 MB per form./)
    expect(providerSeen.some(s => s.url.startsWith('/f/'))).toBe(false)
    nothingWritten()
  })

  // Owner, 2026-11-13: 350 MB by default, the form and all its media together.
  it('copies at most 350 MB per form, media included, when T_FORM_SHARING_MAX_COPY_BYTES is not set', async () => {
    const connectionId = await connect()
    bulk = 7 // 350 MB of media, plus form.html and cat.png
    mount({ T_FORM_SHARING_MAX_COPY_BYTES: undefined })
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(413)
    expect(res.body).toEqual({ ok: false, code: 'TOO_LARGE', message: expect.stringMatching(/at most 350 MB per form/) })
    expect(providerSeen.some(s => s.url.startsWith('/f/'))).toBe(false)
    nothingWritten()
  })

  // Owner, 2026-11-13: if someone is editing, warn and stop. A copy rewrites forms.json, and so does
  // the editor; neither may overwrite the other.
  it('refuses while someone else has the group open in the editor, before downloading anything', async () => {
    const connectionId = await connect()
    editorPresence.touch('grace', GROUP, 'form-x')
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(409)
    expect(res.body).toEqual({ ok: false, code: 'LOCKED', message: expect.stringMatching(/grace .*editor.*try again/i) })
    expect(providerSeen.some(s => s.url.includes('/bundle'))).toBe(false)
    nothingWritten()
  })

  it('refuses when someone opens the editor while the files download, writing nothing', async () => {
    const connectionId = await connect()
    editDuringDownload = true
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(409)
    expect(res.body.code).toBe('LOCKED')
    expect(providerSeen.some(s => s.url.startsWith('/f/cat'))).toBe(true)
    nothingWritten()
  })

  it('still copies while only the copier has the group open in the editor', async () => {
    const connectionId = await connect()
    editorPresence.touch('author', GROUP, null)
    const res = await as(COPIER, 'post', `${base()}/copy`).send({ connectionId, shareId: 'egra-kenya' })
    expect(res.status).toBe(201)
    expect(formsJson(GROUP).map(f => f.id)).toContain(res.body.formId)
  })
})

// A setting the container never receives is a comment, not a setting (registration-throttle.spec.js).
describe('the form-sharing settings reach the container', () => {
  const repo = path.join(__dirname, '..', '..', '..', '..')
  const startSh = fs.readFileSync(path.join(repo, 'start.sh'), 'utf8')
  const defaults = fs.readFileSync(path.join(repo, 'config.defaults.sh'), 'utf8')
  it.each(['T_FORM_SHARING_LIBRARY_URL', 'T_FORM_SHARING_LIBRARY_SIGNING_KEY', 'T_FORM_SHARING_MAX_COPY_BYTES'])('%s', (name) => {
    expect(startSh).toContain(`--env \\"${name}=$${name}\\"`)
    expect(defaults).toMatch(new RegExp(`^${name}=`, 'm'))
  })
  it('ships the 350 MB copy limit as the default', () => {
    expect(defaults).toMatch(/^T_FORM_SHARING_MAX_COPY_BYTES="367001600"$/m)
  })
})
