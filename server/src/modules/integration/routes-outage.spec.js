/**
 * PUT/DELETE /api/:group/integration/pipelines/:id -- a failed read of the stored definition is not a
 * missing one: PUT must not skip the dual-group check, and DELETE must not answer 404.
 */
const express = require('express')
const request = require('supertest')

jest.mock('../../db.js', () => function FakeDB (name) {
  return {
    get: async (id) => {
      if (global.__integrationGetFails) { const e = new Error('couch unavailable'); e.status = 500; throw e }
      const doc = (global.__integrationDocs || {})[`${name}/${id}`]
      if (!doc) { const e = new Error('missing'); e.status = 404; throw e }
      return doc
    },
    put: async (doc) => {
      global.__integrationWrites = (global.__integrationWrites || []).concat([{ db: name, doc }])
      return { ok: true }
    }
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, error () {}, warn () {} }, clog () {} }))
jest.mock('../../middleware/is-authenticated.js', () => (req, res, next) => { req.user = global.__integrationUser; next() })

const routes = require('./routes.js')

const GROUP = 'group-dest'
const SOURCE = 'group-source'
const OTHER = 'group-other'
const ID = 'coach-school-digest'
const KEY = `${GROUP}-integration/integration-pipeline:${ID}`

// May configure the destination and read SOURCE -- but NOT OTHER, the group the stored pipeline reads.
const user = {
  name: 'author',
  memberships: [GROUP, SOURCE],
  groupPermissions: [
    { groupName: GROUP, permissions: ['can_configure_integration'] },
    { groupName: SOURCE, permissions: ['can_access_data'] }
  ]
}
const definition = (groupId) => ({
  source: { groupId },
  destination: { groupId: GROUP, formId: 'integration-digest' },
  correlate: { by: 'location', levels: ['School'] },
  inputs: [{ id: 'evals', match: { 'form.id': 'evaluation' }, aggregate: [{ fn: 'count', as: 'n' }] }]
})
const app = () => { const s = express(); routes.register(s, { isEnabled: async () => true }); return s }

beforeEach(() => {
  global.__integrationUser = user
  global.__integrationWrites = []
  global.__integrationGetFails = false
  global.__integrationDocs = {}
})

describe('PUT pipelines/:id', () => {
  it('ADMIT: a fresh definition the caller may read is written', async () => {
    const r = await request(app()).put(`/api/${GROUP}/integration/pipelines/${ID}`).send(definition(SOURCE))
    expect(r.status).toBe(200)
    expect(global.__integrationWrites).toHaveLength(1)
  })

  it('ADMIT of the refusal: a stored pipeline on a group the caller cannot read is refused 403', async () => {
    global.__integrationDocs[KEY] = Object.assign({ _id: `integration-pipeline:${ID}`, _rev: '1-a' }, definition(OTHER))
    const r = await request(app()).put(`/api/${GROUP}/integration/pipelines/${ID}`).send(definition(SOURCE))
    expect(r.status).toBe(403)
    expect(global.__integrationWrites).toEqual([])
  })

  it('a failed read of the stored definition answers 503 and writes nothing', async () => {
    global.__integrationDocs[KEY] = Object.assign({ _id: `integration-pipeline:${ID}`, _rev: '1-a' }, definition(OTHER))
    global.__integrationGetFails = true
    const r = await request(app()).put(`/api/${GROUP}/integration/pipelines/${ID}`).send(definition(SOURCE))
    expect(r.status).toBe(503)
    expect(global.__integrationWrites).toEqual([])
  })
})

describe('DELETE pipelines/:id', () => {
  it('ADMIT: deletes a stored definition the caller may read; 404 when absent', async () => {
    global.__integrationDocs[KEY] = Object.assign({ _id: `integration-pipeline:${ID}`, _rev: '1-a' }, definition(SOURCE))
    expect((await request(app()).delete(`/api/${GROUP}/integration/pipelines/${ID}`)).status).toBe(200)
    expect((await request(app()).delete(`/api/${GROUP}/integration/pipelines/nope`)).status).toBe(404)
  })

  it('a failed read answers 503, not 404 no-such-definition', async () => {
    global.__integrationDocs[KEY] = Object.assign({ _id: `integration-pipeline:${ID}`, _rev: '1-a' }, definition(SOURCE))
    global.__integrationGetFails = true
    const r = await request(app()).delete(`/api/${GROUP}/integration/pipelines/${ID}`)
    expect(r.status).toBe(503)
    expect(global.__integrationWrites).toEqual([])
  })
})
