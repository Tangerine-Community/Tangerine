/**
 * What a device may ask CouchDB for through the replication proxy: the allow-list of the few endpoints
 * replication needs. Everything else (`_find`, unbounded `_all_docs`, anything new) is refused by default.
 */
const { classifySyncRequest } = require('./sync-proxy-policy.js')

const allow = (method, path, body) => expect(classifySyncRequest(method, path, body).allowed).toBe(true)
const deny = (method, path, body) => expect(classifySyncRequest(method, path, body).allowed).toBe(false)

describe('endpoints replication actually needs', () => {
  it('allows the database info handshake', () => {
    allow('GET', '/')
    allow('GET', '')
  })

  it('allows the changes feed', () => {
    allow('GET', '/_changes')
    allow('POST', '/_changes')
  })

  it('allows _bulk_get, which is how a pull fetches the documents it was told about', () => {
    allow('POST', '/_bulk_get')
  })

  it('allows _revs_diff and _bulk_docs, which is how a push works', () => {
    allow('POST', '/_revs_diff')
    allow('POST', '/_bulk_docs')
  })

  it('allows the replication checkpoint documents', () => {
    allow('GET', '/_local/abc123')
    allow('PUT', '/_local/abc123')
    allow('GET', '/_local/xyz')
  })

  it('allows a REAL PouchDB checkpoint id, which is base64 and carries + / =', () => {
    // PouchDB checkpoint ids are base64 hashes with characters no hand-written example uses; refusing them
    // lets the first replication succeed and every later one fail.
    allow('GET', '/_local/Hz5CXVAVWN3avq7Chkl7_w==')
    allow('PUT', '/_local/Hz5CXVAVWN3avq7Chkl7_w==')
    allow('GET', '/_local/aB+cD-eF=')
    // A base64 digest routinely contains `..` with no slash anywhere near it. That is two literal
    // characters of a document id, not a path segment, and refusing it broke every replication whose
    // checkpoint id happened to land that way — intermittently, per device, per replication.
    allow('GET', '/_local/cMVoYN8ijKany..y.1y.Yw==')
    allow('PUT', '/_local/cMVoYN8ijKany..y.1y.Yw==')
    // A slash stays refused. It is not needed — the ids observed on the wire use the base64url
    // alphabet — and permitting it would put a second path segment inside the one place the
    // allow-list stops looking.
    deny('GET', '/_local/aB/cD')
  })

  it('allows _ensure_full_commit, which some replicator versions still call', () => {
    allow('POST', '/_ensure_full_commit')
  })
})

describe('endpoints that made /db unsafe', () => {
  it('REFUSES the UNBOUNDED _all_docs — the one-request read of the entire group', () => {
    // No `keys`, so the answer is "every document in the group". This is the shape that made `/db`
    // unsafe and it stays refused however it is spelled.
    deny('GET', '/_all_docs')
    deny('GET', '/_all_docs?include_docs=true')
    deny('POST', '/_all_docs')
    deny('POST', '/_all_docs', {})
    deny('POST', '/_all_docs', { keys: [] })
    deny('POST', '/_all_docs', { startkey: 'a', endkey: 'z' })
    // `keys` has to BE a list of ids. An object or a nested structure is not a bounded read.
    deny('POST', '/_all_docs', { keys: 'doc1' })
    deny('POST', '/_all_docs', { keys: { $gt: '' } })
    deny('POST', '/_all_docs', { keys: [{ $gt: '' }] })
    deny('POST', '/_all_docs', { keys: [null] })
    // A `keys` list long enough to be a whole-group read by another name.
    deny('POST', '/_all_docs', { keys: new Array(5001).fill('doc') })
  })

  it('ALLOWS the KEYED _all_docs, because PouchDB replication cannot pull without it', () => {
    // Admit case: pouchdb-replication fetches generation-1 docs in one keyed `_all_docs` before `_bulk_get`,
    // on every first pull. Safe like `_bulk_get`: the caller names the ids and the response is scope-filtered.
    allow('POST', '/_all_docs', { keys: ['doc1', 'doc2'] })
    expect(classifySyncRequest('POST', '/_all_docs', { keys: ['doc1'] }).filterResponse).toBe(true)
    // Without document bodies there is nothing to check the scope against, so the proxy has to ask
    // upstream for them even when the device did not.
    expect(classifySyncRequest('POST', '/_all_docs', { keys: ['doc1'] }).requiresIncludeDocs).toBe(true)
    expect(classifySyncRequest('POST', '/_all_docs', { keys: ['doc1'] }).keyedAllDocs).toBe(true)
  })

  it('REFUSES _find — the same read with a selector the device chooses', () => {
    deny('POST', '/_find')
    deny('POST', '/_explain')
  })

  it('allows reading ONE document by id, because the response is scope-filtered', () => {
    // PouchDB falls back to a read per document when `_bulk_get` is unavailable. The response is filtered
    // like `_bulk_get`, so an out-of-scope document answers `not_found`; the allow-list is not the control.
    allow('GET', '/some-response-id')
    expect(classifySyncRequest('GET', '/some-response-id').filterResponse).toBe(true)
    expect(classifySyncRequest('GET', '/some-response-id').singleDoc).toBe(true)
  })

  it('still refuses everything a document id could be confused with', () => {
    // The rule excludes a leading underscore and any second path segment, so it cannot become a
    // bulk read, a view, or a database-level operation.
    deny('GET', '/_all_docs')
    deny('GET', '/_find')
    deny('GET', '/_security')
    deny('GET', '/_design/tangy-class')
    deny('GET', '/some-response-id/attachment.png')
    deny('GET', '/some-response-id/_attachments/x')
  })

  it('REFUSES design documents and views', () => {
    deny('GET', '/_design/tangy-class')
    deny('GET', '/_design/tangy-class/_view/byLocation')
    deny('PUT', '/_design/roster-guard')
  })

  it('REFUSES anything that would change the database or its security', () => {
    deny('PUT', '/')
    deny('DELETE', '/')
    deny('GET', '/_security')
    deny('PUT', '/_security')
    deny('POST', '/_compact')
    deny('POST', '/_purge')
    deny('GET', '/_revs_limit')
  })

  it('REFUSES attachment and single-doc write paths', () => {
    deny('PUT', '/some-doc')
    deny('DELETE', '/some-doc')
    deny('PUT', '/some-doc/attachment.png')
  })

  it('REFUSES traversal out of the database', () => {
    deny('GET', '/../_users/_all_docs')
    deny('GET', '/..%2F_users')
    deny('GET', '/_local/../../_users/org.couchdb.user:admin')
    // `..` as a whole SEGMENT is traversal and stays refused, wherever it appears.
    deny('GET', '/..')
    deny('GET', '/_local/a/../../_users')
    deny('GET', '/a/%2e%2e/b')
  })

  it('REFUSES a method the replicator never uses', () => {
    deny('COPY', '/_local/abc')
    deny('HEAD', '/_all_docs')
  })
})

describe('which allowed requests carry data OUT, and therefore need filtering', () => {
  it('marks _changes and _bulk_get as reads whose response must be scope-filtered', () => {
    expect(classifySyncRequest('GET', '/_changes').filterResponse).toBe(true)
    expect(classifySyncRequest('POST', '/_bulk_get').filterResponse).toBe(true)
  })

  it('does not ask for filtering on the write and handshake paths', () => {
    // Nothing to filter: they return status, not documents. `_bulk_docs` write integrity is the
    // roster guard's job (`security/provenance.js`), enforced upstream in CouchDB.
    expect(classifySyncRequest('POST', '/_bulk_docs').filterResponse).toBe(false)
    expect(classifySyncRequest('POST', '/_revs_diff').filterResponse).toBe(false)
    expect(classifySyncRequest('GET', '/').filterResponse).toBe(false)
  })

  it('does not filter the checkpoint documents', () => {
    // `_local/*` never replicates and holds no user data — only a sequence number. Filtering it
    // would break the checkpoint and make every sync a full pull.
    expect(classifySyncRequest('GET', '/_local/abc').filterResponse).toBe(false)
    expect(classifySyncRequest('PUT', '/_local/abc').filterResponse).toBe(false)
  })

  it('forces the changes feed to include documents, so they can be checked before they leave', () => {
    // Without the document body there is nothing to evaluate the selector against.
    expect(classifySyncRequest('GET', '/_changes').requiresIncludeDocs).toBe(true)
  })
})
