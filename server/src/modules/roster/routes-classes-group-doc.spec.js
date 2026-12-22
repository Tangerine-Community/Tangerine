process.env.T_RATE_LIMIT_DISABLED = 'true'

/**
 * POST /api/v1/:group/roster/classes -- an unreadable `groups` document stops the import.
 *
 * The group doc carries `rosterClassFieldPolicy`; only a missing doc (404) may proceed without it, any other read failure is 503.
 */
const express = require('express')
const request = require('supertest')

let mockGroupsGetFails = false
let mockApplied = false
const mockImportCalls = []
const mockAfterCalls = []

jest.mock('../../db.js', () => function FakeDB (name) {
  return {
    get: async (id) => {
      if (name === 'groups' && mockGroupsGetFails) { const e = new Error('couch unavailable'); e.status = 500; throw e }
      if (name === 'groups' && id === 'group-abc') return { _id: 'group-abc', rosterClassFieldPolicy: { grade: 'class_grade' } }
      const e = new Error('missing'); e.status = 404; throw e
    }
  }
})
jest.mock('./services/classes', () => Object.assign({}, jest.requireActual('./services/classes'), {
  importClasses: async (db, args) => {
    mockImportCalls.push(args)
    return { report: { errors: [] }, blockers: [], sets: [], applied: mockApplied }
  }
}))
jest.mock('./services/after-import', () => Object.assign({}, jest.requireActual('./services/after-import'), {
  afterClassImport: async (groupId, result, options) => {
    mockAfterCalls.push({ groupId, options })
    return { projection: null, accessReconcile: null }
  }
}))
jest.mock('./services/location-store', () => Object.assign({}, jest.requireActual('./services/location-store'), {
  readList: async () => ({ locationsLevels: ['School'], locations: {} })
}))
jest.mock('../../routes/device-credential-issue.js', () => Object.assign({}, jest.requireActual('../../routes/device-credential-issue.js'), {
  readUserTrustSets: async () => ({ trusted: { has: () => true }, blocked: new Set(), stated: { has: () => true } })
}))
jest.mock('./services/case-definitions', () => ({ loadCaseDefinitions: async () => [] }))
jest.mock('tangy-log', () => ({ log: { info () {}, error () {}, warn () {} }, clog () {} }))
jest.mock('../../middleware/is-authenticated.js', () => (req, res, next) => {
  req.user = { username: 'tester', sitewidePermissions: [], groupPermissions: [{ groupName: 'group-abc', permissions: ['can_import_roster'] }] }
  next()
})

const app = () => { const a = express(); require('./routes').register(a, { tangyModules: null, isEnabled: async () => true }); return a }
const post = () => request(app()).post('/api/v1/group-abc/roster/classes').send({ rows: [], options: { year: '2026' } })

const settle = () => new Promise(resolve => setImmediate(resolve))

beforeEach(() => { mockGroupsGetFails = false; mockApplied = false; mockImportCalls.length = 0; mockAfterCalls.length = 0 })
afterEach(settle)

it('ADMIT: the import runs WITH the group document and its class field policy', async () => {
  const res = await post()
  expect(res.status).toBe(200)
  expect(mockImportCalls).toHaveLength(1)
  expect(mockImportCalls[0].groupDoc.rosterClassFieldPolicy).toEqual({ grade: 'class_grade' })
})

it('an unreadable group document answers 503 and imports nothing', async () => {
  mockGroupsGetFails = true
  const res = await post()
  expect(res.status).toBe(503)
  expect(mockImportCalls).toHaveLength(0)
})

it('an applied import answers at once and updates access in the background', async () => {
  mockApplied = true
  const res = await request(app()).post('/api/v1/group-abc/roster/classes').send({ rows: [], options: { year: '2026', dryRun: false } })
  expect(res.status).toBe(200)
  expect(res.body.accessUpdate).toMatchObject({ status: 'running' })
  await settle()
  expect(mockAfterCalls).toEqual([{ groupId: 'group-abc', options: expect.objectContaining({ dryRun: false }) }])
  const update = await request(app()).get('/api/v1/group-abc/roster/access-update')
  expect(update.body).toMatchObject({ status: 'done', result: { projection: null, accessReconcile: null } })
})

it('a preview starts no access update', async () => {
  const res = await post()
  await settle()
  expect(res.body.accessUpdate).toBeUndefined()
  expect(mockAfterCalls).toHaveLength(0)
})
