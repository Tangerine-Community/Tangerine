/**
 * The smallest CouchDB client that does what the worker needs.
 *
 * Deliberately not PouchDB and not nano: Node's built-in `fetch` costs no dependency, and PouchDB
 * CREATES a database on first use -- so a typo in a database name would yield a plausible
 * `group-<typo>` with no `groups` document, no views, no `_security` and no write guard, quietly
 * accumulating digests nobody syncs. `skip_setup: true` is the PouchDB option that turns that off;
 * plain HTTP has the property for free, and a 404 is what the pre-flight turns into a refusal.
 *
 * Every path segment is encoded individually. A document id is NEVER concatenated raw -- that is
 * finding 48's shape and the reason `canonicalKey` exists in the digest contract.
 */

function createCouchClient (endpoint, dbName, { fetchImpl = globalThis.fetch } = {}) {
  // ⛔ THE CREDENTIAL COMES OUT OF THE URL. Node's `fetch` (undici) refuses a URL carrying userinfo --
  // "Request cannot be constructed from a URL that includes credentials" -- and every endpoint in this
  // deployment carries it (`T_COUCHDB_ENDPOINT`, wedge's `--url`). Done here, once, because this is
  // the only function that builds a request; done anywhere else and the next call site is the outage.
  // It is also the safer shape: a credentialed URL leaks into logs, error messages and `state.json`.
  const parsed = new URL(String(endpoint).replace(/\/+$/, ''))
  const authorization = parsed.username
    ? `Basic ${Buffer.from(`${decodeURIComponent(parsed.username)}:${decodeURIComponent(parsed.password)}`).toString('base64')}`
    : null
  parsed.username = ''
  parsed.password = ''

  // Exactly one slash between the endpoint and the database. `T_COUCHDB_ENDPOINT` carries a trailing
  // slash in this codebase and the wedge `--url` may or may not.
  const base = `${parsed.toString().replace(/\/+$/, '')}/${encodeURIComponent(dbName)}`

  async function request (path, { method = 'GET', body, query } = {}) {
    const url = new URL(`${base}${path}`)
    for (const [key, value] of Object.entries(query || {})) {
      if (value !== undefined) url.searchParams.set(key, String(value))
    }
    const headers = {}
    if (authorization) headers.authorization = authorization
    if (body) headers['content-type'] = 'application/json'
    const response = await fetchImpl(url.toString(), {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined
    })
    const text = await response.text()
    const payload = text ? JSON.parse(text) : {}
    if (!response.ok) {
      const error = new Error(payload.reason || response.statusText)
      error.status = response.status
      throw error
    }
    return payload
  }

  return {
    dbName,
    async info () { return request('') },
    async get (docId, { conflicts, rev } = {}) {
      return request(`/${encodeURIComponent(docId)}`, { query: { conflicts, rev } })
    },
    async put (doc) {
      return request(`/${encodeURIComponent(doc._id)}`, { method: 'PUT', body: doc })
    },
    async remove (docId, rev) {
      return request(`/${encodeURIComponent(docId)}`, { method: 'DELETE', query: { rev } })
    },
    /** Every document id under a prefix. `￰` is the standard CouchDB "end of this prefix". */
    async allDigestIds (prefix) {
      const result = await request('/_all_docs', {
        query: { startkey: JSON.stringify(prefix), endkey: JSON.stringify(`${prefix}￰`) }
      })
      return (result.rows || []).map(row => row.id)
    },
    /**
     * The same range, WITH the documents -- what a batch builds its digest manifest from.
     *
     * One request against the `digest:` span of the primary index, not a scan of the database: the
     * digests on the rig total 213 KB across 150 documents. A row CouchDB cannot return a document
     * for (deleted between index and read) is skipped rather than carried as a hole.
     */
    async allDigests (prefix) {
      const result = await request('/_all_docs', {
        query: {
          startkey: JSON.stringify(prefix),
          endkey: JSON.stringify(`${prefix}￰`),
          include_docs: true
        }
      })
      return (result.rows || []).map(row => row.doc).filter(Boolean)
    },
    async allDocs (query) {
      return request('/_all_docs', { query })
    },
    /**
     * Ask CouchDB to compact this database. ASYNCHRONOUS -- it answers 202 and works in the
     * background, so this resolving means "accepted", never "finished".
     *
     * ⛔ Per DATABASE, not per document. There is no way to compact only the digests; this rewrites
     * the whole group file. The body is `{}` rather than nothing because CouchDB refuses _compact
     * without a JSON content type, and `request` only sets one when there is a body.
     */
    async compact () {
      return request('/_compact', { method: 'POST', body: {} })
    }
  }
}

module.exports = { createCouchClient }
