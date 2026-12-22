/**
 * ADR-125 D4: coverage of `writeRefusal` is enforced by a test, not by memory.
 *
 * Every route, module entry or shared service that writes a database must either call `writeRefusal`
 * (security/write-scope.js) or be listed below with the control that makes it safe. A new file that
 * writes a database and is on neither list fails this spec, so a new door that forgets the check is
 * caught in CI. Each exemption is a claim about another control (CLAUDE.md): keep it specific.
 *
 * Discovery is textual (a write verb plus a database handle in the same file). It over-matches on
 * purpose: a false candidate costs one allowlist line.
 * ponytail: it reads only routes/, module index/routes files and shared services, and a handle under
 * another name escapes it. ADR-125 option C (a checked DB handle that is the only one routes can
 * reach) is the runtime upgrade if a door is ever missed.
 */
const fs = require('fs')
const path = require('path')

const SRC = path.join(__dirname, '..')

const EXEMPT = {
  // Companion or non-group databases only.
  'modules/case/index.js': 'groupNew hook writes the -log and -conflict-revs companion DBs and server-built views',
  'modules/csv/index.js': 'hooks write only the -reporting and -reporting-sanitized companion DBs',
  'modules/form-sharing/routes.js': 'writes the api-keys DB and client files, never a group DB',
  'modules/integration/routes.js': 'writes the {group}-integration companion DB',
  'modules/logstash/index.js': 'hook writes the {group}-logstash companion DB',
  'modules/mysql/index.js': 'hook writes the {group}-mysql companion DB',
  'modules/rshiny/index.js': 'hook writes the {group}-rshiny companion DB',
  'modules/synapse/index.js': 'hook writes the {group}-synapse companion DB',
  'routes/group-add-user.js': 'writes the users DB',
  'routes/group-csv.js': 'writes server-built dataset docs to csv_datasets',
  'shared/services/group/group.service.ts': 'writes the groups DB, _users session docs and server-built views; no caller doc in a group DB',
  'shared/services/group-device/group-device.service.ts': 'writes only {group}-devices',
  // Server-internal writers: the server chooses the id and builds the body.
  'routes/group-modules.js': 'enableModuleForGroup writes the server-owned module-registry for manifest-known modules',
  'modules/roster/routes.js': 'the roster import is the server writer of rosterOwned docs; templates are validated by template-store',
  // Another control already applies the guard's rules.
  'routes/group-sync-proxy.js': "device writes use the user's own CouchDB credential, so CouchDB runs the roster-guard",
  'routes/group-upload.js': 'tokenMayWrite (security/upload-token-scope.js) plus unadmittedAuthor; #10 TBD (ADR-125)',
  'routes/group-upload-without-get-rev.js': 'tokenMayWrite (security/upload-token-scope.js) plus unadmittedAuthor; #10 TBD (ADR-125)'
}

// Deleted 2026-11-25 (owner): unmounted admin-credential writers with no writeRefusal. They must not
// come back; a writer that is needed again is written through writeRefusal.
const DELETED = ['routes/group-doc.js', 'routes/group-doc-save.js', 'routes/group-doc-delete.js']

function walk (dir, out = []) {
  for (const name of fs.readdirSync(path.join(SRC, dir))) {
    if (['node_modules', 'container', 'ui'].includes(name)) continue
    const rel = `${dir}/${name}`
    if (fs.statSync(path.join(SRC, rel)).isDirectory()) walk(rel, out)
    else if (/\.(js|ts)$/.test(name) && !/\.spec\./.test(name)) out.push(rel)
  }
  return out
}

const candidates = [
  ...walk('routes'),
  ...walk('modules').filter(f => /\/(index|routes)\.js$/.test(f)),
  ...walk('shared/services').filter(f => /\.service\.ts$/.test(f))
].filter(f => {
  const s = fs.readFileSync(path.join(SRC, f), 'utf8')
  return /\.(put|post|bulkDocs|remove)\(/.test(s) && /\bDB\(|dbService|instantiate\(/.test(s)
})

// Both the import and a call whose result is used: an import alone, or a call left unread, is not a check.
const callsWriteRefusal = (f) => {
  const s = fs.readFileSync(path.join(SRC, f), 'utf8')
  return /write-scope(\.js)?['"]/.test(s) && /(=|return|\?|:)\s*writeRefusal\(/.test(s)
}

describe('every database writer calls writeRefusal or names the control that replaces it (ADR-125 D4)', () => {
  test('discovery finds the doors already known to need the check', () => {
    expect(candidates).toEqual(expect.arrayContaining(['routes/group-doc-write.js', 'shared/services/group-responses/group-responses.service.ts']))
  })

  test('no unclassified writer', () => {
    const unclassified = candidates.filter(f => !callsWriteRefusal(f) && !EXEMPT[f])
    expect(unclassified).toEqual([])
  })

  test('the known doors really call it', () => {
    expect(callsWriteRefusal('routes/group-doc-write.js')).toBe(true)
    expect(callsWriteRefusal('shared/services/group-responses/group-responses.service.ts')).toBe(true)
  })

  test('no exemption is stale', () => {
    expect(Object.keys(EXEMPT).filter(f => !candidates.includes(f))).toEqual([])
  })

  test('the deleted unmounted writers stay deleted', () => {
    expect(DELETED.filter(f => fs.existsSync(path.join(SRC, f)))).toEqual([])
  })
})
