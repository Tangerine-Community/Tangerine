/**
 * Form-sharing consumer API (/api/v1/:groupId/form-sharing): connect to the library, browse, copy a form.
 * The provider key stays in the core api-keys registry; browser responses never carry it.
 */
const fs = require('fs')
const path = require('path')
const express = require('express')
const log = require('tangy-log').log
const DB = require('../../db.js')
const { sanitiseCatalogue } = require('./lib/catalogue')
const isAuthenticated = require('../../middleware/is-authenticated.js')
const { permitOnGroupIf, permitOnGroupIfAll, holdsGroupPermission } = require('../../middleware/permitted.js')
const { assertSafeGroupId } = require('../../util/safe-names.js')
const { masterKey: defaultMasterKey } = require('../../api-keys/secrets')
const { createOutbound, listOutbound, getOutboundForUse, replaceOutboundSecret, revokeOutbound } = require('../../api-keys/outbound')
const { OutboundError } = require('../../util/outbound-request')
const { providerGet } = require('./lib/provider')
const { verifyManifest } = require('./lib/release')
const { checkFileUrl, downloadFile } = require('./lib/fetch-file')
const { planCopy } = require('./lib/plan-copy')
const { isRegisteredElement } = require('./lib/elements')
const { serialised, takenIds, writeCopy, refuseWhileEditing } = require('../../forms/group-form-writer')
const { moduleEnabledFor, requireModule } = require('../module-enabled.js')
const { formSharingReadLimiter, formSharingWriteLimiter } = require('../../middleware/rate-limit-auth.js')
const { buildPrintout, sizeWarning } = require('./lib/printout')

const MODULE = 'form-sharing'
const SHARE_ID = /^[A-Za-z0-9_-]{1,64}$/
const LIST_FILTERS = ['country', 'year', 'tag', 'language', 'q', 'cursor', 'limit']
// The form and all its media together (owner, 2026-11-13). A copy is held in memory until it is
// written, so this is also the memory one copy may take.
const DEFAULT_MAX_COPY_BYTES = 350 * 1024 * 1024
// The Tangerine Central library and the public half of its release-signing key (KMS key
// 915cd6f7-e33e-4b99-8662-c482f412c700, served at /.well-known/tangerine-signing-keys.json). Shipped in the code,
// not fetched: a key fetched from the library proves nothing if the library itself is compromised.
const LIBRARY_URL = 'https://library.tangerinecentral.org'
const LIBRARY_SIGNING_KEY = '-----BEGIN PUBLIC KEY-----\n' +
  'MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE/sSM1lQTuU+gD9tOsckCcASgkGpB\n' +
  'gvuDE+3iGnnxayC+vAjN8TmoWHbSgm+JmWdjP65fWgMOseOTw9Dx/1uQQA==\n' +
  '-----END PUBLIC KEY-----\n'

const STATUS = {
  BAD_REQUEST: 400, BAD_CONNECTION: 400, FORBIDDEN: 403, NOT_FOUND: 404, ID_TAKEN: 409, LOCKED: 409, DUPLICATE_KEY: 409, TOO_LARGE: 413,
  FORM_REFUSED: 422, KEY_REQUIRED: 403, UNAUTHORIZED: 502, KEY_EXPIRED: 502, RATE_LIMITED: 503,
  VERSION_CHANGED: 409, BUSY: 503, TIMEOUT: 504 // the shared copy queue: another copy is still being written
}

class RouteError extends Error {
  constructor (code, message) { super(message); this.code = code }
}

// The roster's error shape, {ok:false, code, message} (owner, 2026-11-13).
function send (res, error) {
  const status = STATUS[error.code] || (error.code ? 502 : 500)
  if (status === 500) log.error(`form-sharing: ${error.stack || error.message}`)
  // Every message from lib/ is already free of keys and presigned query strings.
  res.status(status).send({ ok: false, code: error.code || 'SERVER_ERROR', message: status === 500 ? 'internal error' : error.message })
}
const handle = (fn) => async (req, res, next) => { try { await fn(req, res, next) } catch (e) { send(res, e) } }

/** The same rule as GET /api/:groupId/modules, from the one copy in module-registry.js. */
function enabledFor (instanceModules) {
  return moduleEnabledFor(MODULE, instanceModules)
}

/**
 * The newest library version of each form a group has copied; empty when its form list cannot be read.
 * @param {string} clientDir the group's client folder
 * @returns {Map<string, number>} share id to version
 */
function copiedVersions (clientDir) {
  const out = new Map()
  let forms = []
  try { forms = JSON.parse(fs.readFileSync(path.join(clientDir, 'forms.json'), 'utf8')) } catch (e) { log.warn(`form-sharing: cannot read forms.json: ${e.message}`) }
  for (const { sharedFrom } of forms) {
    const version = Number(sharedFrom && sharedFrom.version)
    if (version > (out.get(sharedFrom && sharedFrom.shareId) || 0)) out.set(sharedFrom.shareId, version)
  }
  return out
}

function register (app, deps = {}) {
  const keysDb = deps.keysDb || new DB('api-keys')
  const masterKey = deps.masterKey || defaultMasterKey
  const net = deps.net || {}
  const groupsRoot = deps.groupsRoot || '/tangerine/groups'
  const now = deps.now || (() => new Date().toISOString())
  // Every setting comes from config.sh through the container environment; a spec hands its own.
  const env = deps.env || process.env
  const maxCopyBytes = Number(env.T_FORM_SHARING_MAX_COPY_BYTES) || DEFAULT_MAX_COPY_BYTES
  const serverUrl = env.T_HOST_NAME ? `${env.T_PROTOCOL || 'https'}://${env.T_HOST_NAME}` : undefined
  // Title, description and search settings are not in the signed release; the catalogue is their source.
  const catalogueOf = async (req, connection, shareId) => {
    return sanitiseCatalogue(await get(req, connection, `/forms/${shareId}`))
  }
  // Every provider API call says which server and group asks; file downloads say nothing.
  const get = (req, connection, apiPath, query) => providerGet(connection, apiPath, { query, source: { serverUrl, groupId: req.params.groupId } }, net)

  // The one library this server may connect to, and the key its releases are signed with: set by the
  // site administrator in config.sh (owner, 2026-11-09 and 2026-11-11), never by a group or a request.
  const plain = (u) => { try { const x = new URL(u); return x.origin + x.pathname.replace(/\/+$/, '') } catch (_) { return null } }
  // Both default to the Tangerine Central library (owner, 2026-11-13); the settings override them.
  const library = plain(env.T_FORM_SHARING_LIBRARY_URL || LIBRARY_URL)
  // One key, no id (owner, 2026-11-11): a PEM on one line, \n for each line break.
  const libraryKey = (env.T_FORM_SHARING_LIBRARY_SIGNING_KEY || '').replace(/\\n/g, '\n') || LIBRARY_SIGNING_KEY
  // Every form is checked against the key before a preview or copy; with none configured, nothing is fetched.
  const signingKey = () => {
    if (!libraryKey) throw new RouteError('BAD_CONNECTION', 'no library signing key is configured on this server (T_FORM_SHARING_LIBRARY_SIGNING_KEY)')
    return libraryKey
  }
  const isEnabled = deps.isEnabled || enabledFor(deps.instanceModules || [])

  const router = express.Router({ mergeParams: true })
  // Routes mount on every host (hookAvailable); a group that has not enabled the module sees nothing.
  router.use(requireModule(MODULE, isEnabled))
  router.use(express.json({ limit: '64kb' }))
  const clientDir = (groupId) => { assertSafeGroupId(groupId); return path.join(groupsRoot, groupId, 'client') }
  // Only the group's own connection to the configured library (site-wide rows are parked), checked
  // against the configured signing key whatever the stored row pinned.
  const use = async (req, connectionId) => {
    const c = await getOutboundForUse(keysDb, connectionId, { groupId: req.params.groupId, module: MODULE, key: masterKey() })
    if (!library || c.groupId !== req.params.groupId || c.baseUrl !== library) throw new RouteError('NOT_FOUND', 'no such connection')
    return c
  }
  /** The group's own live connections to the configured library, oldest first. */
  const mine = async (groupId) => (await listOutbound(keysDb, { groupId, module: MODULE }))
    .filter(c => library && c.groupId === groupId && c.baseUrl === library)
    .sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)))

  /** The library key id (`tlib_<id>_…`), or the whole key when it has another shape. */
  const keyIdOf = (secret) => (/^tlib_([0-9a-z]{12})_/.exec(secret) || [])[1] || secret

  /**
   * Refuses a key that another live connection of the group holds, then has the library check it.
   * @param {object} req the request, for the group and the caller headers
   * @param {string} secret the trimmed key
   * @param {string} [selfId] the connection being re-keyed, left out of the duplicate check
   * @returns {Promise<{keyExpiresAt: string|undefined, filesHosts: string[]}>}
   */
  const checkKey = async (req, secret, selfId) => {
    if (!library) throw new RouteError('BAD_CONNECTION', 'no library is configured on this server (T_FORM_SHARING_LIBRARY_URL)')
    const url = new URL(library)
    if (url.protocol !== 'https:' || url.username || url.password) throw new RouteError('BAD_CONNECTION', 'the configured library address must be https without credentials')
    const groupId = req.params.groupId
    for (const c of await mine(groupId)) {
      if (c.id === selfId || !c.hasSecret) continue
      const held = await getOutboundForUse(keysDb, c.id, { groupId, module: MODULE, key: masterKey() })
      if (keyIdOf(held.secret) === keyIdOf(secret)) throw new RouteError('DUPLICATE_KEY', `This key is already in the connection "${c.label}".`)
    }
    const info = await get(req, { baseUrl: library, secret }, '/info')
    if (!(info.supportedVersions || [info.apiVersion]).includes('1')) throw new RouteError('BAD_CONNECTION', 'the library does not speak form-sharing v1')
    // filesHosts is recorded each time a key is entered and read from the row at copy time.
    const filesHosts = Array.isArray(info.filesHosts) && info.filesHosts.length ? info.filesHosts : [url.hostname]
    return { keyExpiresAt: info.key && info.key.expiresAt, filesHosts }
  }
  /** The trimmed key from a request body; 400 when absent or blank. */
  const secretOf = (body) => {
    const { secret } = body || {}
    if (typeof secret !== 'string' || !secret.trim()) throw new RouteError('BAD_REQUEST', 'secret must be a non-empty string')
    return secret.trim()
  }

  // What the screen may offer this caller. Only hides buttons: every route below keeps its own gate.
  router.get('/permissions', (req, res) => {
    const has = (permission) => holdsGroupPermission(req.user, req.params.groupId, permission)
    // libraryUrl: the configured, public library address, for the screen's library and free sign-up links.
    res.send({ view: has('can_view_shared_forms'), copy: has('can_copy_shared_forms') && has('can_manage_forms'), manage: has('can_manage_form_sharing'), libraryUrl: library || null })
  })

  router.get('/connections', permitOnGroupIf('can_view_shared_forms'), handle(async (req, res) => {
    res.send(await mine(req.params.groupId))
  }))

  /** Adds a labelled key for the configured library, after the library checks it. */
  router.post('/connections', permitOnGroupIf('can_manage_form_sharing'), handle(async (req, res) => {
    const label = typeof (req.body || {}).label === 'string' ? req.body.label.trim() : ''
    if (!label || label.length > 60) throw new RouteError('BAD_REQUEST', 'label must be 1 to 60 characters')
    const secret = secretOf(req.body)
    const groupId = req.params.groupId
    const { keyExpiresAt, filesHosts } = await checkKey(req, secret)
    const saved = await createOutbound(keysDb, {
      groupId, module: MODULE, label, baseUrl: library, secret, keyExpiresAt, createdBy: req.user.name, filesHosts
    }, { key: masterKey(), now: now() })
    log.info(`form-sharing: ${req.user.name} added library connection ${saved.id} on ${groupId}`)
    res.send(saved)
  }))

  /** Puts a new key into an existing connection of the group; the connection id stays the same. */
  router.put('/connections/:connectionId/key', permitOnGroupIf('can_manage_form_sharing'), handle(async (req, res) => {
    const secret = secretOf(req.body)
    const groupId = req.params.groupId
    const { id } = await use(req, req.params.connectionId)
    const { keyExpiresAt, filesHosts } = await checkKey(req, secret, id)
    const saved = await replaceOutboundSecret(keysDb, id, { groupId, module: MODULE, secret, keyExpiresAt, filesHosts, key: masterKey(), now: now() })
    log.info(`form-sharing: ${req.user.name} entered the library key of connection ${id} on ${groupId}`)
    res.send(saved)
  }))

  /** Revokes a connection: it leaves the list and every route, and its key is wiped. */
  router.delete('/connections/:connectionId', permitOnGroupIf('can_manage_form_sharing'), handle(async (req, res) => {
    const groupId = req.params.groupId
    const { id } = await use(req, req.params.connectionId)
    const removed = await revokeOutbound(keysDb, id, { groupId, module: MODULE, now: now() })
    log.info(`form-sharing: ${req.user.name} removed library connection ${id} on ${groupId}`)
    res.send(removed)
  }))

  router.get('/connections/:connectionId/forms',permitOnGroupIf('can_view_shared_forms'), handle(async (req, res) => {
    const connection = await use(req, req.params.connectionId)
    const query = Object.fromEntries(LIST_FILTERS.filter(k => req.query[k] !== undefined).map(k => [k, req.query[k]]))
    const result = await get(req, connection, '/forms', query)
    const copied = copiedVersions(clientDir(req.params.groupId))
    res.send({ ...result, forms: (result.forms || []).map(f => ({ ...f, copiedVersion: copied.get(f.shareId) })) })
  }))

  // Downloads every file of a manifest. Links live 60 s, so a 403 triggers one verified manifest re-fetch per file.
  // Only the link is taken from a re-fetch; size and sha256 stay the first manifest's (no byte-cap raise).
  const downloadAll = async (req, connection, shareId, apiPath, first, net) => {
    const key = signingKey()
    const { release, files } = first
    let links = files
    const out = {}
    for (const file of files) {
      const attempt = (f) => downloadFile(checkFileUrl(f.url, connection.filesHosts), { size: f.size, sha256: f.sha256, ...net })
      const current = links.find(f => f.path === file.path)
      if (!current || current.sha256 !== file.sha256) throw new RouteError('VERSION_CHANGED', 'The form changed on the library during the copy. Try again.')
      try {
        out[file.path] = await attempt({ ...file, url: current.url })
      } catch (e) {
        if (!(e instanceof OutboundError) || e.code !== 'HTTP_STATUS' || !/answered 403$/.test(e.message)) throw e
        const refetched = verifyManifest(await get(req, connection, apiPath), { key })
        if (refetched.release.version !== release.version) throw new RouteError('VERSION_CHANGED', 'The form changed on the library during the copy. Try again.')
        links = refetched.files
        const fresh = links.find(f => f.path === file.path)
        if (!fresh || fresh.sha256 !== file.sha256) throw new RouteError('VERSION_CHANGED', 'The form changed on the library during the copy. Try again.')
        out[file.path] = await attempt({ ...file, url: fresh.url })
      }
    }
    return out
  }

  // Preview = a print-out (metadata, questions, scripts with review levels), never a render. Only
  // form.html is fetched; media is not needed to read a form and is not downloaded until a copy.
  router.get('/connections/:connectionId/forms/:shareId/preview', permitOnGroupIf('can_view_shared_forms'), handle(async (req, res) => {
    const { shareId } = req.params
    if (!SHARE_ID.test(shareId)) throw new RouteError('BAD_REQUEST', 'shareId is not a share id')
    const key = signingKey()
    const connection = await use(req, req.params.connectionId)
    const catalogue = await catalogueOf(req, connection, shareId)
    const manifest = await get(req, connection, `/forms/${shareId}/preview`)
    const { release, signed, files } = verifyManifest(manifest, { key })
    const form = files.find(f => f.path === 'form.html')
    const formHtml = (await downloadAll(req, connection, shareId, `/forms/${shareId}/preview`, { release, files: [form] }, net))['form.html']
    res.send(buildPrintout({ release, signed, catalogue, formHtml, registeredElements: { has: isRegisteredElement }, maxCopyBytes }))
  }))

  // A PDF the library attached to the form (print-out, report, article, study). Only its short-lived
  // link reaches the browser, never the key.
  router.get('/connections/:connectionId/forms/:shareId/pdfs/:pdfId', permitOnGroupIf('can_view_shared_forms'), handle(async (req, res) => {
    const { shareId, pdfId } = req.params
    if (!SHARE_ID.test(shareId)) throw new RouteError('BAD_REQUEST', 'shareId is not a share id')
    if (!/^[a-z0-9-]{1,64}$/.test(pdfId)) throw new RouteError('BAD_REQUEST', 'pdfId is not a pdf id')
    const out = await get(req, await use(req, req.params.connectionId), `/forms/${shareId}/pdfs/${pdfId}`)
    let url
    try { url = new URL(out.url) } catch (_) {}
    if (!url || url.protocol !== 'https:') throw new RouteError('PROVIDER_ERROR', 'the library sent a pdf link that is not https')
    res.send({ url: out.url, expiresAt: out.expiresAt })
  }))

  router.post('/copy', permitOnGroupIfAll(['can_copy_shared_forms', 'can_manage_forms']), handle(async (req, res) => {
    const groupId = req.params.groupId
    const { connectionId, shareId } = req.body || {}
    if (typeof shareId !== 'string' || !SHARE_ID.test(shareId)) throw new RouteError('BAD_REQUEST', 'shareId is not a share id')
    refuseWhileEditing(groupId, req.user.name)

    const key = signingKey()
    const connection = await use(req, connectionId)
    const catalogue = await catalogueOf(req, connection, shareId)
    const manifest = await get(req, connection, `/forms/${shareId}/bundle`)
    const { release, signed, files } = verifyManifest(manifest, { key })
    const total = files.reduce((n, f) => n + f.size, 0)
    if (total > maxCopyBytes) throw new RouteError('TOO_LARGE', sizeWarning(total, maxCopyBytes))

    const downloaded = await downloadAll(req, connection, shareId, `/forms/${shareId}/bundle`, { release, files }, net)

    const out = await serialised(groupId, async () => {
      refuseWhileEditing(groupId, req.user.name)
      const dir = clientDir(groupId)
      const plan = planCopy({
        release, catalogue, files: downloaded, existingIds: takenIds(dir), registeredElements: { has: isRegisteredElement },
        connection: { id: connection.id, label: connection.label }, signed, now: now()
      })
      writeCopy(dir, plan)
      return plan
    })
    log.info(`form-sharing: ${req.user.name} copied ${shareId}@${release.version} from ${connection.id} into ${groupId} as ${out.formId} (signed=${signed})`)
    res.status(201).send({ formId: out.formId, entry: out.entry, scripts: out.scripts, unknownElements: out.unknownElements, signed })
  }))

  // Budgeted per user like the roster, ahead of the body parser and after the user is known.
  const throttle = (req, res, next) => (req.method === 'GET' ? formSharingReadLimiter : formSharingWriteLimiter)(req, res, next)
  app.use('/api/v1/:groupId/form-sharing', isAuthenticated, throttle, router)
}

module.exports = { register, LIBRARY_URL, LIBRARY_SIGNING_KEY }
