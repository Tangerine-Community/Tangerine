/**
 * xlsform read + export routes over real HTTP with the real gates (isAuthenticated, belongsToGroup,
 * permitOnGroupIf) mounted by register(), the way express-app.js mounts them. Fixtures are invented forms.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
jest.mock('../../db.js', () => function DB () { return { get: async () => { throw Object.assign(new Error('missing'), { status: 404 }) } } })

const fs = require('fs')
const os = require('os')
const path = require('path')
const request = require('supertest')
const express = require('express')
const ExcelJS = require('exceljs')
const JSZip = require('jszip')
const { createLoginJWT } = require('../../auth-utils')
const { LIBRARY_VISIT } = require('./lib/engine/test/invented-forms.js')
const routes = require('./routes')

const GROUP = 'group-sunrise'
const OTHER = 'group-harbour'
const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'

const tokenFor = (groups) => createLoginJWT({
  username: 'author',
  permissions: { sitewidePermissions: [], groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions })) }
})
const EXPORTER = tokenFor({ [GROUP]: ['can_import_export_forms'] })
const IMPORTER = tokenFor({ [GROUP]: ['can_import_export_forms', 'can_manage_forms'] })
const NO_PERMISSION = tokenFor({ [GROUP]: ['can_manage_forms'] })
const STRANGER = tokenFor({ [OTHER]: ['can_import_export_forms', 'can_manage_forms'] })

const as = (token, url) => request(app).get(url).set('Authorization', token)
// Binary bodies (xlsx, zip) arrive as a Buffer.
const get = (token, url) => as(token, url).buffer(true).parse((res, cb) => { const c = []; res.on('data', x => c.push(x)); res.on('end', () => cb(null, Buffer.concat(c))) })
const base = (g = GROUP) => `/api/v1/${g}/xlsform`

let root, app
const cdir = (g = GROUP) => path.join(root, g, 'client')

const html = (id, title) => LIBRARY_VISIT.replace('id="library_visit"', `id="${id}"`).replace('title="Library visit"', `title="${title}"`)
function addForm (id, title, over = {}, { write = true } = {}) {
  const dir = cdir()
  const list = JSON.parse(fs.readFileSync(path.join(dir, 'forms.json'), 'utf8'))
  list.push({ id, title, src: `./assets/${id}/form.html`, ...over })
  fs.writeFileSync(path.join(dir, 'forms.json'), JSON.stringify(list))
  if (write) {
    fs.mkdirSync(path.join(dir, id), { recursive: true })
    fs.writeFileSync(path.join(dir, id, 'form.html'), html(id, title))
  }
}

function mount (deps = {}) {
  app = express()
  routes.register(app, { groupsRoot: root, isEnabled: async () => true, env: {}, ...deps })
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'xlsform-'))
  fs.mkdirSync(cdir(), { recursive: true })
  fs.writeFileSync(path.join(cdir(), 'forms.json'), '[]')
  addForm('visit', 'Library visit')
  addForm('hidden', 'Hidden form', { listed: false })
  addForm('old', 'Old form', { archived: true })
  addForm('user-profile', 'User profile')
  addForm('ghost', 'Ghost form', {}, { write: false })
  addForm('marche', 'Marché du village')
  addForm('marche2', 'Marché du village')
  mount()
})
afterEach(() => fs.rmSync(root, { recursive: true, force: true }))

const ROUTES = ['/permissions', '/forms', '/export?formIds=visit']

describe('gates', () => {
  it.each(ROUTES)('%s: a caller from another group is refused 403 (belongsToGroup)', async (r) => {
    expect((await as(STRANGER, base() + r)).status).toBe(403)
  })
  it.each(ROUTES.slice(1))('%s: a member without can_import_export_forms is refused 403', async (r) => {
    expect((await as(NO_PERMISSION, base() + r)).status).toBe(403)
  })
  it.each(ROUTES)('%s: the exporter is admitted 200', async (r) => {
    expect((await as(EXPORTER, base() + r)).status).toBe(200)
  })
  it('an unauthenticated caller is refused', async () => {
    expect((await request(app).get(base() + '/forms')).status).toBe(401)
  })
  it.each(ROUTES)('%s: 404 when the module is not enabled for the group', async (r) => {
    mount({ isEnabled: async () => false })
    const res = await as(EXPORTER, base() + r)
    expect(res.status).toBe(404)
    expect(res.body.code).toBe('NOT_FOUND')
  })
})

describe('GET /permissions', () => {
  it('says what the caller may do', async () => {
    expect((await as(EXPORTER, base() + '/permissions')).body).toEqual({ importExport: true, manageForms: false })
    expect((await as(IMPORTER, base() + '/permissions')).body).toEqual({ importExport: true, manageForms: true })
    expect((await as(NO_PERMISSION, base() + '/permissions')).body).toEqual({ importExport: false, manageForms: true })
  })
})

describe('GET /forms', () => {
  it('omits unlisted forms, keeps archived listed ones, flags platform forms', async () => {
    const res = await as(EXPORTER, base() + '/forms')
    const byId = Object.fromEntries(res.body.map(f => [f.id, f]))
    expect(byId.hidden).toBeUndefined()
    expect(byId.old).toEqual({ id: 'old', title: 'Old form', platform: false })
    expect(byId.visit.platform).toBe(false)
    expect(byId['user-profile'].platform).toBe(true)
  })
  it('omits a forms.json entry whose id is not a safe document id', async () => {
    addForm('_users', 'Sneaky', {}, { write: false })
    addForm('a/b', 'Sneaky two', {}, { write: false })
    const ids = (await as(EXPORTER, base() + '/forms')).body.map(f => f.id)
    expect(ids).not.toContain('_users')
    expect(ids).not.toContain('a/b')
    expect(ids).toContain('visit')
  })
})

describe('GET /export: form ids', () => {
  it('an unlisted form is 404 FORM_NOT_FOUND, the same as an absent one', async () => {
    const hidden = await as(EXPORTER, base() + '/export?formIds=hidden')
    const absent = await as(EXPORTER, base() + '/export?formIds=nothere')
    expect(hidden.status).toBe(404)
    expect(hidden.body.code).toBe('FORM_NOT_FOUND')
    expect(absent.status).toBe(404)
    expect(hidden.body.message.replace('hidden', 'X')).toBe(absent.body.message.replace('nothere', 'X'))
  })
  it.each(['..%2Fx', '_users', '..', 'a%2Fb', 'visit,_users'])('%s is 400 INVALID_FORM_ID', async (id) => {
    const res = await as(EXPORTER, base() + `/export?formIds=${id}`)
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('INVALID_FORM_ID')
  })
  it('no ids is 400, more than 50 is 400', async () => {
    expect((await as(EXPORTER, base() + '/export')).status).toBe(400)
    const many = Array.from({ length: 51 }, (_, i) => `f${i}`).join(',')
    expect((await as(EXPORTER, base() + `/export?formIds=${many}`)).status).toBe(400)
  })
  it('exactly 50 ids pass the cap (then 404 for absent forms)', async () => {
    const many = Array.from({ length: 50 }, (_, i) => `f${i}`).join(',')
    expect((await as(EXPORTER, base() + `/export?formIds=${many}`)).status).toBe(404)
  })
  it('a src that points outside the client folder is refused, never read', async () => {
    fs.writeFileSync(path.join(root, 'secret.html'), html('secret', 'Secret'))
    addForm('escape', 'Escape', { src: '../../secret.html' }, { write: false })
    const res = await as(EXPORTER, base() + '/export?formIds=escape')
    expect(res.status).toBe(404)
    expect(res.body.code).toBe('FORM_NOT_FOUND')
  })
  it('a listed entry whose src points at another (unlisted) form is refused 404, never read', async () => {
    addForm('decoy', 'Decoy', { src: './assets/hidden/form.html' }, { write: false })
    const res = await as(EXPORTER, base() + '/export?formIds=decoy')
    expect(res.status).toBe(404)
    expect(res.body.code).toBe('FORM_NOT_FOUND')
  })
  it('a src without ./assets/ that resolves to the entry\'s own form.html still exports', async () => {
    addForm('plain', 'Plain', { src: 'plain/form.html' })
    expect((await get(EXPORTER, base() + '/export?formIds=plain')).status).toBe(200)
  })
  it('a forms.json that parses but is not an array is no forms, not 500', async () => {
    fs.writeFileSync(path.join(cdir(), 'forms.json'), '{"visit":{"id":"visit"}}')
    const forms = await as(EXPORTER, base() + '/forms')
    expect(forms.status).toBe(200)
    expect(forms.body).toEqual([])
    expect((await as(EXPORTER, base() + '/export?formIds=visit')).status).toBe(404)
  })
  it('a listed form whose form.html is missing is 404 FORM_NOT_FOUND, not 500', async () => {
    const res = await as(EXPORTER, base() + '/export?formIds=ghost')
    expect(res.status).toBe(404)
    expect(res.body.code).toBe('FORM_NOT_FOUND')
  })
})

describe('GET /export: output', () => {
  it('one id is an .xlsx that opens', async () => {
    const res = await get(EXPORTER, base() + '/export?formIds=visit')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain(XLSX)
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(res.body)
    expect(wb.getWorksheet('survey')).toBeTruthy()
  })
  it('an archived listed form exports', async () => {
    expect((await get(EXPORTER, base() + '/export?formIds=old')).status).toBe(200)
  })
  it('several ids are a zip of one .xlsx each plus report.json, named from titles, deduplicated', async () => {
    const res = await get(EXPORTER, base() + '/export?formIds=visit,marche,marche2')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('application/zip')
    const zip = await JSZip.loadAsync(res.body)
    expect(Object.keys(zip.files).sort()).toEqual(['Library visit.xlsx', 'Marché du village (2).xlsx', 'Marché du village.xlsx', 'report.json'])
    const report = JSON.parse(await zip.file('report.json').async('string'))
    expect(report.forms.map(f => f.id)).toEqual(['visit', 'marche', 'marche2'])
    const wb = new ExcelJS.Workbook()
    await wb.xlsx.load(await zip.file('Library visit.xlsx').async('nodebuffer'))
    expect(wb.getWorksheet('survey')).toBeTruthy()
  })
  it('dryRun is the JSON report only, no file', async () => {
    const res = await as(EXPORTER, base() + '/export?formIds=visit,old&dryRun=true')
    expect(res.status).toBe(200)
    expect(res.headers['content-type']).toContain('application/json')
    expect(res.headers['content-disposition']).toBeUndefined()
    expect(res.body.forms.map(f => f.id)).toEqual(['visit', 'old'])
    expect(Array.isArray(res.body.forms[0].report)).toBe(true)
  })
  it('the download name comes from the title: ASCII filename plus filename*=UTF-8', async () => {
    const res = await get(EXPORTER, base() + '/export?formIds=marche')
    const cd = res.headers['content-disposition']
    expect(cd).toMatch(/^attachment; filename="[\x20-\x7e]+\.xlsx"; filename\*=UTF-8''/)
    expect(cd).toContain('filename="Marche-du-village.xlsx"')
    expect(cd).toContain("filename*=UTF-8''March%C3%A9%20du%20village.xlsx")
    expect(/[^\x20-\x7e]/.test(cd)).toBe(false)
  })
  it('a title that slugs to nothing still downloads', async () => {
    addForm('cjk', '市場')
    const cd = (await get(EXPORTER, base() + '/export?formIds=cjk')).headers['content-disposition']
    expect(cd).toContain('filename="form.xlsx"')
    expect(cd).toContain("filename*=UTF-8''%E5%B8%82%E5%A0%B4.xlsx")
  })
  it('a form.html that is not a form is 422, not 500', async () => {
    fs.writeFileSync(path.join(cdir(), 'visit', 'form.html'), 'plain text')
    expect((await as(EXPORTER, base() + '/export?formIds=visit')).status).toBe(422)
  })
})

describe('the real module gate', () => {
  it('uses effectiveModuleIds: on instance-wide, off when the site list lacks it', async () => {
    mount({ isEnabled: undefined, instanceModules: ['xlsform'] })
    expect((await as(EXPORTER, base() + '/forms')).status).toBe(200)
    mount({ isEnabled: undefined, instanceModules: [] })
    expect((await as(EXPORTER, base() + '/forms')).status).toBe(404)
  })
})
