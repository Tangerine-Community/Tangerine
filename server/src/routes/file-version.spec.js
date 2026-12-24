/**
 * A stale author must not overwrite a newer save: /editor/file/save refuses an older `baseVersion`
 * (mtimeMs), group-content reads carry it in `X-File-Version`, and editor/src/app/shared/file-version.ts reads it.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))
jest.mock('./editor-presence.js', () => ({ touch () {}, primaryEditor: () => null, primaryGroupEditor: () => null }))
jest.mock('../util/safe-names.js', () => ({ groupClientPath: (g, f) => require('path').join(global.CLIENT_DIR, f) }))

const fs = require('fs')
const os = require('os')
const path = require('path')
const express = require('express')
const request = require('supertest')
const { setFileVersion } = require('./file-version.js')
const save = require('./editor-file-save.js')
const { fileVersionOf, isStaleSave } = require('../../../editor/src/app/shared/file-version.ts')

let app
beforeEach(() => {
  global.CLIENT_DIR = fs.mkdtempSync(path.join(os.tmpdir(), 'file-version-'))
  fs.mkdirSync(path.join(global.CLIENT_DIR, 'form-a'))
  fs.writeFileSync(path.join(global.CLIENT_DIR, 'form-a', 'form.html'), '<tangy-form id="form-a"></tangy-form>')
  app = express()
  app.use(express.json())
  app.use('/content', express.static(global.CLIENT_DIR, { setHeaders: setFileVersion }))
  app.post('/save', (req, res) => save({ body: req.body, authorizedGroupId: 'group-a', user: { name: 'me' } }, res))
})

const headersOf = (res) => ({ get: (name) => res.headers[name.toLowerCase()] || null })

describe('file version round trip', () => {
  it('a read carries the file version the save check compares against', async () => {
    const res = await request(app).get('/content/form-a/form.html')
    expect(res.status).toBe(200)
    expect(fileVersionOf(headersOf(res))).toBe(fs.statSync(path.join(global.CLIENT_DIR, 'form-a', 'form.html')).mtimeMs)
  })

  it('admit: saving with the version just read is accepted and returns the next version', async () => {
    const version = fileVersionOf(headersOf(await request(app).get('/content/form-a/form.html')))
    const res = await request(app).post('/save').send({ filePath: './form-a/form.html', fileContents: 'mine', baseVersion: version })
    expect(res.status).toBe(200)
    expect(typeof res.body.version).toBe('number')
  })

  it('a save made from a copy read before someone else saved is refused as stale, newer save kept', async () => {
    const version = fileVersionOf(headersOf(await request(app).get('/content/form-a/form.html')))
    const file = path.join(global.CLIENT_DIR, 'form-a', 'form.html')
    fs.writeFileSync(file, 'theirs')
    const later = new Date(Date.now() + 5000)
    fs.utimesSync(file, later, later)
    const res = await request(app).post('/save').send({ filePath: './form-a/form.html', fileContents: 'mine', baseVersion: version })
    expect(res.status).toBe(409)
    expect(isStaleSave({ status: res.status, error: res.body })).toBe(true)
    expect(fs.readFileSync(file, 'utf8')).toBe('theirs')
  })

  it('a lock refusal is not mistaken for a stale save', () => {
    expect(isStaleSave({ status: 409, error: { status: 'locked' } })).toBe(false)
    expect(isStaleSave({ status: 500, error: {} })).toBe(false)
  })

  it('no header means no version (the save then skips the check, as before)', () => {
    expect(fileVersionOf({ get: () => null })).toBe(null)
  })

  // #3242: the browser asks again on every visit, so a changed group script is never served from its cache.
  it('a changed file is sent again, an unchanged one is not', async () => {
    const url = '/content/form-a/form.html'
    const first = await request(app).get(url)
    expect(first.headers['cache-control']).toBe('public, max-age=0')
    const ask = () => request(app).get(url).set('If-None-Match', first.headers.etag)
    expect((await ask()).status).toBe(304)
    fs.writeFileSync(path.join(global.CLIENT_DIR, 'form-a', 'form.html'), '<tangy-form id="form-a" title="changed"></tangy-form>')
    const changed = await ask()
    expect(changed.status).toBe(200)
    expect(changed.text).toContain('changed')
  })

  it('no group-content mount lets the browser cache without asking', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
    const mounts = source.match(/express\.static\(contentPath[^\n]*/g)
    expect(mounts.length).toBeGreaterThan(1)
    mounts.forEach(mount => expect(mount).not.toMatch(/maxAge|immutable|cacheControl/))
  })

  it('both group-content mounts send the version', () => {
    const source = fs.readFileSync(path.join(__dirname, '..', 'express-app.js'), 'utf8')
    for (const mount of ["'/app/:group/assets'", "'/editor/:group/content'"]) {
      const at = source.indexOf(`app.use(${mount}`)
      expect(at).toBeGreaterThan(-1)
      expect(source.slice(at, at + 400)).toMatch(/setHeaders: setFileVersion/)
    }
  })
})
