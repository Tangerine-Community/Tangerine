/**
 * `/db` has no consumers left in the editor: scans source so a missed or re-pasted call site fails here.
 * Read `group-route-guard.spec.js` before changing the parsing (comments stripped line-wise; split lines on /\r?\n/).
 */
const fs = require('fs')
const path = require('path')

const REPO = path.join(__dirname, '..', '..', '..')

/**
 * `content-sets/case-module` is permanently excluded (do not touch or migrate); its `/db` use stops when `/db` closes.
 * `custom-scripts.js.map` is generated and mirrors the last-built bundle.
 */
const EXCLUDED = [
  path.join('content-sets', 'case-module'),
  '.map'
]

function sourceFiles (relativeRoot) {
  const root = path.join(REPO, relativeRoot)
  const out = []
  const walk = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name === 'dist') { continue }
        walk(full)
      } else if (/\.(ts|js|html)$/.test(entry.name)) {
        out.push(full)
      }
    }
  }
  if (fs.existsSync(root)) { walk(root) }
  return out.filter(file => !EXCLUDED.some(excluded => file.includes(excluded)))
}

/**
 * Strip LINE comments only. A `/* ... *\/` sweep swallows a whole file on one unbalanced JSDoc, and
 * every file here documents what it stopped doing — so the doc comments have to survive being read
 * and then be ignored. `.*$` does not reach past `\r`, hence the explicit split.
 */
function code (file) {
  return fs.readFileSync(file, 'utf8')
    .split(/\r?\n/)
    .filter(line => !/^\s*(\/\/|\*|\/\*)/.test(line))
    .join('\n')
}

function offenders (relativeRoot, pattern) {
  return sourceFiles(relativeRoot)
    .filter(file => pattern.test(code(file)))
    .map(file => path.relative(REPO, file))
}

describe('nothing in the editor builds a /db URL any more', () => {
  it('the editor app does not', () => {
    // Revision history (`tangy-forms/tangy-form.service.ts`) and the conflict manager both go through
    // `/api/<groupId>/couch/<db>`.
    expect(offenders(path.join('editor', 'src'), /['"`]\/db\//)).toEqual([])
  })
})

describe('nothing asks the server for a CouchDB credential any more', () => {
  it('no client or editor code calls start-session', () => {
    // `POST /nest/group/start-session` mints an `adminUser-*` CouchDB account and returns its
    // credentials to a browser. It is deprecated in place; a caller coming back is a regression.
    expect(offenders(path.join('editor', 'src'), /nest\/group\/start-session/)).toEqual([])
    expect(offenders(path.join('client', 'src'), /nest\/group\/start-session/)).toEqual([])
  })

  it('the conflict manager holds no credential of its own', () => {
    // It used to parse `user:password@host` back out of the URL it was handed. Now the server holds
    // the CouchDB credential and the browser sends its own session cookie.
    const manager = path.join('editor', 'src', 'app', 'couchdb-conflict-manager', 'src')
    expect(offenders(manager, /btoa|Basic |password/)).toEqual([])
  })

  it('the editor still builds the conflict manager from source, not the stale bundle', () => {
    // `couchdb-conflict-manager/index.js` is a dead checked-in bundle (the editor builds `src/`), so the scan skips it;
    // if polyfills ever imports the bundle, the removed credential-parsing code returns untested.
    const polyfills = fs.readFileSync(path.join(REPO, 'editor', 'src', 'polyfills.ts'), 'utf8')
    expect(polyfills).toContain("./app/couchdb-conflict-manager/src/couchdb-conflict-manager.js")
  })
})

describe('the device sync path', () => {
  it('the client reaches the proxy by the route the server registered', () => {
    // A typo here fails silently in the worst way: the request 404s, sync reports a connection
    // problem, and the credentialed path still works — so nobody notices the migration did nothing.
    const transport = fs.readFileSync(
      path.join(REPO, 'client', 'src', 'app', 'sync', 'sync-transport.ts'), 'utf8')
    expect(transport).toContain('/api/${groupId}/sync/db')
    const expressApp = fs.readFileSync(path.join(REPO, 'server', 'src', 'express-app.js'), 'utf8')
    expect(expressApp).toContain("'/api/:groupId/sync/db{/*couchPath}'")
  })

  it('answers the APK cross-origin preflight before authenticating it', () => {
    // The APK WebView is cross-origin, so its OPTIONS preflight carries no Authorization header: `cors` must be
    // registered BEFORE the route, or `requireDeviceCredential` answers 401 and sync fails on the APK only.
    const source = fs.readFileSync(path.join(REPO, 'server', 'src', 'express-app.js'), 'utf8')
    expect(source.indexOf('app.use(cors(')).toBeGreaterThan(-1)
    expect(source.indexOf('app.use(cors(')).toBeLessThan(source.indexOf("'/api/:groupId/sync/db"))
  })

  it('every replication in the sync engine goes through one decision point', () => {
    // The half-migrated failure: the main sync moves to the proxy and a lock drain quietly reopens
    // the credentialed URL. `remoteDbFor` is that decision point; a bare `new PouchDB(...
    // syncSessionUrl)` outside it means a path was missed.
    const engine = code(path.join(REPO, 'client', 'src', 'app', 'sync', 'sync-couchdb.service.ts'))
    const bare = engine.match(/new PouchDB\([^)]*syncSessionUrl/g) || []
    // Exactly one: the fallback INSIDE remoteDbFor, which is reached only for a legacy group.
    expect(bare.length).toBe(1)
  })
})
