/**
 * The per-user rate limiter (`middleware/rate-limit-auth.js`) is disabled here and must be set before the router is
 * required: it would 429 these many requests and its timer keeps jest alive. It has its own spec.
 */
process.env.T_RATE_LIMIT_DISABLED = 'true'

/**
 * The trigger: a status change must recompute delivery (archiving revokes by recompute, not subtraction), and nothing else may.
 * Both directions are asserted; a reconcile on every import would be a full scan on every run. Import services are mocked.
 */

jest.mock('../../db.js', () => function FakeDB () {
  return {
    get: async () => { const e = new Error('missing'); e.status = 404; throw e },
    put: async () => ({ ok: true }),
    find: async () => ({ docs: [] })
  }
})
jest.mock('tangy-log', () => ({ log: { info () {}, error () {} }, clog () {} }))
jest.mock('../../middleware/is-authenticated.js', () => (req, res, next) => {
  // Group-scoped, not sitewide: the cross-group fix made group membership part of the gate, so a
  // sitewide-only user is refused here exactly as a real one would be.
  req.user = {
    username: 'tester',
    sitewidePermissions: [],
    // Per-test, so the privilege tests below can vary what the caller holds. Defaults to exactly what the
    // teacher import requires and nothing more -- the case that must NOT reach the credential stores.
    groupPermissions: [{
      groupName: 'group-abc',
      permissions: global.__testPermissions || ['can_import_roster', 'can_access_device_users']
    }]
  }
  next()
})
jest.mock('./services/case-definitions', () => ({ loadCaseDefinitions: async () => [] }))
jest.mock('./services/location-store', () => ({
  readList: async () => ({ locationsLevels: ['School'], locations: {} }),
  readFormsInfo: async () => [],
  CURRICULUM_LIST_NAME: 'curriculum-list'
}))

jest.mock('./services/students', () => ({ importStudents: jest.fn() }))
jest.mock('./services/teachers', () => ({ importTeachers: jest.fn() }))
jest.mock('./services/reconcile-all', () => ({
  reconcileAll: jest.fn(async () => ({ cores: { written: 3 }, responses: { written: 1, revoked: 1 } })),
  CURRICULUM_LIST_NAME: 'curriculum-list'
}))
jest.mock('../../user-block', () => ({ setTeacherBlocked: jest.fn(async () => ({ checked: 1, codesRevoked: 1, loginsChanged: 0 })) }))

const express = require('express')
const request = require('supertest')
const { importStudents } = require('./services/students')
const { importTeachers } = require('./services/teachers')
const { reconcileAll } = require('./services/reconcile-all')
const { setTeacherBlocked } = require('../../user-block')

const app = () => {
  const a = express()
  require('./routes').register(a, { tangyModules: null, isEnabled: async () => true })
  return a
}

const importResult = (over = {}) => Object.assign({
  report: { errors: [], warnings: [], unsafe: [], diffs: [] },
  applied: true,
  written: 1,
  statusChanges: { archived: 0, restored: 0, total: 0 }
}, over)

const settle = () => new Promise(resolve => setImmediate(resolve))

/** The background access update an applied import left behind, once it has ended. */
const accessUpdate = async () => {
  await settle()
  return (await request(app()).get('/api/v1/group-abc/roster/access-update')).body
}

beforeEach(() => { jest.clearAllMocks(); delete global.__testPermissions })
afterEach(async () => { delete global.__testPermissions; await settle() })

describe('POST /students triggers the reconcile only on a status change', () => {
  it('reconciles when a child was archived, and says why', async () => {
    importStudents.mockResolvedValue(importResult({ statusChanges: { archived: 2, restored: 0, total: 2 } }))

    const res = await request(app()).post('/api/v1/group-abc/roster/students').send({ rows: [], options: { dryRun: false } })

    expect(res.status).toBe(200)
    expect(res.body.accessUpdate).toMatchObject({ status: 'running' })
    const update = await accessUpdate()
    expect(reconcileAll).toHaveBeenCalledWith('group-abc', { write: true })
    // The update carries the reason for the recompute.
    expect(update).toMatchObject({ status: 'done' })
    expect(update.result.accessReconcile.becauseStatusChanged).toBe(2)
  })

  it('reconciles on a RESTORE too -- un-archiving has to give delivery back', async () => {
    importStudents.mockResolvedValue(importResult({ statusChanges: { archived: 0, restored: 1, total: 1 } }))
    await request(app()).post('/api/v1/group-abc/roster/students').send({ rows: [], options: { dryRun: false } })
    await accessUpdate()
    expect(reconcileAll).toHaveBeenCalled()
  })

  it('does NOT reconcile on a routine import that changed no status', async () => {
    importStudents.mockResolvedValue(importResult())
    await request(app()).post('/api/v1/group-abc/roster/students').send({ rows: [], options: { dryRun: false } })
    const update = await accessUpdate()
    expect(reconcileAll).not.toHaveBeenCalled()
    expect(update.result.accessReconcile).toBeUndefined()
  })

  it('does NOT reconcile on a DRY RUN, however many statuses it would change', async () => {
    importStudents.mockResolvedValue(importResult({ applied: false, statusChanges: { archived: 5, restored: 0, total: 5 } }))
    const res = await request(app()).post('/api/v1/group-abc/roster/students').send({ rows: [], options: { dryRun: true } })
    await settle()
    expect(reconcileAll).not.toHaveBeenCalled()
    expect(res.body.accessUpdate).toBeUndefined()
  })

  it('starts NO access update when the import itself failed', async () => {
    importStudents.mockRejectedValue(new Error('couch down mid-import'))
    const res = await request(app()).post('/api/v1/group-abc/roster/students').send({ rows: [], options: { dryRun: false } })
    await settle()
    expect(res.status).toBe(500)
    expect(res.body.accessUpdate).toBeUndefined()
    expect(reconcileAll).not.toHaveBeenCalled()
  })

  it('reports a FAILED reconcile instead of failing the import that already committed', async () => {
    // The rows are written by now. A 500 here would report a write that happened as one that did not, and
    // an operator would re-run the file looking for it.
    importStudents.mockResolvedValue(importResult({ statusChanges: { archived: 1, restored: 0, total: 1 } }))
    reconcileAll.mockRejectedValueOnce(new Error('couch unreachable'))

    const res = await request(app()).post('/api/v1/group-abc/roster/students').send({ rows: [], options: { dryRun: false } })

    expect(res.status).toBe(200)
    const update = await accessUpdate()
    expect(update).toMatchObject({ status: 'failed' })
    expect(update.result.accessReconcile).toMatchObject({ failed: true, message: 'couch unreachable', becauseStatusChanged: 1 })
  })
})

describe('POST /teachers reconciles and then shuts the doors', () => {
  it('reconciles FIRST and departs SECOND -- the order is not interchangeable', async () => {
    // The reconcile is what takes her children away; the departure shuts the doors she could return
    // through. Reversed, there is a window in which she is locked out and still being delivered records.
    const order = []
    reconcileAll.mockImplementation(async () => { order.push('reconcile'); return {} })
    setTeacherBlocked.mockImplementation(async () => { order.push('depart'); return { checked: 1 } })
    importTeachers.mockResolvedValue(importResult({
      statusChanges: { archived: 1, restored: 0, total: 1 },
      deactivatedProfileIds: ['t1']
    }))

    await request(app()).post('/api/v1/group-abc/roster/teachers').send({ rows: [], options: { dryRun: false } })
    const update = await accessUpdate()

    expect(order).toEqual(['reconcile', 'depart'])
    expect(setTeacherBlocked).toHaveBeenCalledWith('group-abc', ['t1'], true, { dryRun: false })
    expect(update.result.departure).toMatchObject({ checked: 1 })
  })

  it('departs on a DRY RUN too, but as a dry run -- the operator sees which doors would close', async () => {
    importTeachers.mockResolvedValue(importResult({
      applied: false,
      statusChanges: { archived: 1, restored: 0, total: 1 },
      deactivatedProfileIds: ['t1']
    }))

    const res = await request(app()).post('/api/v1/group-abc/roster/teachers').send({ rows: [], options: { dryRun: true } })

    expect(setTeacherBlocked).toHaveBeenCalledWith('group-abc', ['t1'], true, { dryRun: true })
    expect(res.body.departure).toMatchObject({ checked: 1 })
    expect(res.body.accessUpdate).toBeUndefined()
    expect(reconcileAll).not.toHaveBeenCalled()
  })

  it('does not touch the credential stores when no teacher was archived', async () => {
    importTeachers.mockResolvedValue(importResult({ deactivatedProfileIds: [] }))
    await request(app()).post('/api/v1/group-abc/roster/teachers').send({ rows: [], options: { dryRun: false } })
    const update = await accessUpdate()
    expect(setTeacherBlocked).not.toHaveBeenCalled()
    expect(update.result.departure).toBeUndefined()
  })

  it('reports a failed departure rather than a failed import', async () => {
    importTeachers.mockResolvedValue(importResult({
      statusChanges: { archived: 1, restored: 0, total: 1 },
      deactivatedProfileIds: ['t1']
    }))
    setTeacherBlocked.mockRejectedValueOnce(new Error('devices db unreachable'))

    const res = await request(app()).post('/api/v1/group-abc/roster/teachers').send({ rows: [], options: { dryRun: false } })

    expect(res.status).toBe(200)
    const update = await accessUpdate()
    expect(update).toMatchObject({ status: 'failed' })
    expect(update.result.departure).toMatchObject({ failed: true, message: 'devices db unreachable' })
  })
})

/**
 * Every door runs on the import's own authority: no `can_access_security` or `can_manage_group_users` gate on revoking
 * a code or disabling a login. These tests assert the absence of those gates, so re-adding one is deliberate.
 */
describe('the departure act needs no permission beyond the import\'s own', () => {
  const archivedTeacher = () => importTeachers.mockResolvedValue(importResult({
    statusChanges: { archived: 1, restored: 0, total: 1 },
    deactivatedProfileIds: ['t1']
  }))
  const post = () => request(app()).post('/api/v1/group-abc/roster/teachers').send({ rows: [], options: { dryRun: false } })

  it.each([
    [['can_import_roster', 'can_access_device_users'], 'import rights alone'],
    [['can_import_roster', 'can_access_device_users', 'can_access_security'], 'plus security'],
    [['can_import_roster', 'can_access_device_users', 'can_access_security', 'can_manage_group_users'], 'plus both']
  ])('closes every door for a caller with %j (%s)', async (permissions) => {
    global.__testPermissions = permissions
    archivedTeacher()
    await post()
    await accessUpdate()
    // Identical call whatever the caller holds. A capability argument reappearing here means a gate came
    // back with it.
    expect(setTeacherBlocked).toHaveBeenCalledWith('group-abc', ['t1'], true, { dryRun: false })
  })

  it('still REVOKES ACCESS for an import-only caller', async () => {
    // The line that matters. Gating the reconcile on credential permissions would leave a teacher marked
    // inactive and still receiving children, which is the bug this whole arc closed.
    global.__testPermissions = ['can_import_roster', 'can_access_device_users']
    archivedTeacher()
    await post()
    await accessUpdate()
    expect(reconcileAll).toHaveBeenCalledWith('group-abc', { write: true })
  })
})

describe('one import or access update per group at a time', () => {
  it('refuses an import while the last import\'s access update is still running', async () => {
    let release
    reconcileAll.mockImplementationOnce(() => new Promise(resolve => { release = resolve }))
    importStudents.mockResolvedValue(importResult({ statusChanges: { archived: 1, restored: 0, total: 1 } }))
    await request(app()).post('/api/v1/group-abc/roster/students').send({ rows: [], options: { dryRun: false } })

    const second = await request(app()).post('/api/v1/group-abc/roster/students').send({ rows: [], options: { dryRun: false } })
    expect(second.status).toBe(409)
    expect(second.body.code).toBe('ACCESS_UPDATING')
    expect((await request(app()).get('/api/v1/group-abc/roster/access-update')).body).toMatchObject({ status: 'running' })

    release({})
    expect(await accessUpdate()).toMatchObject({ status: 'done' })
    const third = await request(app()).post('/api/v1/group-abc/roster/students').send({ rows: [], options: { dryRun: false } })
    expect(third.status).toBe(200)
  })
})

describe('GET /access-update is for those who may import', () => {
  it('refuses a caller who may only view the roster', async () => {
    global.__testPermissions = ['can_view_roster']
    const res = await request(app()).get('/api/v1/group-abc/roster/access-update')
    expect(res.status).toBe(403)
  })

  it('answers a caller who may import (admit case)', async () => {
    global.__testPermissions = ['can_import_roster']
    const res = await request(app()).get('/api/v1/group-abc/roster/access-update')
    expect(res.status).toBe(200)
    expect(res.body.status).toEqual(expect.any(String))
  })
})
