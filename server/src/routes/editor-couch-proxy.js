/**
 * ALL /api/:groupId/couch/:db/* -- the editor's replacement for `/db`: session-authenticated (no CouchDB credential),
 * only this group's database, `-log` and `-conflict-revs`, DELETE/_security/_purge/_compact refused.
 * Gated in express-app.js by `isAuthenticated` + `permitOnGroupIf('can_administer_couchdb_server')`; nothing filters documents.
 */
const axios = require('axios')
const log = require('tangy-log').log
const { classifyEditorCouchRequest } = require('../security/editor-couch-policy.js')

function couchBase () {
  return String(process.env.T_COUCHDB_ENDPOINT || '').replace(/\/+$/, '')
}

function subPath (req) {
  // Express 5 hands a named wildcard back as an array of decoded segments; older shapes give a
  // string. Accept both — reading the wrong one silently turns every request into the database root.
  const raw = req.params.couchPath !== undefined ? req.params.couchPath : req.params[0]
  const joined = Array.isArray(raw) ? raw.join('/') : String(raw == null ? '' : raw)
  return joined.startsWith('/') ? joined : `/${joined}`
}

/**
 * Overwrite (never validate) the conflict audit entry's actor with `req.user` instead of the browser-supplied value.
 * Scoped to the `-log` database: a merged response document may carry unrelated `user`-shaped fields.
 */
function stampAttribution (req, db, body) {
  if (!/-log$/.test(db)) { return body }
  if (req.method === 'GET' || !body || typeof body !== 'object' || Array.isArray(body)) { return body }
  const name = req.user && req.user.name
  return Object.assign({}, body, { user: name })
}

module.exports = async (req, res) => {
  const groupId = req.params.groupId
  const verdict = classifyEditorCouchRequest(req.method, groupId, req.params.db, subPath(req))
  if (!verdict.allowed) {
    log.warn(`editor couch proxy refused ${req.method} ${req.params.db}${subPath(req)} in ${groupId}`)
    return res.status(403).send({ error: 'forbidden', reason: 'Not a permitted database request.' })
  }
  try {
    // Upstream credentials come from T_COUCHDB_ENDPOINT and stay on the server. The permission check
    // on the registration is what stands in for CouchDB's own authorization here.
    const upstream = await axios({
      method: req.method,
      // Each segment encoded, so the URL parser has nothing left to resolve or strip (audit run-3 #12).
      url: `${couchBase()}/${encodeURIComponent(verdict.db)}${verdict.path.split('/').map(encodeURIComponent).join('/')}`,
      params: req.query,
      headers: { 'Content-Type': 'application/json' },
      // Never follow a redirect. Axios would re-send this request, credentials included, to whatever
      // the Location header names, and nothing guarantees T_COUCHDB_ENDPOINT points at CouchDB rather
      // than something in front of it.
      maxRedirects: 0,
      ...(req.method === 'GET' ? {} : { data: stampAttribution(req, verdict.db, req.body) })
    })
    res.status(upstream.status).send(upstream.data)
  } catch (e) {
    if (e.response) { return res.status(e.response.status).send(e.response.data) }
    log.error(`editor couch proxy failed for ${groupId}: ${e.message || e}`)
    res.status(500).send({ error: 'proxy_failed' })
  }
}
