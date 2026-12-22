/**
 * The site upload token must only admit a real GROUP: a name with no entry in `groups` must be refused.
 * All three upload-token gates are covered, since the token branch is copied in each.
 */
// Keyed by `<dbName>/<docId>`, so the mock can tell "`groups` holds this id" from "any database holds it".
let docs = {}
jest.mock('../db.js', () => jest.fn().mockImplementation((dbName) => ({
  get: (id) => Object.prototype.hasOwnProperty.call(docs, `${dbName}/${id}`)
    ? Promise.resolve(docs[`${dbName}/${id}`])
    : Promise.reject({ status: 404 })
})))

const { resetHotPathCache } = require('./hot-path-cache.js')
const hasUploadToken = require('../middleware/has-upload-token.js')
const isAuthenticatedOrHasUploadToken = require('../middleware/is-authenticated-or-has-upload-token.js')
const hasDeviceOrUploadToken = require('../middleware/has-device-token-or-has-upload-token.js')

const TOKEN = 'test-upload-token'
const GROUP = 'group-a3a2a054-ff74-4d4c-83c4-11f5d09be847'

function mkRes () {
  const res = { statusCode: 200, body: null }
  res.status = (code) => { res.statusCode = code; return res }
  res.send = (body) => { res.body = body; return res }
  return res
}
function mkReq (params) {
  return { url: '/x', params, query: {}, headers: { authorization: TOKEN }, header (n) { return this.headers[String(n).toLowerCase()] } }
}
async function run (gate, params) {
  const res = mkRes()
  const next = jest.fn()
  await gate(mkReq(params), res, next)
  return { admitted: next.mock.calls.length === 1, status: res.statusCode }
}

const GATES = [
  ['hasUploadToken', hasUploadToken, 'groupId'],
  ['isAuthenticatedOrHasUploadToken', isAuthenticatedOrHasUploadToken, 'groupId'],
  ['hasDeviceOrUploadToken', hasDeviceOrUploadToken, 'groupId'],
  ['hasDeviceOrUploadToken (:group)', hasDeviceOrUploadToken, 'group']
]

describe('the site upload token admits only a group that exists', () => {
  const saved = process.env.T_UPLOAD_TOKEN
  beforeAll(() => { process.env.T_UPLOAD_TOKEN = TOKEN })
  afterAll(() => { process.env.T_UPLOAD_TOKEN = saved })
  beforeEach(() => {
    resetHotPathCache()
    docs = { [`groups/${GROUP}`]: { _id: GROUP, label: 'Test group' } }
  })

  for (const [name, gate, param] of GATES) {
    it(`${name}: admits the token for a group listed in groups`, async () => {
      expect(await run(gate, { [param]: GROUP })).toEqual({ admitted: true, status: 200 })
    })

    it(`${name}: refuses the token for a name with no groups entry`, async () => {
      const r = await run(gate, { [param]: 'group-does-not-exist' })
      expect(r.admitted).toBe(false)
      expect(r.status).toBe(404)
    })
  }

  it('does not remember a refusal, so a group created a moment later is admitted', async () => {
    expect((await run(hasUploadToken, { groupId: 'group-new' })).admitted).toBe(false)
    docs['groups/group-new'] = { _id: 'group-new' }
    expect((await run(hasUploadToken, { groupId: 'group-new' })).admitted).toBe(true)
  })
})
