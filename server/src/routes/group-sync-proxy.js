/**
 * ALL /api/:groupId/sync/db/*: proxied replication. Safe only if `requireDeviceCredential`, the
 * `classifySyncRequest` allow-list and scope-filtered reads all hold. Writes are enforced upstream by
 * `_design/roster-guard` as the user, never the admin.
 */
const axios = require('axios')
const log = require('tangy-log').log
const DB = require('../db.js')
const { classifySyncRequest } = require('../security/sync-proxy-policy.js')
const { guardReplicatedBranches } = require('../security/replicated-branch-guard.js')
const { filterChangesBody, filterBulkGetBody, filterSingleDocBody, filterAllDocsBody } = require('../security/sync-proxy-filter.js')
const { resolveSyncDetails } = require('../security/pull-scope.js')
const { ensureSyncCouchUser } = require('../security/sync-couch-user.js')
const { getPullSelector } = require('../../../shared/sync/pull-selector.js')
const { markApiSyncSeen, STAMP_THROTTLE_MS } = require('../security/sync-transport-readiness.js')
const { writeSyncStamp, syncStampId, stampLocationOf } = require('../security/sync-stamp.js')
const { memo, forget, doneRecently, forgetDone } = require('../security/hot-path-cache.js')
const { getOrNull, unavailable, sentUnavailable } = require('../util/couch-docs.js')
const { trustDocId } = require('./device-credential-issue-doc-readers.js')

// How long a resolved CouchDB credential is reused before it is looked up again (see security/hot-path-cache.js).
// A user locked mid-replication keeps it until it lapses; lock only refuses the next sync anyway.
const CREDENTIAL_TTL_MS = 60 * 1000
// At most one automatic password reset per user per window (see the upstream-401 retry below), so a
// `_users` store that keeps refusing cannot turn every request into a rotation.
const REMINT_COOLDOWN_MS = 5 * 60 * 1000

// Query parameters the replicator legitimately sets on `_changes`. Anything else — `filter`,
// `selector`, `doc_ids`, `view` — is DROPPED: those are the device choosing what to receive, which is
// exactly the decision being moved to the server.
const CHANGES_PASSTHROUGH = ['since', 'limit', 'style', 'timeout', 'seq_interval', 'descending']
const MAX_CHANGES_LIMIT = 1000

/**
 * Run a stamp write at most once per key per `STAMP_THROTTLE_MS`, off the response path.
 * The window is released again unless the write reported that it wrote.
 * @param {string} key the throttle key
 * @param {function(): Promise<boolean>} write writes the stamp and reports whether it did
 */
function stampOncePerWindow (key, write) {
  if (doneRecently(key, STAMP_THROTTLE_MS)) { return }
  write().then(
    written => { if (!written) { forgetDone(key) } },
    () => { forgetDone(key) }
  )
}

function couchBase () {
  // T_COUCHDB_ENDPOINT carries admin credentials in the URL; strip them, the proxy sends its own
  // Authorization header for the user's account.
  const endpoint = String(process.env.T_COUCHDB_ENDPOINT || '').replace(/\/+$/, '')
  try {
    const url = new URL(endpoint)
    url.username = ''
    url.password = ''
    return url.toString().replace(/\/+$/, '')
  } catch (e) {
    return endpoint
  }
}

/**
 * The endpoint WITH its admin credentials, for `_users` only: creating a role-carrying account is an
 * admin operation. Group-database requests keep using `couchBase()`, which carries the per-user header.
 */
function adminBase () {
  return String(process.env.T_COUCHDB_ENDPOINT || '').replace(/\/+$/, '')
}

function basicAuth ({ name, password }) {
  return 'Basic ' + Buffer.from(`${name}:${password}`).toString('base64')
}

/**
 * The remainder of the path after `/api/:groupId/sync/db`, as CouchDB would see it.
 */
function subPath (req) {
  // Express 5 (path-to-regexp v8) hands a named wildcard back as an ARRAY of decoded segments, so
  // `/_local/abc` arrives as ['_local','abc']. Older shapes give a string; accept both.
  const raw = req.params.couchPath !== undefined ? req.params.couchPath : req.params[0]
  const joined = Array.isArray(raw) ? raw.join('/') : String(raw == null ? '' : raw)
  return joined.startsWith('/') ? joined : `/${joined}`
}

module.exports = async (req, res) => {
  const groupId = req.params.groupId
  const userProfileId = req.userProfileId
  const verdict = classifySyncRequest(req.method, subPath(req), req.body)
  if (!verdict.allowed) {
    // Deliberately terse and deliberately 403: the caller is authenticated, it just asked for
    // something replication never asks for.
    log.warn(`sync proxy refused ${req.method} ${subPath(req)} for ${userProfileId} in ${groupId}`)
    return res.status(403).send({ error: 'forbidden', reason: 'Not a permitted replication request.' })
  }

  try {
    // NOT cached: the sync details carry the pull scope, and a scope change has to take effect on the
    // next request rather than a cache window later.
    const syncDetails = await resolveSyncDetails(groupId, userProfileId)
    const devicesDb = new DB(`${groupId}-devices`)
    const credentialKey = `credential/${groupId}/${userProfileId}`
    const mint = (force) => ensureSyncCouchUser({
      groupId,
      userProfileId,
      force,
      // A read that fails for any reason but 404 is NOT "no credential stored": treating it as one
      // minted a new password and overwrote `_users` under the one the trust doc still holds.
      getTrustDoc: () => getOrNull(devicesDb, trustDocId(userProfileId))
        .catch(e => { throw unavailable('sync_credential_unavailable', e) }),
      putTrustDoc: (doc) => devicesDb.put(doc)
        .catch(e => { throw e && e.status === 409 ? e : unavailable('sync_credential_unavailable', e) }),
      putCouchUser: (doc) => axios.put(
        `${adminBase()}/_users/${encodeURIComponent(doc._id)}`,
        doc,
        { headers: { 'Content-Type': 'application/json' }, maxRedirects: 0 }
      ).catch(e => {
        // 409 means the account already exists with a different password. Overwrite it: the old one
        // is only ever held by this server.
        if (e.response && e.response.status === 409) {
          return axios.get(`${adminBase()}/_users/${encodeURIComponent(doc._id)}`, { maxRedirects: 0 })
            .then(existing => axios.put(
              `${adminBase()}/_users/${encodeURIComponent(doc._id)}`,
              { ...doc, _rev: existing.data._rev },
              { headers: { 'Content-Type': 'application/json' }, maxRedirects: 0 }
            ))
        }
        throw e
      })
    })
    let credential = await memo(credentialKey, CREDENTIAL_TTL_MS, () => mint(false))

    const target = `${couchBase()}/${encodeURIComponent(groupId)}`
    const forward = async (credential) => {
    // `maxRedirects: 0` on both requests below. This proxy authenticates upstream as the USER's own
    // CouchDB account with a Basic header; axios would re-send that header to whatever a redirect's
    // Location names, and a redirect here is never something replication legitimately needs.
    const headers = {
      'Authorization': basicAuth(credential),
      'Content-Type': 'application/json'
    }

    let upstream
    if (/^\/_changes$/.test(verdict.path)) {
      // Re-issued as a POST with the SERVER's selector. `feed` is forced to `normal` — a continuous
      // or longpoll feed would hold a connection open through the proxy, and the replicator falls
      // back to polling without it.
      const query = {}
      for (const key of CHANGES_PASSTHROUGH) {
        if (req.query[key] !== undefined) { query[key] = req.query[key] }
      }
      const limit = parseInt(query.limit, 10)
      query.limit = Number.isFinite(limit) && limit > 0 ? Math.min(limit, MAX_CHANGES_LIMIT) : MAX_CHANGES_LIMIT
      query.feed = 'normal'
      query.include_docs = true
      query.filter = '_selector'
      upstream = await axios.post(`${target}/_changes`, {
        selector: getPullSelector(syncDetails, 'client')
      }, { headers, params: query, maxRedirects: 0 })
    } else if (verdict.keyedAllDocs) {
      // Re-issued with ONLY the id list, `include_docs` (the scope filter needs the doc) and `conflicts`
      // (the device merges conflicted responses and can only merge revisions it holds). All else the
      // device sent (`startkey`, `limit`, a second `keys`) is dropped; both flags are server-decided.
      upstream = await axios.post(`${target}/_all_docs`, { keys: req.body.keys }, {
        headers,
        params: { include_docs: true, conflicts: true },
        maxRedirects: 0
      })
    } else if (verdict.path === '/_bulk_docs' && req.body && req.body.new_edits === false && Array.isArray(req.body.docs)) {
      // A replicated branch that does not extend a live leaf can reach the roster guard with
      // oldDoc = null, so it is judged here against the stored record first (audit run-3 #11).
      const { keep, refused } = await guardReplicatedBranches({
        docs: req.body.docs,
        groupId,
        userProfileId,
        readStored: (keys) => axios.post(`${target}/_all_docs`, { keys }, { headers, params: { include_docs: true, conflicts: true }, maxRedirects: 0 }).then(r => r.data)
      })
      upstream = keep.length
        ? await axios({ method: 'POST', url: `${target}/_bulk_docs`, headers, params: req.query, maxRedirects: 0, data: { ...req.body, docs: keep } })
        : { status: 201, data: [] }
      if (refused.length) {
        log.warn(`sync proxy refused ${refused.length} disjoint branch(es) from ${userProfileId} in ${groupId}`)
        upstream = { status: upstream.status, data: [...(Array.isArray(upstream.data) ? upstream.data : []), ...refused] }
      }
    } else {
      upstream = await axios({
        method: req.method,
        url: `${target}${verdict.path}`,
        headers,
        params: req.query,
        maxRedirects: 0,
        ...(req.method === 'GET' ? {} : { data: req.body })
      })
    }
    return upstream
    }

    const deviceId = req.deviceCredential && req.deviceCredential.deviceId
    let upstream
    try {
      upstream = await forward(credential)
    } catch (e) {
      // CouchDB refused the stored password: mint a new one and retry once, at most once per user per
      // REMINT_COOLDOWN_MS and logged; a second 401 goes back to the device unchanged.
      const refusedLogin = e && e.response && e.response.status === 401
      if (!refusedLogin || doneRecently(`remint/${groupId}/${userProfileId}`, REMINT_COOLDOWN_MS)) { throw e }
      log.warn(`sync proxy: CouchDB refused the stored sync password for ${userProfileId} in ${groupId} (device ${deviceId}); minting a new sync password and retrying once`)
      forget(credentialKey)
      credential = await memo(credentialKey, CREDENTIAL_TTL_MS, () => mint(true))
      upstream = await forward(credential)
    }

    // Evidence this device replicates through the proxy (`security/sync-transport-readiness.js`).
    // A failure is logged at error level: a silently missing stamp keeps /db looking unsafe to close.
    if (deviceId) {
      const logged = (step) => (e) => {
        log.error(`sync proxy: could not ${step} device ${deviceId} in ${groupId} for the proxy stamp: ${e.message || e}`)
        throw e
      }
      stampOncePerWindow(`stamp/${groupId}/${deviceId}`, () => markApiSyncSeen({
        getDevice: () => getOrNull(devicesDb, deviceId).catch(logged('read')),
        putDevice: (doc) => devicesDb.put(doc).catch(logged('save'))
      }))
    }

    // One `sync-stamp:<userProfileId>` document in the group database (`security/sync-stamp.js`).
    if (userProfileId) {
      const stampDb = new DB(groupId)
      // The user's own location: the profile's top-level one, else the one they answered on it.
      // `shared/integration/digest.js` places the stamp at a school node from it.
      stampOncePerWindow(`syncstamp/${groupId}/${userProfileId}`, () => getOrNull(stampDb, userProfileId)
        .then(profile => writeSyncStamp({
          userProfileId,
          location: stampLocationOf(profile),
          getDoc: () => getOrNull(stampDb, syncStampId(userProfileId)),
          putDoc: (doc) => stampDb.put(doc)
        })))
    }

    let body = upstream.data
    if (verdict.filterResponse) {
      body = /^\/_changes$/.test(verdict.path)
        ? filterChangesBody(body, syncDetails)
        : verdict.singleDoc
          ? filterSingleDocBody(body, syncDetails)
          : verdict.keyedAllDocs
            ? filterAllDocsBody(body, syncDetails)
            : filterBulkGetBody(body, syncDetails)
    }
    res.status(upstream.status).send(body)
  } catch (e) {
    if (sentUnavailable(res, e)) return
    if (e.response) {
      // Relay CouchDB's own answer — a `forbidden` from the roster guard on a push has to reach the
      // client, which reads it out of the `_bulk_docs` response BODY (the status is 2xx).
      return res.status(e.response.status).send(e.response.data)
    }
    log.error(`sync proxy failed for ${userProfileId} in ${groupId}: ${e.message || e}`)
    res.status(500).send({ error: 'proxy_failed' })
  }
}
