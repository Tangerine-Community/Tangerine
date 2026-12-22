/**
 * Audit run-1 #15 — `_getCaseDefinition` joined the caller's `caseDefinitionId` onto the group content
 * directory. Express decodes route parameters, so `..%2F..%2F<file>` arrived as a real path and read a
 * JSON file outside the group (any group's case definitions, or any parseable file on disk).
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))
jest.mock('./db.js', () => jest.fn())

const fs = require('fs')
const express = require('express')
const request = require('supertest')
const { getCaseDefinition, createCase } = require('./case-api.js')

const GROUP = 'group-a'
const app = express()
app.use(express.json())
app.get('/case/getCaseDefinition/:groupId/:caseDefinitionId', getCaseDefinition)
app.post('/case/createCase/:groupId/:caseDefinitionId', createCase)

let asked
beforeEach(() => {
  asked = []
  jest.spyOn(fs, 'existsSync').mockImplementation((p) => { asked.push(p); return true })
  jest.spyOn(fs, 'readFileSync').mockImplementation((p) => { asked.push(p); return JSON.stringify({ id: 'from-disk' }) })
})
afterEach(() => jest.restoreAllMocks())

const norm = (p) => String(p).replace(/\\/g, '/')

describe('case definition path (#15)', () => {
  it('reads a definition inside the group content directory', async () => {
    const res = await request(app).get(`/case/getCaseDefinition/${GROUP}/case-type-1`)
    expect(res.status).toBe(200)
    expect(res.body.id).toBe('from-disk')
    expect(asked.map(norm)).toContain(`/tangerine/client/content/groups/${GROUP}/case-type-1.json`)
  })

  it.each([
    ['../group-b/case-type-1'],
    ['../../../../etc/passwd'],
    ['_design'],
  ])('refuses %s with 400 and never touches the filesystem', async (id) => {
    const res = await request(app).get(`/case/getCaseDefinition/${GROUP}/${encodeURIComponent(id)}`)
    expect(res.status).toBe(400)
    expect(asked).toEqual([])
  })

  it('refuses a traversal id on createCase before reading anything', async () => {
    const res = await request(app).post(`/case/createCase/${GROUP}/${encodeURIComponent('../group-b/case-type-1')}`).send({})
    expect(res.status).toBe(400)
    expect(asked).toEqual([])
  })
})
