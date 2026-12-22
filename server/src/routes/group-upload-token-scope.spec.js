/**
 * What the site-wide upload token may write through the legacy upload routes (security/upload-token-scope.js):
 * only a form response, never a server-owned id, roster-owned document or the roster service account; forms.json is not consulted.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))
jest.mock('./log-upload.js', () => jest.fn())
jest.mock('./upload-author-gate.js', () => ({ unadmittedAuthor: async () => null, keepServerTrustStamp: async () => {}, callerRefusal: async () => null }))

const written = new Map()
jest.mock('../db.js', () => function DB (name) {
  return {
    get: async (id) => {
      if (name === 'groups' && id === 'group-a3a2a054') { return { _id: id } }
      if (written.has(`${name}/${id}`)) { return written.get(`${name}/${id}`) }
      throw Object.assign(new Error('missing'), { status: 404 })
    },
    put: async (doc) => { written.set(`${name}/${doc._id}`, { ...doc, _rev: '1-x' }); return { ok: true, id: doc._id } },
    post: async (doc) => { written.set(`${name}/generated`, doc); return { ok: true, id: 'generated' } }
  }
})

const express = require('express')
const request = require('supertest')
const pako = require('pako')
const { largeJson, largeText } = require('../security/body-limits.js')

const TOKEN = 'upload-token-for-this-suite'
const GROUP = 'group-a3a2a054'
const deflatedBody = (packet) => Buffer.from(pako.deflate(JSON.stringify(packet))).toString('latin1')
const response = (over = {}) => ({ _id: 'r-1', collection: 'TangyFormResponse', form: { id: 'form-maths' }, items: [], ...over })

describe.each([
  ['group-upload.js', './group-upload.js'],
  ['group-upload-without-get-rev.js', './group-upload-without-get-rev.js']
])('upload token write scope — %s', (_label, handlerPath) => {
  let app
  const send = (doc) => request(app).post(`/api/${GROUP}/upload`)
    .set('Authorization', TOKEN).set('Content-Type', 'text/plain').send(deflatedBody({ doc }))

  beforeEach(() => {
    written.clear()
    process.env.T_UPLOAD_TOKEN = TOKEN
    app = express()
    app.post('/api/:groupId/upload', require('../middleware/has-upload-token.js'), largeJson, largeText, require(handlerPath))
  })

  test('admit: a response to a form no longer in forms.json is stored', async () => {
    const res = await send(response({ _id: 'r-removed', form: { id: 'form-removed-from-forms-json' } }))
    expect(res.status).toBe(200)
    expect(written.get(`${GROUP}/r-removed`).form.id).toBe('form-removed-from-forms-json')
  })

  test('admit: a user-profile is stored', async () => {
    const res = await send(response({ _id: 'p-1', form: { id: 'user-profile' } }))
    expect(res.status).toBe(200)
    expect(written.has(`${GROUP}/p-1`)).toBe(true)
  })

  test('refuses module-registry', async () => {
    const res = await send(response({ _id: 'module-registry', modules: [{ id: 'x' }] }))
    expect(res.status).toBe(403)
    expect(res.body).toEqual({ error: 'refused_document' })
    expect(written.has(`${GROUP}/module-registry`)).toBe(false)
  })

  test('refuses overwriting a roster-owned document', async () => {
    written.set(`${GROUP}/student-1`, response({ _id: 'student-1', rosterOwned: true, form: { id: 'student-registration' }, name: 'orig', _rev: '1-a' }))
    const res = await send(response({ _id: 'student-1', form: { id: 'student-registration' }, name: 'tampered' }))
    expect(res.status).toBe(403)
    expect(written.get(`${GROUP}/student-1`).name).toBe('orig')
  })

  test('refuses a new document claiming rosterOwned', async () => {
    const res = await send(response({ _id: 'student-new', rosterOwned: true }))
    expect(res.status).toBe(403)
    expect(written.has(`${GROUP}/student-new`)).toBe(false)
  })

  test('refuses the roster service account', async () => {
    const res = await send(response({ _id: 'svc-other-id', form: { id: 'user-profile' }, rosterServiceAccount: true }))
    expect(res.status).toBe(403)
    expect(written.size).toBe(0)
  })

  test("refuses collection 'X'", async () => {
    const res = await send(response({ _id: 'x-1', collection: 'X' }))
    expect(res.status).toBe(403)
    expect(written.size).toBe(0)
  })

  // The roster guard's cross-group rule, applied to the token as it is to a device: a NEW profile
  // stamped with another group is refused; other records stamped with another group still upload.
  test('refuses a new user-profile stamped with another group', async () => {
    const res = await send(response({ _id: 'p-other', form: { id: 'user-profile' }, groupId: 'group-other' }))
    expect(res.status).toBe(403)
    expect(written.has(`${GROUP}/p-other`)).toBe(false)
  })

  // Audit run-5 #10: the token cannot re-attribute or delete a stored record it cannot prove it owns.
  test('refuses re-attributing an existing response to another user', async () => {
    written.set(`${GROUP}/resp-1`, response({ _id: 'resp-1', createdBy: 'user-A', _rev: '3-a', items: ['orig'] }))
    const res = await send(response({ _id: 'resp-1', _rev: '99-x', createdBy: 'user-B' }))
    expect(res.status).toBe(403)
    expect(written.get(`${GROUP}/resp-1`).createdBy).toBe('user-A')
  })

  test('refuses tombstoning an existing response', async () => {
    written.set(`${GROUP}/resp-1`, response({ _id: 'resp-1', createdBy: 'user-A', _rev: '3-a' }))
    const res = await send(response({ _id: 'resp-1', _rev: '99-x', createdBy: 'user-A', _deleted: true }))
    expect(res.status).toBe(403)
    expect(written.get(`${GROUP}/resp-1`)._deleted).toBeUndefined()
  })

  test('admit: a re-upload of an existing response that keeps its stamp', async () => {
    written.set(`${GROUP}/resp-1`, response({ _id: 'resp-1', createdBy: 'user-A', _rev: '3-a' }))
    const res = await send(response({ _id: 'resp-1', createdBy: 'user-A', items: ['edited'] }))
    expect(res.status).toBe(200)
    expect(written.get(`${GROUP}/resp-1`).items).toEqual(['edited'])
  })

  test('admit: a response stamped with another group still uploads', async () => {
    const res = await send(response({ _id: 'r-carried', groupId: 'group-other' }))
    expect(res.status).toBe(200)
    expect(written.has(`${GROUP}/r-carried`)).toBe(true)
  })
})
