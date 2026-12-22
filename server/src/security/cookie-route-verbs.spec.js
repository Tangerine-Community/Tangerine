/**
 * Run-5 #13: a cookie-only request with no Origin and no Sec-Fetch-Site (an old browser) is admitted for GET and
 * HEAD only (security/same-origin.js cookieRequestFromThisSite). That fallback is safe only while no cookie route
 * writes on GET -- so every cookie route answers the verb its caller uses, never all of them:
 *   - express-app.js: no `app.use`/`app.all` behind a session gate, except routers and static folders whose own
 *     handlers carry their verbs;
 *   - Nest core controllers: no @All, except the device controller authenticated by a token in the URL.
 */
const fs = require('fs')
const path = require('path')

const src = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
// Line comments only, as the other express-app.js guards do.
const lines = src.split(/\r?\n/).map(l => l.replace(/^\s*\/\/.*$/, ''))
const mountOf = (p) => lines.filter(l => new RegExp(`app\\.(use|all|get|post|put|patch|delete)\\('${p.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}'`).test(l))

describe('express-app.js: cookie routes answer one verb', () => {
  // A router or a static folder: the verbs live inside it (express.static answers GET/HEAD only).
  const ROUTERS_AND_STATIC = [
    '/api/:groupId/modules', '/app/:group/assets', '/app/:group/files', '/csv/',
    '/editor/:group/content/assets', '/editor/:group/content', '/mysql-api', '/app/:groupId/settings/app', '/app/:groupId/settings/data-exports',
  ]

  test('no catch-all mount behind isAuthenticated, except routers and static folders', () => {
    const catchAll = lines
      .filter(l => /app\.(use|all)\(\s*'/.test(l) && l.includes('isAuthenticated'))
      .map(l => l.match(/app\.(?:use|all)\(\s*'([^']+)'/)[1])
      .filter(p => !ROUTERS_AND_STATIC.includes(p))
    expect(catchAll).toEqual(['/api/:groupId/couch/:db{/*couchPath}']) // the CouchDB proxy: verbs are CouchDB's, sameOriginOnly in front
  })

  test.each([
    ['/app/:group/media-list', 'get'],
    ['/app/:groupId/csv-headers/:formId', 'get'],
    ['/app/:groupId/csv-templates/list', 'get'],
    ['/app/:groupId/csv-templates/create', 'post'],
    ['/app/:groupId/csv-templates/read/:templateId', 'get'],
    ['/app/:groupId/csv-templates/update', 'post'],
    ['/app/:groupId/csv-templates/delete/:templateId', 'delete'],
    ['/app/:group/media-upload', 'post'],
    ['/app/:group/media-delete', 'post'],
    ['/app/:groupId/location-lists/read', 'get'],
    ['/app/:groupId/location-list/create', 'put'],
    ['/app/:groupId/location-list/update', 'put'],
    ['/app/:groupId/location-list/delete', 'post'],
    ['/editor/unrelease-online-survey-app/:groupId/:formId/:releaseType/', 'post'],
  ])('%s is app.%s only', (p, verb) => {
    const mounts = mountOf(p)
    expect(mounts).toHaveLength(1)
    expect(mounts[0]).toContain(`app.${verb}('${p}'`)
  })

  test('the CouchDB proxy keeps sameOriginOnly in front of the session', () => {
    expect(mountOf('/api/:groupId/couch/:db{/*couchPath}')[0]).toMatch(/sameOriginOnly,\s*isAuthenticated/)
  })
})

describe('Nest core controllers: no @All behind the session', () => {
  const coreDir = path.join(__dirname, '..', 'core')
  const controllers = []
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).forEach(e => {
    const full = path.join(dir, e.name)
    if (e.isDirectory()) walk(full)
    else if (e.name.endsWith('.controller.ts')) controllers.push(full)
  })
  walk(coreDir)
  // Tablets call it with GET for register/did-sync, and it authenticates by the token in its URL, not the cookie.
  const TOKEN_IN_URL = ['group-device-public.controller.ts']

  test('finds the controllers', () => { expect(controllers.length).toBeGreaterThan(5) })

  test.each(controllers.map(c => [path.relative(coreDir, c), c]))('%s', (_name, file) => {
    if (TOKEN_IN_URL.includes(path.basename(file))) return
    expect(fs.readFileSync(file, 'utf8')).not.toMatch(/@All\(/)
  })
})
