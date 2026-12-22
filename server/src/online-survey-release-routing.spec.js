/**
 * Online-survey release routing with a '/' in the form title (`appName`).
 * Asserts the client encodes appName so it stays one URL segment, and the deprecated 5-param route is gone (a stray segment 404s).
 * Admit case: an encoded slash title reaches the handler intact with the uuid taken from the body.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const calls = { execFile: [] }
jest.mock('child_process', () => ({
  exec: (cmd, cb) => { if (cb) cb(null, { stdout: '', stderr: '' }) },
  execFile: (file, args, options, cb) => {
    if (typeof options === 'function') { cb = options; options = {} }
    calls.execFile.push({ file, args })
    if (cb) cb(null, { stdout: '', stderr: '' })
  }
}))
jest.mock('fs-extra', () => ({ readFile: async () => '{}', remove: async () => {}, appendFile: async () => {} }))
jest.mock('./db.js', () => jest.fn().mockImplementation(() => ({
  async get (id) { return { _id: id, groupName: id } },
  async put () { return { ok: true } }
})))

const fs = require('fs')
const path = require('path')
const request = require('supertest')
const express = require('express')
const { releaseOnlineSurveyApp } = require('./releases.js')

const GROUP = 'group-a'
const FORM = 'form-internal-behaviour'
const TITLE = 'Internal/External Behaviors' // the real title, with a slash
const KEY = 'a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d'

// The app under test mounts ONLY the release route, exactly as express-app.js declares it now: a single
// 4-param POST, key in the body. Auth/permission are proven elsewhere (policy-conformance) -- here the
// question is routing and the handler's key source, so the gate is a passthrough.
function mkApp () {
  const app = express()
  app.use(express.json())
  const pass = (req, res, next) => { req.user = { name: 't', isSuperAdmin: true }; next() }
  app.post('/editor/release-online-survey-app/:groupId/:formId/:releaseType/:appName/', pass, releaseOnlineSurveyApp)
  return app
}

beforeEach(() => { calls.execFile.length = 0 })

describe('online-survey release routing', () => {
  it('ADMITS an encoded slash title and passes the title intact + the BODY uuid to the script', async () => {
    const app = mkApp()
    const res = await request(app)
      .post(`/editor/release-online-survey-app/${GROUP}/${FORM}/prod/${encodeURIComponent(TITLE)}`)
      .send({ uploadKey: KEY, locked: false })
    expect(res.body).toEqual(expect.objectContaining({ statusCode: 200 }))
    const call = calls.execFile.find(c => String(c.file).includes('release-online-survey-app'))
    expect(call).toBeTruthy()
    // appName reaches the handler decoded, with the slash restored; the key is the body uuid, not the title.
    expect(call.args).toEqual([GROUP, FORM, 'prod', TITLE, KEY, 'false'])
  })

  it('404s a RAW (unencoded) slash title -- the extra segment matches no route, instead of being misread as a key', async () => {
    const app = mkApp()
    const res = await request(app)
      // TITLE interpolated raw -> .../prod/Internal/External%20Behaviors -> 5 segments
      .post(`/editor/release-online-survey-app/${GROUP}/${FORM}/prod/Internal/External%20Behaviors`)
      .send({ uploadKey: KEY, locked: false })
    expect(res.status).toBe(404)
    expect(calls.execFile.length).toBe(0)
  })

  it('404s the removed 5-param key-in-URL route (any method)', async () => {
    const app = mkApp()
    const get = await request(app).get(`/editor/release-online-survey-app/${GROUP}/${FORM}/prod/Survey/${KEY}`)
    expect(get.status).toBe(404)
    const post = await request(app).post(`/editor/release-online-survey-app/${GROUP}/${FORM}/prod/Survey/${KEY}`).send({})
    expect(post.status).toBe(404)
    expect(calls.execFile.length).toBe(0)
  })

  it('still REFUSES a non-uuid body key (the survey-silently-unsubmittable guard is intact)', async () => {
    const app = mkApp()
    const res = await request(app)
      .post(`/editor/release-online-survey-app/${GROUP}/${FORM}/prod/${encodeURIComponent(TITLE)}`)
      .send({ uploadKey: 'not-a-uuid', locked: false })
    expect(res.body).toEqual(expect.objectContaining({ statusCode: 400 }))
    expect(calls.execFile.length).toBe(0)
  })

  it('the deprecated 5-param :uploadKey route is gone from express-app.js (ties the removal to the source)', () => {
    const src = fs.readFileSync(path.join(__dirname, 'express-app.js'), 'utf8')
    // The only release-online-survey-app registration left is the 4-param POST.
    expect(src).toContain("app.post('/editor/release-online-survey-app/:groupId/:formId/:releaseType/:appName/'")
    expect(src).not.toMatch(/release-online-survey-app\/:groupId\/:formId\/:releaseType\/:appName\/:uploadKey/)
  })
})
