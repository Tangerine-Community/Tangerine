/**
 * GET/PUT /app/:groupId/settings/app and /app/:groupId/settings/data-exports over real HTTP with the real gates.
 * Files are faked at the fs-extra boundary, keyed by full path.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const files = new Map()
jest.mock('fs-extra', () => ({
  readJson: async (p) => {
    if (p.endsWith('/translations.json')) hooks.duringLanguages()
    if (!files.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return JSON.parse(files.get(p))
  },
  readJsonSync: (p) => {
    if (!files.has(p)) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' })
    return JSON.parse(files.get(p))
  },
  writeJson: async (p, data) => { files.set(p, JSON.stringify(data)) },
  writeFileSync: (p, text) => { files.set(p, String(text)) },
  renameSync: (from, to) => { renames.push([from, to]); files.set(to, files.get(from)); files.delete(from) },
  pathExists: async (p) => files.has(p)
}))
const renames = []

const hooks = { duringLanguages () {} }
jest.mock('../reporting-identifiers.js', () => ({ formIdentifierNames: async () => ['student_name'] }))

const { DEFAULT_PII } = require('../group-settings.js')
const request = require('supertest')
const express = require('express')
const { createLoginJWT } = require('../auth-utils')
const isAuthenticated = require('../middleware/is-authenticated.js')
const { permitOnGroupIf } = require('../middleware/permitted.js')

const GROUP = 'group-sunrise'
const OTHER = 'group-harbour'
const APP_CONFIG = `/tangerine/groups/${GROUP}/client/app-config.json`
const OTHER_CONFIG = `/tangerine/groups/${OTHER}/client/app-config.json`
const REPORTING = `/tangerine/groups/${GROUP}/reporting-config.json`

const app = express()
app.use(express.json())
// Verbatim from express-app.js, same gates.
const settings = require('./group-settings.js')
app.use('/app/:groupId/settings/app', isAuthenticated, permitOnGroupIf('can_access_releases'), settings.appSettings)
app.use('/app/:groupId/settings/data-exports', isAuthenticated, permitOnGroupIf('can_access_download_csv'), settings.dataExports)

const tokenFor = (groups) => createLoginJWT({
  username: 'author',
  permissions: {
    sitewidePermissions: [],
    groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions }))
  }
})
const RELEASER = tokenFor({ [GROUP]: ['can_access_releases'] })
const EXPORTER = tokenFor({ [GROUP]: ['can_access_download_csv'] })
const FORMS = tokenFor({ [GROUP]: ['can_manage_forms'] })
const READER = tokenFor({ [GROUP]: [] })
const STRANGER = tokenFor({ [OTHER]: ['can_access_releases', 'can_access_download_csv'] })

const as = (token, method, url) => {
  const req = request(app)[method](url)
  return token ? req.set('Authorization', token) : req
}
const stored = (p) => JSON.parse(files.get(p))

beforeEach(() => {
  files.clear()
  hooks.duringLanguages = () => {}
  renames.length = 0
  files.set('/tangerine/translations/translations.json', JSON.stringify([
    { label: 'English', languageCode: 'en', languageDirection: 'ltr' },
    { label: 'Arabic', languageCode: 'ar', languageDirection: 'rtl' }
  ]))
  files.set(APP_CONFIG, JSON.stringify({ uploadToken: 'secret', languageCode: 'en', kioskMode: false, modules: ['csv', 'class'] }))
  files.set(OTHER_CONFIG, JSON.stringify({ kioskMode: false }))
  files.set(REPORTING, JSON.stringify({ pii: ['phone'], exclusions: ['x'] }))
})

describe('app settings', () => {
  it('reads the allowed settings, the languages and whether Teach is on', async () => {
    const res = await as(RELEASER, 'get', `/app/${GROUP}/settings/app`)
    expect(res.status).toBe(200)
    expect(res.body.settings.languageCode).toBe('en')
    expect(res.body.settings.uploadToken).toBeUndefined()
    expect(res.body.languages.map(l => l.languageCode)).toEqual(['en', 'ar'])
    expect(res.body.classEnabled).toBe(true)
  })

  it('writes a setting and keeps uploadToken', async () => {
    const res = await as(RELEASER, 'put', `/app/${GROUP}/settings/app`).send({ kioskMode: true, languageCode: 'ar' })
    expect(res.status).toBe(200)
    expect(stored(APP_CONFIG)).toMatchObject({ uploadToken: 'secret', kioskMode: true, languageCode: 'ar', languageDirection: 'rtl' })
    expect(res.body.settings.kioskMode).toBe(true)
    expect(stored(OTHER_CONFIG).kioskMode).toBe(false)
  })

  it('refuses an unknown key and writes nothing', async () => {
    const res = await as(RELEASER, 'put', `/app/${GROUP}/settings/app`).send({ kioskMode: true, uploadToken: 'mine' })
    expect(res.status).toBe(400)
    expect(res.body).toMatchObject({ code: 'UNKNOWN_SETTING', field: 'uploadToken' })
    expect(stored(APP_CONFIG)).toEqual({ uploadToken: 'secret', languageCode: 'en', kioskMode: false, modules: ['csv', 'class'] })
  })

  it('reports Teach off when app-config.json modules has no class, as the tablet reads it', async () => {
    files.set(APP_CONFIG, JSON.stringify({ ...stored(APP_CONFIG), modules: ['csv'] }))
    const res = await as(RELEASER, 'get', `/app/${GROUP}/settings/app`)
    expect(res.body.classEnabled).toBe(false)
  })

  it('refuses Teach settings when the class module is off', async () => {
    files.set(APP_CONFIG, JSON.stringify({ ...stored(APP_CONFIG), modules: ['csv'] }))
    const res = await as(RELEASER, 'put', `/app/${GROUP}/settings/app`).send({ teachProperties: { behaviorPrimaryThreshold: 85 } })
    expect(res.status).toBe(403)
    expect(res.body.code).toBe('CLASS_MODULE_OFF')
  })

  it('refuses a member without can_access_releases, a member of another group, and no session', async () => {
    expect((await as(READER, 'put', `/app/${GROUP}/settings/app`).send({ kioskMode: true })).status).toBe(403)
    expect((await as(STRANGER, 'put', `/app/${GROUP}/settings/app`).send({ kioskMode: true })).status).toBe(403)
    expect((await as(null, 'get', `/app/${GROUP}/settings/app`)).status).toBe(401)
    expect(stored(APP_CONFIG).kioskMode).toBe(false)
  })
})

describe('data exports', () => {
  it('reads the pii list and the inputs forms mark as PII', async () => {
    const res = await as(EXPORTER, 'get', `/app/${GROUP}/settings/data-exports`)
    expect(res.status).toBe(200)
    expect(res.body).toEqual({ pii: ['phone'], formIdentifiers: ['student_name'], suggested: false })
  })

  it('suggests the default list, not yet saved, when the group has no reporting-config.json', async () => {
    files.delete(REPORTING)
    const res = await as(EXPORTER, 'get', `/app/${GROUP}/settings/data-exports`)
    expect(res.body.pii).toEqual(DEFAULT_PII)
    expect(res.body.suggested).toBe(true)
    expect(files.has(REPORTING)).toBe(false)
  })

  it('marks a saved list as not suggested', async () => {
    const res = await as(EXPORTER, 'get', `/app/${GROUP}/settings/data-exports`)
    expect(res.body.suggested).toBe(false)
  })

  it('writes pii and keeps the other keys', async () => {
    const res = await as(EXPORTER, 'put', `/app/${GROUP}/settings/data-exports`).send({ pii: ['phone', 'first_name'] })
    expect(res.status).toBe(200)
    expect(stored(REPORTING)).toEqual({ pii: ['phone', 'first_name'], exclusions: ['x'] })
  })

  it('refuses a bad name and writes nothing', async () => {
    const res = await as(EXPORTER, 'put', `/app/${GROUP}/settings/data-exports`).send({ pii: ['bad name'] })
    expect(res.status).toBe(400)
    expect(stored(REPORTING).pii).toEqual(['phone'])
  })

  it('refuses a member without can_access_download_csv, form managers and releasers included', async () => {
    expect((await as(READER, 'put', `/app/${GROUP}/settings/data-exports`).send({ pii: [] })).status).toBe(403)
    expect((await as(FORMS, 'put', `/app/${GROUP}/settings/data-exports`).send({ pii: [] })).status).toBe(403)
    expect((await as(RELEASER, 'put', `/app/${GROUP}/settings/data-exports`).send({ pii: [] })).status).toBe(403)
    expect((await as(FORMS, 'get', `/app/${GROUP}/settings/data-exports`)).status).toBe(403)
    expect(stored(REPORTING).pii).toEqual(['phone'])
  })

  it('refuses app settings without can_access_releases, form managers and exporters included', async () => {
    expect((await as(FORMS, 'put', `/app/${GROUP}/settings/app`).send({ kioskMode: true })).status).toBe(403)
    expect((await as(EXPORTER, 'put', `/app/${GROUP}/settings/app`).send({ kioskMode: true })).status).toBe(403)
    expect((await as(FORMS, 'get', `/app/${GROUP}/settings/app`)).status).toBe(403)
    expect(stored(APP_CONFIG).kioskMode).toBe(false)
  })
})

describe('app settings: writing app-config.json', () => {
  it('keeps a change another writer saved while the PUT was reading the language list', async () => {
    hooks.duringLanguages = () => files.set(APP_CONFIG, JSON.stringify({ ...stored(APP_CONFIG), syncLevel: 'improved' }))
    const res = await as(RELEASER, 'put', `/app/${GROUP}/settings/app`).send({ kioskMode: true })
    expect(res.status).toBe(200)
    expect(stored(APP_CONFIG)).toMatchObject({ kioskMode: true, syncLevel: 'improved', uploadToken: 'secret' })
  })

  it('writes a temp file and renames it over app-config.json', async () => {
    await as(RELEASER, 'put', `/app/${GROUP}/settings/app`).send({ kioskMode: true })
    expect(renames).toHaveLength(1)
    expect(renames[0][1]).toBe(APP_CONFIG)
    expect(renames[0][0]).not.toBe(APP_CONFIG)
    expect(files.has(renames[0][0])).toBe(false)
  })
})

describe('express-app.js mounts these routers with the gates tested here', () => {
  it('gates app settings on can_access_releases and data exports on can_access_download_csv', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, '../express-app.js'), 'utf8')
    expect(src).toContain("app.use('/app/:groupId/settings/app', isAuthenticated, permitOnGroupIf('can_access_releases'), groupSettings.appSettings)")
    expect(src).toContain("app.use('/app/:groupId/settings/data-exports', isAuthenticated, permitOnGroupIf('can_access_download_csv'), groupSettings.dataExports)")
  })
})
