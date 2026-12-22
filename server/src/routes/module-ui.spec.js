/**
 * GET /editor-modules/:groupId/:moduleId/*path via supertest with the real gates and roster ui/.
 * Asserts the admit case plus refusals: no permission, non-member, unknown module, path escape.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { belongsToGroup } = require('../middleware/permitted.js')

const GROUP = 'group-sunrise'
const OTHER = 'group-harbour'

const app = express()
app.use(cookieParser())
app.use(express.json())
app.get('/editor-modules/:groupId/:moduleId{/*path}', isAuthenticated, belongsToGroup, require('./module-ui.js'))

const tokenFor = (groups, sitewide = []) => createLoginJWT({
  username: 'analyst',
  permissions: {
    sitewidePermissions: sitewide,
    groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions }))
  }
})
const VIEWER = tokenFor({ [GROUP]: ['can_view_roster'] })
const MEMBER_NO_PERM = tokenFor({ [GROUP]: [] })
const STRANGER = tokenFor({ [OTHER]: ['can_view_roster'] })
const as = (token, url) => request(app).get(url).set('Authorization', token)

describe('GET /editor-modules/:groupId/:moduleId', () => {

  it('serves the module UI to a member holding the module permission (admit)', async () => {
    const res = await as(VIEWER, `/editor-modules/${GROUP}/roster/index.html`).expect(200)
    expect(res.text).toContain('roster-import-app')
  })

  it('defaults to index.html when no file is named', async () => {
    const res = await as(VIEWER, `/editor-modules/${GROUP}/roster`).expect(200)
    expect(res.text).toContain('roster-import-app')
  })

  it('refuses a member who lacks the module permission', async () => {
    await as(MEMBER_NO_PERM, `/editor-modules/${GROUP}/roster/index.html`).expect(403)
  })

  it('refuses a stranger to the group (not a member)', async () => {
    await as(STRANGER, `/editor-modules/${GROUP}/roster/index.html`).expect(403)
  })

  it('404s an unknown / legacy module (no manifest ui)', async () => {
    await as(VIEWER, `/editor-modules/${GROUP}/logstash/index.html`).expect(404)
  })

  it('refuses a path that escapes the module ui/ dir into its server code', async () => {
    await as(VIEWER, `/editor-modules/${GROUP}/roster/..%2F..%2Froster%2Froutes.js`).expect(400)
  })

  it('refuses an unsafe module id', async () => {
    await as(VIEWER, `/editor-modules/${GROUP}/..%2F..%2F_users/index.html`).expect(400)
  })
})

/**
 * The helpers every module screen shares (owner, 2026-11-13), one file served on its own: it is the
 * only file under util/ the browser can reach, and it needs a signed-in user but no group.
 */
describe('GET /editor-modules/shared/ui-helpers.js', () => {
  const fs = require('fs')
  const path = require('path')
  const shared = express()
  shared.use(cookieParser())
  shared.get('/editor-modules/shared/ui-helpers.js', isAuthenticated, require('./module-ui.js').sharedHelpers)

  it('serves the shared helpers as JavaScript to any signed-in user (admit)', async () => {
    const res = await request(shared).get('/editor-modules/shared/ui-helpers.js').set('Authorization', MEMBER_NO_PERM).expect(200)
    expect(res.headers['content-type']).toMatch(/javascript/)
    expect(res.text).toContain('TangerineModuleUi')
  })

  it('refuses an anonymous caller', async () => {
    await request(shared).get('/editor-modules/shared/ui-helpers.js').expect(401)
  })

  it('is mounted ahead of the per-module route, which would read "shared" as a group id', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
    const sharedAt = src.indexOf("app.get('/editor-modules/shared/ui-helpers.js', isAuthenticated,")
    expect(sharedAt).toBeGreaterThan(-1)
    expect(sharedAt).toBeLessThan(src.indexOf("app.get('/editor-modules/:groupId/:moduleId{/*path}'"))
  })

  // The editor appends each module <script> itself; a dynamic script runs as soon as it arrives unless
  // async is turned off, so app.js could run before the helpers it reads.
  it('the editor host runs module scripts in page order', () => {
    const host = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'editor', 'src', 'app', 'groups', 'module-host', 'module-host.component.ts'), 'utf8')
    expect(host).toMatch(/el\.async = false/)
  })
})
