/**
 * Read URL versus save path: `assets` in `/app/:group/assets/...` is a label for the group's client
 * dir (no `client/assets` exists). Reads use `src: './assets/<formId>/form.html'` as is; saves use
 * `./<formId>/form.html`; adding the label twice 404s.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const fs = require('fs-extra')
const os = require('os')
const path = require('path')
const request = require('supertest')
const express = require('express')
const cookieParser = require('cookie-parser')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { belongsToGroup } = require('../middleware/permitted.js')

const GROUP = 'group-sunrise'
const FORM_ID = 'form-grade-3-reading'
/** Exactly what createForm() writes into forms.json. */
const SRC = `./assets/${FORM_ID}/form.html`
const FORM_HTML = '<tangy-form id="form-grade-3-reading" title="Grade 3 Reading"></tangy-form>'

let root
let app

const token = createLoginJWT({
  username: 'author',
  permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: GROUP, permissions: ['can_manage_forms'] }] }
})

beforeAll(async () => {
  root = await fs.mkdtemp(path.join(os.tmpdir(), 'tangerine-content-'))
  const clientDir = path.join(root, 'groups', GROUP, 'client')
  // The layout a real group has: forms at the top of the client directory, and NO `assets` directory.
  await fs.outputFile(path.join(clientDir, FORM_ID, 'form.html'), FORM_HTML)
  await fs.outputFile(path.join(clientDir, 'user-profile', 'form.html'), '<tangy-form id="user-profile"></tangy-form>')
  await fs.outputFile(path.join(clientDir, 'forms.json'), JSON.stringify([
    { id: FORM_ID, src: SRC, title: 'Grade 3 Reading' },
    { id: 'user-profile', src: './assets/user-profile/form.html', title: 'User Profile' }
  ]))

  app = express()
  app.use(cookieParser())
  // Verbatim from express-app.js, in the same order.
  app.use('/app/:group/', express.static(path.join(root, 'editor-dist')))
  app.use('/app/:group/assets', isAuthenticated, belongsToGroup, function (req, res, next) {
    return express.static(path.join(root, 'groups', req.params.group, 'client')).apply(this, arguments)
  })
  app.use('/app/:group/files', isAuthenticated, belongsToGroup, function (req, res, next) {
    return express.static(path.join(root, 'groups', req.params.group)).apply(this, arguments)
  })
})

afterAll(async () => { await fs.remove(root) })

const get = (url) => request(app).get(url).set('Authorization', token)

describe('reading a group file', () => {

  it('serves forms.json under the assets label, which is how the forms list loads', async () => {
    const res = await get(`/app/${GROUP}/assets/forms.json`)
    expect(res.status).toBe(200)
    expect(JSON.parse(res.text)).toHaveLength(2)
  })

  it('serves a form at the URL getForm() builds: /app/<group>/<src>, with nothing added', async () => {
    // `src` already carries the label, so this is the whole URL. Matches the rig: 200, 20732 bytes.
    const res = await get(`/app/${GROUP}/${SRC}`)
    expect(res.status).toBe(200)
    expect(res.text).toContain('Grade 3 Reading')
  })

  it('serves a platform form the same way', async () => {
    const res = await get(`/app/${GROUP}/./assets/user-profile/form.html`)
    expect(res.status).toBe(200)
  })

  it('404s if the label is added to a src that already has it', async () => {
    // The "fix" that was nearly applied to getForm(). It would have broken copy form, not repaired it.
    const res = await get(`/app/${GROUP}/assets/${SRC.replace('./', '')}`)
    expect(res.status).toBe(404)
  })

  it('404s if the label is omitted, which is why a save path is not a read URL', async () => {
    const res = await get(`/app/${GROUP}/${FORM_ID}/form.html`)
    expect(res.status).toBe(404)
  })

  it('binds the content mount to group membership', async () => {
    const stranger = createLoginJWT({
      username: 'stranger',
      permissions: { sitewidePermissions: [], groupPermissions: [{ groupName: 'group-harbour', permissions: ['can_manage_forms'] }] }
    })
    const res = await request(app).get(`/app/${GROUP}/assets/forms.json`).set('Authorization', stranger)
    expect(res.status).toBe(403)
  })

  it('refuses an anonymous reader', async () => {
    const res = await request(app).get(`/app/${GROUP}/assets/forms.json`)
    expect(res.status).toBe(401)
  })
})

describe('the save path is the same file, addressed the other way', () => {
  const { groupClientPath } = require('../util/safe-names.js')

  it('resolves createForm\'s filePath to the file the read URL serves', () => {
    // createForm saves `./<formId>/form.html` while recording `./assets/<formId>/form.html` as the
    // src. Both name `client/<formId>/form.html`; the difference is only whether the mount label is
    // present, and the save endpoint has no mount to label.
    expect(groupClientPath(GROUP, `./${FORM_ID}/form.html`))
      .toBe(`/tangerine/groups/${GROUP}/client/${FORM_ID}/form.html`)
  })

  it('would write the wrong file if a src were used as a save path', () => {
    // Guards the mirror-image mistake: saving with the src puts the form in a directory nothing
    // serves, and the label is not stripped on the way in.
    expect(groupClientPath(GROUP, SRC))
      .toBe(`/tangerine/groups/${GROUP}/client/assets/${FORM_ID}/form.html`)
  })
})
