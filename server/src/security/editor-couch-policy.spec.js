/**
 * The editor's CouchDB axis: no document filtering (whole group), only which databases and operations are allowed.
 */
const { classifyEditorCouchRequest } = require('./editor-couch-policy.js')

const G = 'group-6559da27'
const ok = (method, db, path) => expect(classifyEditorCouchRequest(method, G, db, path).allowed).toBe(true)
const no = (method, db, path) => expect(classifyEditorCouchRequest(method, G, db, path).allowed).toBe(false)

describe('the three databases the editor tools use', () => {
  it('allows the group database', () => {
    ok('GET', G, '/some-form-response-id')
    ok('GET', G, '/some-doc?revs_info=true')
    ok('GET', G, '/_all_docs')
  })

  it('allows the log and conflict-revs companions', () => {
    ok('GET', `${G}-log`, '/_all_docs')
    ok('GET', `${G}-conflict-revs`, '/_design/byConflictDocId/_view/byConflictDocId')
    ok('PUT', `${G}-log`, '/')
    ok('PUT', `${G}-conflict-revs`, '/some-conflict-rev-doc')
  })

  it('allows the design-document writes the conflict tools make', () => {
    ok('PUT', G, '/_design/conflicts')
    ok('PUT', `${G}-conflict-revs`, '/_design/byConflictDocId')
  })
})

describe('what /db reached and this does not', () => {
  it('REFUSES another group\'s database', () => {
    no('GET', 'group-other', '/_all_docs')
    no('GET', 'group-other-log', '/_all_docs')
  })

  it('REFUSES the system databases', () => {
    no('GET', '_users', '/_all_docs')
    no('GET', '_users', '/org.couchdb.user:admin')
    no('GET', '_replicator', '/_all_docs')
    no('GET', '', '/_all_dbs')
  })

  it('REFUSES a database that merely starts with the group name', () => {
    // `group-6559da27-devices` and `-accounts` hold password hashes, trust state and registration
    // tokens. They are pinned admin-only in CouchDB, but the allow-list must not depend on that.
    no('GET', `${G}-devices`, '/_all_docs')
    no('GET', `${G}-accounts`, '/_all_docs')
    no('GET', `${G}-anything-else`, '/_all_docs')
  })

  it('REFUSES the security object', () => {
    no('GET', G, '/_security')
    no('PUT', G, '/_security')
  })

  it('REFUSES reshaping a database', () => {
    no('POST', G, '/_purge')
    no('POST', G, '/_compact')
    no('GET', G, '/_revs_limit')
    no('PUT', G, '/')
    no('PUT', G, '')
    // But creating the two companions IS what the conflict manager does on first use.
    ok('PUT', `${G}-conflict-revs`, '/')
  })

  it('allows DELETE of a DOCUMENT — archiving a conflict removes the losing revision', () => {
    // `active-conflicts.js` archiveConflicts() copies each losing revision into `-conflict-revs` and
    // then `dbSource.remove(docId, conflictRev)` — a DELETE with a rev. Refusing DELETE outright
    // leaves the conflict manager able to show conflicts and unable to resolve any of them.
    ok('DELETE', G, '/some-doc')
    ok('DELETE', G, '/some-doc?rev=2-abc')
    ok('DELETE', `${G}-conflict-revs`, '/some-conflict-rev-doc')
  })

  it('REFUSES DELETE of a database or of anything underscore-prefixed', () => {
    // Dropping a database, or deleting a design document or a replication checkpoint, is not
    // something a browser session should be able to do with one request.
    no('DELETE', G, '/')
    no('DELETE', G, '')
    no('DELETE', `${G}-log`, '/')
    no('DELETE', G, '/_design/conflicts')
    no('DELETE', G, '/_local/some-checkpoint')
  })

  it('REFUSES traversal out of the named database', () => {
    no('GET', G, '/../_users/org.couchdb.user:admin')
    no('GET', G, '/..%2F_users')
    no('GET', `${G}/../_users`, '/_all_docs')
  })

  it('REFUSES an unsafe group id', () => {
    expect(classifyEditorCouchRequest('GET', '../etc', '../etc', '/_all_docs').allowed).toBe(false)
  })
})

describe('why _all_docs is allowed here but not on the device axis', () => {
  it('allows the bulk read the conflict tools genuinely need', () => {
    // On the device axis `_all_docs` IS the vulnerability, because a device is one user with a
    // per-document scope. Here the caller has already been checked for
    // `can_administer_couchdb_server` on this group, and reading the group whole is the job.
    ok('GET', G, '/_all_docs?include_docs=true')
    ok('POST', G, '/_all_docs')
  })
})

describe('a dot-segment hidden under more than one layer of encoding (audit run-1 #11)', () => {
  // Express decodes the wildcard once and normalize() once more, and the result is interpolated into
  // the upstream URL -- so a third layer arrived at CouchDB as `%2e%2e`, which it resolves as `..`.
  const G = 'group-abc'
  it.each([
    '/%2e%2e/_users/_all_docs',
    '/%252e%252e/_users/_all_docs',
    '/%25252e%25252e/_users/_all_docs',
    '/doc%2F..%2F..%2F_users'
  ])('REFUSES %s', (p) => {
    expect(classifyEditorCouchRequest('GET', G, G, p).allowed).toBe(false)
  })

  it('still allows an ordinary document path', () => {
    expect(classifyEditorCouchRequest('GET', G, G, '/b1f0c2de-0000-4000-8000-000000000001').allowed).toBe(true)
  })
})

describe('a path the URL parser rewrites after the check (audit run-3 #12)', () => {
  // The router hands over decoded segments and WHATWG URL parsing strips tab/CR/LF (`.\t.` becomes `..`),
  // so the approved path must equal the path CouchDB receives.
  const G = 'group-abc'
  it.each([
    ['GET', '/.\t./_users/_all_docs'], ['GET', '/.\n./_users'], ['GET', '/.\r./_users'], ['GET', '/a\u0000b'],
    ['GET', '/./_security'], ['GET', '/_security/'], ['GET', '/a//b'], ['GET', '/a/./b'],
    ['DELETE', '/.'], ['DELETE', '/#'], ['DELETE', '/?x'], ['DELETE', '/./_design/x'], ['GET', '/doc#frag']
  ])('REFUSES %s %j', (method, p) => {
    expect(classifyEditorCouchRequest(method, G, G, p).allowed).toBe(false)
  })
  it.each([['GET', ''], ['GET', '/'], ['GET', '/_design/conflicts/_view/conflicts'], ['GET', '/doc:with:colons'], ['DELETE', '/form-response-1']])('admits %s %j', (method, p) => {
    expect(classifyEditorCouchRequest(method, G, G, p).allowed).toBe(true)
  })
})
