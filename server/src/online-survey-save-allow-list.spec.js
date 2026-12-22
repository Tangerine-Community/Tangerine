/**
 * A respondent holding the upload key must not store a fixed group-config id (module-registry) or set
 * delivery/attribution fields. Database keyed `<dbName>/<docId>`; the real hasSurveyUploadKey gate is mounted.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

const GROUP = 'group-sunrise'
const FORM = 'form-household-survey'
const KEY = '329369df-4a3f-4030-8e81-07e52d421614'
const posted = []
jest.mock('./db.js', () => function DB (name) {
  if (name === 'groups') {
    return { get: async (id) => {
      if (id === 'group-sunrise') return { _id: id, onlineSurveys: [{ formId: 'form-household-survey', published: true, uploadKey: '329369df-4a3f-4030-8e81-07e52d421614', locked: false }] }
      throw Object.assign(new Error('missing'), { status: 404 })
    } }
  }
  return {
    get: async (id) => { throw Object.assign(new Error('missing'), { status: 404, name: 'not_found' }) },
    post: async (doc) => { posted.push({ db: name, doc }); return { ok: true, id: doc._id || 'generated' } }
  }
})

const request = require('supertest')
const express = require('express')
const { saveResponse } = require('./online-survey.js')
const hasSurveyUploadKey = require('./middleware/has-online-survey-upload-key.js')

const app = express()
app.use(express.json())
app.post('/onlineSurvey/saveResponse/:groupId/:formId', hasSurveyUploadKey, saveResponse)
const save = (body) => request(app).post(`/onlineSurvey/saveResponse/${GROUP}/${FORM}`).set('formUploadToken', KEY).send(body)
beforeEach(() => { posted.length = 0 })

describe('POST /onlineSurvey/saveResponse', () => {
  test('admit: a normal response is stored', async () => {
    const res = await save({ collection: 'TangyFormResponse', form: { id: FORM }, items: [] })
    expect(res.status).toBe(200)
    expect(posted).toHaveLength(1)
    expect(posted[0].doc).toMatchObject({ form: { id: FORM }, formId: FORM })
  })

  test('a body naming _id module-registry does not store a document with that id', async () => {
    await save({ _id: 'module-registry', collection: 'TangyFormResponse', form: { id: FORM }, modules: [{ id: 'roster' }] })
    expect(posted.map(p => p.doc._id)).not.toContain('module-registry')
  })

  test('a body with accessUserIds / createdBy does not store those fields', async () => {
    await save({ collection: 'TangyFormResponse', form: { id: FORM }, accessUserIds: ['victim'], createdBy: 'someone-else' })
    for (const p of posted) {
      expect(p.doc.accessUserIds).toBeUndefined()
      expect(p.doc.createdBy).toBeUndefined()
    }
  })
})
