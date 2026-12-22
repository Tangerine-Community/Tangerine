/**
 * xlsform import (dry run and write) over real HTTP with the real gates, mounted by register() the
 * way express-app.js mounts it. Uploads are untrusted. Fixtures are invented workbooks.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
jest.mock('../../db.js', () => function DB () { return { get: async () => { throw Object.assign(new Error('missing'), { status: 404 }) } } })
// Records which budget each request was charged to; supertest is loopback, which the real limiters skip.
const mockLimiterUsed = []
jest.mock('../../middleware/rate-limit-auth.js', () => {
  const as = (name) => (req, res, next) => { mockLimiterUsed.push(name); next() }
  return { xlsformReadLimiter: as('read'), xlsformCheckLimiter: as('check'), xlsformWriteLimiter: as('write') }
})

const fs = require('fs')
const os = require('os')
const path = require('path')
const request = require('supertest')
const express = require('express')
const ExcelJS = require('exceljs')
const JSZip = require('jszip')
const { createLoginJWT } = require('../../auth-utils')
const editorPresence = require('../../routes/editor-presence.js')
const routes = require('./routes')

const GROUP = 'group-sunrise'
const OTHER = 'group-harbour'
const MB = 1024 * 1024

const tokenFor = (name, groups) => createLoginJWT({
  username: name,
  permissions: { sitewidePermissions: [], groupPermissions: Object.entries(groups).map(([groupName, permissions]) => ({ groupName, permissions })) }
})
const EXPORTER = tokenFor('exporter', { [GROUP]: ['can_import_export_forms'] })
const IMPORTER = tokenFor('importer', { [GROUP]: ['can_import_export_forms', 'can_manage_forms'] })
const MANAGER = tokenFor('manager', { [GROUP]: ['can_manage_forms'] })
const STRANGER = tokenFor('stranger', { [OTHER]: ['can_import_export_forms', 'can_manage_forms'] })

// An invented workbook from row arrays.
async function book ({ survey, choices, settings }) {
  const wb = new ExcelJS.Workbook()
  const add = (name, rows) => { if (rows) { const s = wb.addWorksheet(name); for (const r of rows) s.addRow(r) } }
  add('survey', survey)
  add('choices', choices)
  add('settings', settings)
  return Buffer.from(await wb.xlsx.writeBuffer())
}
const CLINIC = {
  survey: [
    ['type', 'name', 'label::English (en)', 'label::French (fr)'],
    ['integer', 'weight', 'Weight', 'Poids'],
    ['select_one yn', 'fever', 'Fever?', 'Fièvre ?']
  ],
  choices: [['list_name', 'name', 'label::English (en)', 'label::French (fr)'], ['yn', 'yes', 'Yes', 'Oui'], ['yn', 'no', 'No', 'Non']],
  settings: [['form_id', 'form_title'], ['clinic_visit', 'Clinic visit']]
}
const MARKET = {
  survey: [['type', 'name', 'label'], ['text', 'stall', 'Stall name'], ['integer', 'crates', 'Crates sold']],
  settings: [['form_id', 'form_title'], ['market_count', 'Market count']]
}
let clinic, market, bomb
beforeAll(async () => {
  clinic = await book(CLINIC)
  market = await book(MARKET)
  const z = new JSZip()
  z.file('xl/big.xml', Buffer.alloc(60 * MB))
  bomb = await z.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' })
})
const PDF = Buffer.from('%PDF-1.4\n1 0 obj << /Type /Catalog >> endobj\ntrailer << /Root 1 0 R >>\n%%EOF\n')

let root, tmpRoot, app
const cdir = () => path.join(root, GROUP, 'client')
const formsJson = () => JSON.parse(fs.readFileSync(path.join(cdir(), 'forms.json'), 'utf8'))
const snapshot = () => {
  const out = {}
  const walk = (d) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); e.isDirectory() ? walk(p) : (out[path.relative(cdir(), p)] = fs.readFileSync(p, 'utf8')) } }
  walk(cdir())
  return out
}

const base = (g = GROUP) => `/api/v1/${g}/xlsform`
// files: [[buffer, name, field?]]; choices: a value to JSON-encode, or a raw string.
function post (token, files, { dryRun = false, choices, group } = {}) {
  let r = request(app).post(base(group) + '/import' + (dryRun ? '?dryRun=true' : '')).set('Authorization', token)
  if (choices !== undefined) r = r.field('choices', typeof choices === 'string' ? choices : JSON.stringify(choices))
  for (const [buf, name, field = 'files'] of files) r = r.attach(field, buf, name)
  return r
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'xlsform-import-'))
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'xlsform-uploads-'))
  fs.mkdirSync(path.join(cdir(), 'visit'), { recursive: true })
  fs.writeFileSync(path.join(cdir(), 'visit', 'form.html'), '<tangy-form id="visit"></tangy-form>')
  fs.writeFileSync(path.join(cdir(), 'forms.json'), JSON.stringify([{ id: 'visit', title: 'Visit', src: './assets/visit/form.html' }]))
  app = express()
  routes.register(app, { groupsRoot: root, tmpRoot, isEnabled: async () => true })
  mockLimiterUsed.length = 0
})
afterEach(() => {
  fs.rmSync(root, { recursive: true, force: true })
  fs.rmSync(tmpRoot, { recursive: true, force: true })
})

describe('gates', () => {
  it('the importer (can_import_export_forms and can_manage_forms) is admitted 200, dry run and real', async () => {
    expect((await post(IMPORTER, [[clinic, 'clinic.xlsx']], { dryRun: true })).status).toBe(200)
    expect((await post(IMPORTER, [[clinic, 'clinic.xlsx']])).status).toBe(200)
  })
  it.each([[true], [false]])('dryRun=%s: the exporter without can_manage_forms is refused 403', async (dryRun) => {
    expect((await post(EXPORTER, [[clinic, 'clinic.xlsx']], { dryRun })).status).toBe(403)
  })
  it('a manager without can_import_export_forms is refused 403', async () => {
    expect((await post(MANAGER, [[clinic, 'clinic.xlsx']])).status).toBe(403)
  })
  it('a caller from another group is refused 403 and nothing is written', async () => {
    const before = snapshot()
    expect((await post(STRANGER, [[clinic, 'clinic.xlsx']])).status).toBe(403)
    expect(snapshot()).toEqual(before)
  })
  it('dry run is charged to the check budget, a real import to the write budget', async () => {
    await post(IMPORTER, [[clinic, 'clinic.xlsx']], { dryRun: true })
    await post(IMPORTER, [[clinic, 'clinic.xlsx']])
    expect(mockLimiterUsed).toEqual(['check', 'write'])
  })
  it('a dryRun only in the multipart body is a real import, charged to the write budget', async () => {
    const res = await request(app).post(base() + '/import').set('Authorization', IMPORTER).field('dryRun', 'true').attach('files', clinic, 'clinic.xlsx')
    expect(mockLimiterUsed).toEqual(['write'])
    expect(res.body.results[0].writtenId).toBe('clinic_visit')
  })
})

describe('dry run', () => {
  it('returns formHtml, report and plannedId, and writes nothing', async () => {
    const before = snapshot()
    const res = await post(IMPORTER, [[clinic, 'clinic.xlsx']], { dryRun: true })
    expect(res.status).toBe(200)
    const [r] = res.body.results
    expect(r).toMatchObject({ file: 'clinic.xlsx', ok: true, plannedId: 'clinic_visit', title: 'Clinic visit' })
    expect(r.formHtml).toContain('<tangy-form')
    expect(Array.isArray(r.report)).toBe(true)
    expect(r.writtenId).toBeUndefined()
    expect(snapshot()).toEqual(before)
  })
  it('same buffer and same choices: the dry-run formHtml is the form.html the import writes', async () => {
    const choices = [{ langMode: 'single', language: 'fr' }]
    const dry = (await post(IMPORTER, [[clinic, 'clinic.xlsx']], { dryRun: true, choices })).body.results[0]
    const real = (await post(IMPORTER, [[clinic, 'clinic.xlsx']], { choices })).body.results[0]
    expect(real.writtenId).toBe(dry.plannedId)
    expect(fs.readFileSync(path.join(cdir(), real.writtenId, 'form.html'), 'utf8')).toBe(dry.formHtml)
  })
})

describe('real import', () => {
  it('writes a new folder and an unlisted forms.json entry', async () => {
    const res = await post(IMPORTER, [[clinic, 'clinic.xlsx']])
    expect(res.status).toBe(200)
    const [r] = res.body.results
    expect(r).toMatchObject({ file: 'clinic.xlsx', ok: true, writtenId: 'clinic_visit' })
    expect(fs.readFileSync(path.join(cdir(), 'clinic_visit', 'form.html'), 'utf8')).toBe(r.formHtml)
    expect(formsJson()).toEqual([
      { id: 'visit', title: 'Visit', src: './assets/visit/form.html' },
      { id: 'clinic_visit', title: 'Clinic visit', src: './assets/clinic_visit/form.html', listed: false }
    ])
  })
  it('an existing form with the same id is untouched; the import gets a suffixed id with its root id rewritten', async () => {
    fs.mkdirSync(path.join(cdir(), 'clinic_visit'))
    fs.writeFileSync(path.join(cdir(), 'clinic_visit', 'form.html'), '<tangy-form id="clinic_visit">old</tangy-form>')
    const r = (await post(IMPORTER, [[clinic, 'clinic.xlsx']])).body.results[0]
    expect(r.writtenId).toMatch(/^clinic_visit-[a-z0-9]{6}$/)
    expect(fs.readFileSync(path.join(cdir(), 'clinic_visit', 'form.html'), 'utf8')).toBe('<tangy-form id="clinic_visit">old</tangy-form>')
    expect(fs.readFileSync(path.join(cdir(), r.writtenId, 'form.html'), 'utf8')).toContain(`id="${r.writtenId}"`)
    expect(formsJson().find(f => f.id === r.writtenId).listed).toBe(false)
  })
  it('Review Focus 1: two files wanting the same id get two different ids, both written', async () => {
    const res = await post(IMPORTER, [[clinic, 'a.xlsx'], [clinic, 'b.xlsx']])
    const [a, b] = res.body.results
    expect(a.ok && b.ok).toBe(true)
    expect(a.writtenId).toBe('clinic_visit')
    expect(b.writtenId).toMatch(/^clinic_visit-/)
    for (const id of [a.writtenId, b.writtenId]) {
      expect(fs.existsSync(path.join(cdir(), id, 'form.html'))).toBe(true)
      expect(formsJson().some(f => f.id === id)).toBe(true)
    }
  })
  it('a workbook title carrying markup reaches forms.json as text; plain and non-Latin titles are unchanged', async () => {
    const titled = (id, title) => book({ ...MARKET, settings: [['form_id', 'form_title'], [id, title]] })
    const res = await post(IMPORTER, [
      [await titled('evil', '<img src=x onerror=alert(1)>'), 'evil.xlsx'],
      [await titled('plain', 'Market count'), 'plain.xlsx'],
      [await titled('swahili', 'Hesabu ya soko — 市場'), 'swahili.xlsx']
    ])
    expect(res.body.results.map(r => r.writtenId)).toEqual(['evil', 'plain', 'swahili'])
    const title = (id) => formsJson().find(f => f.id === id).title
    expect(title('evil')).not.toContain('<')
    expect(title('evil')).toBe('&lt;img src=x onerror=alert(1)&gt;')
    expect(title('plain')).toBe('Market count')
    expect(title('swahili')).toBe('Hesabu ya soko — 市場')
  })
  it.each([['attendance'], ['reports'], ['user-profile']])('a workbook with form_id %s in a group without it never gets the platform id; dry run and import agree', async (id) => {
    const wb = await book({ ...MARKET, settings: [['form_id', 'form_title'], [id, 'Platform look-alike']] })
    const dry = (await post(IMPORTER, [[wb, 'p.xlsx']], { dryRun: true })).body.results[0]
    expect(dry.plannedId).toMatch(new RegExp(`^${id}-[a-z0-9]{6}$`))
    const real = (await post(IMPORTER, [[wb, 'p.xlsx']])).body.results[0]
    expect(real.writtenId).toMatch(new RegExp(`^${id}-[a-z0-9]{6}$`))
    // The suffix is random per request, so agreement is the planned id being the one written.
    expect(real.writtenId).toBe(real.plannedId)
    expect(fs.existsSync(path.join(cdir(), id))).toBe(false)
    expect(formsJson().some(f => f.id === id)).toBe(false)
  })
  it('the admit case: an ordinary form id is kept as it is', async () => {
    expect((await post(IMPORTER, [[market, 'm.xlsx']], { dryRun: true })).body.results[0].plannedId).toBe('market_count')
  })
  it('the dry run plans two different ids for the same pair', async () => {
    const [a, b] = (await post(IMPORTER, [[clinic, 'a.xlsx'], [clinic, 'b.xlsx']], { dryRun: true })).body.results
    expect(a.plannedId).not.toBe(b.plannedId)
  })
  it('Review Focus 2: a valid workbook and a renamed PDF: the first is written, the second refused NOT_XLSX', async () => {
    const [ok, pdf] = (await post(IMPORTER, [[clinic, 'clinic.xlsx'], [PDF, 'report.xlsx']])).body.results
    expect(ok).toMatchObject({ ok: true, writtenId: 'clinic_visit' })
    expect(pdf).toMatchObject({ file: 'report.xlsx', ok: false, code: 'NOT_XLSX' })
    expect(typeof pdf.message).toBe('string')
    expect(pdf.message.length).toBeGreaterThan(0)
  })
  it('a zip bomb is refused TOO_LARGE for that file only', async () => {
    const [b, ok] = (await post(IMPORTER, [[bomb, 'bomb.xlsx'], [market, 'market.xlsx']])).body.results
    expect(b).toMatchObject({ ok: false, code: 'TOO_LARGE' })
    expect(ok).toMatchObject({ ok: true, writtenId: 'market_count' })
  })
  it('an unexpected error converting one file is UNREADABLE for that file, never a 500', async () => {
    const convert = require('./lib/convert.js')
    const spy = jest.spyOn(convert, 'importWorkbook').mockImplementationOnce(async () => { throw new TypeError('boom at /secret/path') })
    try {
      const res = await post(IMPORTER, [[clinic, 'a.xlsx'], [market, 'b.xlsx']])
      expect(res.status).toBe(200)
      expect(res.body.results[0]).toEqual({ file: 'a.xlsx', ok: false, code: 'UNREADABLE', message: expect.not.stringContaining('/secret') })
      expect(res.body.results[1].ok).toBe(true)
    } finally { spy.mockRestore() }
  })
  it('a disk error on the second of three files: 200, the first stays written and reported, the rest not written', async () => {
    const real = fs.writeFileSync
    const spy = jest.spyOn(fs, 'writeFileSync').mockImplementation(function (file, ...rest) {
      if (String(file).includes('market_count')) throw Object.assign(new Error('EACCES: permission denied, open /secret/x'), { code: 'EACCES' })
      return real.call(this, file, ...rest)
    })
    let res
    try {
      res = await post(IMPORTER, [[clinic, 'a.xlsx'], [market, 'b.xlsx'], [clinic, 'c.xlsx']])
    } finally { spy.mockRestore() }
    expect(res.status).toBe(200)
    const [a, b, c] = res.body.results
    expect(a).toMatchObject({ file: 'a.xlsx', ok: true, writtenId: 'clinic_visit' })
    expect(fs.existsSync(path.join(cdir(), 'clinic_visit', 'form.html'))).toBe(true)
    expect(b).toEqual({ file: 'b.xlsx', ok: false, code: 'WRITE_FAILED', message: expect.not.stringContaining('/secret') })
    expect(c).toEqual({ file: 'c.xlsx', ok: false, code: 'NOT_WRITTEN', message: expect.any(String) })
    // writeCopy rolled back its own partial folder; the third was never attempted.
    expect(fs.readdirSync(cdir()).sort()).toEqual(['clinic_visit', 'forms.json', 'media', 'visit'])
    expect(formsJson().map(f => f.id)).toEqual(['visit', 'clinic_visit'])
  })
  it('refused while someone else has the group open in the editor; nothing written', async () => {
    const spy = jest.spyOn(editorPresence, 'viewGroup').mockReturnValue([{ user: 'colleague' }])
    try {
      const before = snapshot()
      const res = await post(IMPORTER, [[clinic, 'clinic.xlsx']])
      expect(res.status).toBe(409)
      expect(res.body.code).toBe('LOCKED')
      expect(snapshot()).toEqual(before)
    } finally { spy.mockRestore() }
  })
})

describe('upload shape', () => {
  it('a file under another field name is refused 400, nothing written, temp emptied', async () => {
    const before = snapshot()
    const res = await post(IMPORTER, [[clinic, 'a.xlsx'], [market, 'b.xlsx', 'other']])
    expect(res.status).toBe(400)
    expect(snapshot()).toEqual(before)
    expect(fs.readdirSync(tmpRoot)).toEqual([])
  })
  it('no file is 400', async () => {
    expect((await post(IMPORTER, [], { choices: [] })).status).toBe(400)
  })
  it('choices are matched to files by position, not by name; a shorter list leaves the rest default', async () => {
    const res = await post(IMPORTER, [[clinic, 'same.xlsx'], [clinic, 'same.xlsx'], [market, 'same.xlsx']],
      { dryRun: true, choices: [null, { langMode: 'single', language: 'fr' }] })
    expect(res.body.results.map(r => r.choicesApplied.langMode)).toEqual(['tlang', 'single', 'tlang'])
  })
  it.each([['not json', '{oops'], ['an object', '{"a":{}}'], ['a string', '"x"']])('choices that are %s: 400 BAD_CHOICES', async (_, raw) => {
    const res = await post(IMPORTER, [[clinic, 'clinic.xlsx']], { choices: raw })
    expect(res.status).toBe(400)
    expect(res.body.code).toBe('BAD_CHOICES')
    expect(fs.readdirSync(tmpRoot)).toEqual([])
  })
  it('a choice the schema refuses is BAD_CHOICES for that file only', async () => {
    const [a, b] = (await post(IMPORTER, [[clinic, 'a.xlsx'], [market, 'b.xlsx']], { choices: [{ nonsense: 1 }] })).body.results
    expect(a).toMatchObject({ ok: false, code: 'BAD_CHOICES' })
    expect(b.ok).toBe(true)
  })
  it('a 6 MB file is 413', async () => {
    expect((await post(IMPORTER, [[Buffer.alloc(6 * MB), 'big.xlsx']])).status).toBe(413)
  })
  it('a 5 MB file passes the size cap', async () => {
    const res = await post(IMPORTER, [[Buffer.alloc(5 * MB), 'five.xlsx']], { dryRun: true })
    expect(res.status).toBe(200)
    expect(res.body.results[0].code).toBe('NOT_XLSX')
  })
  it('21 files is 413; 20 is admitted', async () => {
    const files = (n) => Array.from({ length: n }, (_, i) => [PDF, `f${i}.xlsx`])
    expect((await post(IMPORTER, files(21), { dryRun: true })).status).toBe(413)
    expect((await post(IMPORTER, files(20), { dryRun: true })).status).toBe(200)
  })
  it('the temp folder is empty after a success and after a 413', async () => {
    expect((await post(IMPORTER, [[clinic, 'clinic.xlsx']])).status).toBe(200)
    expect(fs.readdirSync(tmpRoot)).toEqual([])
    expect((await post(IMPORTER, [[Buffer.alloc(6 * MB), 'big.xlsx']])).status).toBe(413)
    expect(fs.readdirSync(tmpRoot)).toEqual([])
  })
})

// A choice file sent as a sheet becomes a new location list in the group.
describe('choice file as a location list', () => {
  const schoolsBook = async () => {
    const wb = new ExcelJS.Workbook()
    const add = (name, rows) => { const s = wb.addWorksheet(name); for (const r of rows) s.addRow(r) }
    add('survey', [['type', 'name', 'label'], ['select_one_from_file schools.csv', 'school', 'School']])
    add('settings', [['form_id', 'form_title'], ['school_visit', 'School visit']])
    add('schools', [['region', 'name', 'label'], ['North', 's1', 'Hill School'], ['South', 's2', 'Bay School']])
    return Buffer.from(await wb.xlsx.writeBuffer())
  }
  const listFile = (id) => path.join(cdir(), 'locations', id + '.json')

  it('a real import writes locations/<file>.json and the form points at it', async () => {
    const r = (await post(IMPORTER, [[await schoolsBook(), 'visit.xlsx']])).body.results[0]
    expect(r.ok).toBe(true)
    const list = JSON.parse(fs.readFileSync(listFile('schools'), 'utf8'))
    expect(list).toMatchObject({ id: 'schools', name: 'schools', locationsLevels: ['region', 'schools'] })
    expect(Object.values(list.locations).map(l => l.label)).toEqual(['North', 'South'])
    expect(r.formHtml).toContain('location-src="./assets/locations/schools.json"')
  })
  it('a dry run writes no list', async () => {
    const r = (await post(IMPORTER, [[await schoolsBook(), 'visit.xlsx']], { dryRun: true })).body.results[0]
    expect(r.ok).toBe(true)
    expect(fs.existsSync(path.join(cdir(), 'locations'))).toBe(false)
  })
  it('an existing list with that id is untouched; the import writes schools-2', async () => {
    fs.mkdirSync(path.join(cdir(), 'locations'))
    fs.writeFileSync(listFile('schools'), '{"old":true}')
    const r = (await post(IMPORTER, [[await schoolsBook(), 'visit.xlsx']])).body.results[0]
    expect(fs.readFileSync(listFile('schools'), 'utf8')).toBe('{"old":true}')
    expect(JSON.parse(fs.readFileSync(listFile('schools-2'), 'utf8')).id).toBe('schools-2')
    expect(fs.readFileSync(path.join(cdir(), r.writtenId, 'form.html'), 'utf8')).toContain('./assets/locations/schools-2.json')
  })
})
