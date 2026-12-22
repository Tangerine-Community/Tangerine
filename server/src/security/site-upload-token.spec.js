/**
 * The three gates admitting `T_UPLOAD_TOKEN` share `hasSiteUploadToken`: a constant-time compare, false when the token is unconfigured.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} } }))
jest.mock('../db.js', () => function DB (name) {
  return { get: async (id) => { if (name === 'groups' && id === 'group-real') return { _id: id }; throw Object.assign(new Error('missing'), { status: 404 }) } }
})
jest.mock('pouchdb', () => function PouchDB () {
  return { get: async () => { throw Object.assign(new Error('missing'), { status: 404 }) } }
})

const fs = require('fs')
const path = require('path')
const express = require('express')
const request = require('supertest')
const cookieParser = require('cookie-parser')
// Required inside the tests, so the HTTP tests below also run against the gates before this helper existed.
const hasSiteUploadToken = (req) => require('./site-upload-token.js').hasSiteUploadToken(req)

const TOKEN = 'site-upload-token-0123456789'
const saved = process.env.T_UPLOAD_TOKEN
afterEach(() => { if (saved === undefined) delete process.env.T_UPLOAD_TOKEN; else process.env.T_UPLOAD_TOKEN = saved })
const withHeader = (authorization) => ({ headers: authorization === undefined ? {} : { authorization } })

describe('hasSiteUploadToken', () => {
  beforeEach(() => { process.env.T_UPLOAD_TOKEN = TOKEN })

  it('admits the configured token', () => {
    expect(hasSiteUploadToken(withHeader(TOKEN))).toBe(true)
  })

  it('refuses a wrong token of the same length, a prefix, a longer one, and case changes', () => {
    expect(hasSiteUploadToken(withHeader(TOKEN.replace(/9$/, '8')))).toBe(false)
    expect(hasSiteUploadToken(withHeader(TOKEN.slice(0, -1)))).toBe(false)
    expect(hasSiteUploadToken(withHeader(TOKEN + 'x'))).toBe(false)
    expect(hasSiteUploadToken(withHeader(TOKEN.toUpperCase()))).toBe(false)
  })

  it('refuses no header, an empty header, and a Bearer-prefixed token (the header IS the token)', () => {
    expect(hasSiteUploadToken(withHeader(undefined))).toBe(false)
    expect(hasSiteUploadToken(withHeader(''))).toBe(false)
    expect(hasSiteUploadToken(withHeader(`Bearer ${TOKEN}`))).toBe(false)
    expect(hasSiteUploadToken({})).toBe(false)
  })

  it('refuses everything when no token is configured: two absent values never admit', () => {
    delete process.env.T_UPLOAD_TOKEN
    expect(hasSiteUploadToken(withHeader(undefined))).toBe(false)
    expect(hasSiteUploadToken(withHeader('undefined'))).toBe(false)
    expect(hasSiteUploadToken(withHeader(''))).toBe(false)
    process.env.T_UPLOAD_TOKEN = ''
    expect(hasSiteUploadToken(withHeader(''))).toBe(false)
  })
})

describe('the three gates use it, and nothing compares the token by hand', () => {
  const MW = path.join(__dirname, '..', 'middleware')
  for (const file of ['has-upload-token.js', 'has-device-token-or-has-upload-token.js', 'is-authenticated-or-has-upload-token.js']) {
    it(file, () => {
      const src = fs.readFileSync(path.join(MW, file), 'utf8')
      expect(src).toMatch(/hasSiteUploadToken\(req\)/)
      expect(src).not.toMatch(/process\.env\.T_UPLOAD_TOKEN/)
    })
  }
})

// Each gate, over HTTP, in a route that names a group: the token admits a real group and nothing else.
describe.each([
  ['has-upload-token', 401],
  ['has-device-token-or-has-upload-token', 401],
  ['is-authenticated-or-has-upload-token', 401]
])('%s', (name, refusal) => {
  let app
  beforeAll(() => {
    app = express()
    app.use(cookieParser())
    app.get('/x/:groupId', require(`../middleware/${name}.js`), (req, res) => res.send({ ok: true }))
  })
  beforeEach(() => { process.env.T_UPLOAD_TOKEN = TOKEN })
  const get = (group, auth) => { const r = request(app).get(`/x/${group}`); return auth === undefined ? r : r.set('Authorization', auth) }

  it('admits the token to a group that exists', async () => {
    expect((await get('group-real', TOKEN)).status).toBe(200)
  })
  it('the token does not open a group that does not exist (404)', async () => {
    expect((await get('group-nope', TOKEN)).status).toBe(404)
  })
  it('refuses a wrong token', async () => {
    expect((await get('group-real', TOKEN.replace(/9$/, '8'))).status).toBe(refusal)
  })
  it('refuses no Authorization header', async () => {
    expect((await get('group-real')).status).toBe(refusal)
  })
  it('refuses the header "undefined" when no token is configured', async () => {
    delete process.env.T_UPLOAD_TOKEN
    expect((await get('group-real', 'undefined')).status).toBe(refusal)
  })
})
