/**
 * Post-import orchestration: asserts sequence and each step's behavior when the previous failed.
 * Collaborators are mocked; this checks which run, in what order, with what.
 */

jest.mock('./reconcile-all', () => ({ reconcileAll: jest.fn(async () => ({ ok: true, step: 'all' })) }))
jest.mock('../../../access-user-ids/reconcile', () => ({
  reconcileGroup: jest.fn(async () => ({ ok: true, step: 'cores' }))
}))
jest.mock('./placement', () => ({ projectGroup: jest.fn(async () => ({ written: 0 })) }))
jest.mock('./roster-active-marker', () => ({ markRosterActive: jest.fn(async () => {}) }))
jest.mock('./case-definitions', () => ({ loadCaseDefinitions: jest.fn(async () => []) }))
jest.mock('../../../user-block', () => ({ setTeacherBlocked: jest.fn(async () => ({ checked: 1 })) }))
jest.mock('../../../db.js', () => jest.fn().mockImplementation(name => ({ name })))

const { reconcileAll } = require('./reconcile-all')
const { reconcileGroup } = require('../../../access-user-ids/reconcile')
const { projectGroup } = require('./placement')
const { markRosterActive } = require('./roster-active-marker')
const { setTeacherBlocked } = require('../../../user-block')
const {
  reconcileAfterStatusChange, afterStudentImport, afterTeacherImport, afterClassImport
} = require('./after-import')

const applied = extra => Object.assign({ applied: true, report: { errors: [] } }, extra)
const statusChange = n => ({ statusChanges: { total: n } })

beforeEach(() => jest.clearAllMocks())

describe('reconcileAfterStatusChange', () => {
  it('runs the FULL four-step pass, not the cores-only one', async () => {
    // A deactivation has to reach the class-scoped records too: recomputing only the cores stops the child
    // arriving while her registers keep flowing to the same tablets.
    const result = await reconcileAfterStatusChange('g1', statusChange(3), 'POST /students')
    expect(reconcileAll).toHaveBeenCalledWith('g1', { write: true })
    expect(reconcileGroup).not.toHaveBeenCalled()
    expect(result).toMatchObject({ becauseStatusChanged: 3, step: 'all' })
  })

  it('does nothing, and says nothing, when no status changed', async () => {
    expect(await reconcileAfterStatusChange('g1', statusChange(0), 'x')).toBeUndefined()
    expect(await reconcileAfterStatusChange('g1', {}, 'x')).toBeUndefined()
    expect(reconcileAll).not.toHaveBeenCalled()
  })

  it('REPORTS a failure instead of throwing -- the import has already written', async () => {
    reconcileAll.mockRejectedValueOnce(new Error('couch unreachable'))
    const result = await reconcileAfterStatusChange('g1', statusChange(2), 'POST /teachers')
    expect(result).toMatchObject({ failed: true, becauseStatusChanged: 2, message: 'couch unreachable' })
  })
})

describe('afterClassImport after a New Year archive', () => {
  it('runs the FULL pass when New Year archived last term\'s classes, even though the file changed no status', async () => {
    reconcileAll.mockClear()
    reconcileGroup.mockClear()
    const result = applied({ written: 1, newYear: { result: { archived: ['old-1', 'old-2'] } } })

    const { accessReconcile } = await afterClassImport('group-a', result, { curriculumList: null })

    expect(reconcileAll).toHaveBeenCalledTimes(1)
    expect(reconcileGroup).not.toHaveBeenCalled()
    expect(accessReconcile.becauseNewYearArchived).toBe(2)
  })
})

describe('afterStudentImport', () => {
  it('reconciles when a status changed', async () => {
    const out = await afterStudentImport('g1', applied(statusChange(1)))
    expect(reconcileAll).toHaveBeenCalled()
    expect(out.accessReconcile).toMatchObject({ becauseStatusChanged: 1 })
  })

  it('does nothing on a dry run', async () => {
    expect(await afterStudentImport('g1', { applied: false, ...statusChange(5) })).toEqual({})
    expect(reconcileAll).not.toHaveBeenCalled()
  })
})

describe('afterTeacherImport', () => {
  it('reconciles BEFORE closing the doors', async () => {
    // Reversed, there is a window in which she is locked out and still being delivered records.
    const calls = []
    reconcileAll.mockImplementationOnce(async () => { calls.push('reconcile'); return {} })
    setTeacherBlocked.mockImplementationOnce(async () => { calls.push('depart'); return {} })
    await afterTeacherImport('g1', applied(Object.assign(statusChange(1), { deactivatedProfileIds: ['t1'] })))
    expect(calls).toEqual(['reconcile', 'depart'])
  })

  // No capabilities is the assertion: `can_manage_group_users` governs a different population
  // from these `tablet-user` records (see `server/src/user-block.js`).
  it('passes no capabilities at all -- every door runs on the import\'s own authority', async () => {
    await afterTeacherImport('g1', applied({ deactivatedProfileIds: ['t1'] }))
    expect(setTeacherBlocked).toHaveBeenCalledWith('g1', ['t1'], true, { dryRun: false })
  })

  it('runs the departure as a DRY RUN when the import was one', async () => {
    await afterTeacherImport('g1', { applied: false, deactivatedProfileIds: ['t1'] })
    expect(setTeacherBlocked).toHaveBeenCalledWith('g1', ['t1'], true, { dryRun: true })
  })

  it('skips the departure entirely when nobody departed', async () => {
    await afterTeacherImport('g1', applied(statusChange(1)))
    expect(setTeacherBlocked).not.toHaveBeenCalled()
  })

  // THERE IS NO MATCHING RESTORE CALL, and that is deliberate: re-activation happens inside the
  // apply loop (`ensureTrust` lifts the block, `ensureAccount` re-enables the login), not in a second
  // pass here. A "restoration" key appearing in this response would mean somebody rebuilt that pass.
  it('never calls the block service to UNBLOCK -- that is not this file\'s job', async () => {
    const out = await afterTeacherImport('g1', applied(statusChange(1)))
    expect(setTeacherBlocked).not.toHaveBeenCalledWith('g1', expect.anything(), false, expect.anything())
    expect(out.restoration).toBeUndefined()
  })

  it('reports a failed departure without losing the reconcile that succeeded', async () => {
    setTeacherBlocked.mockRejectedValueOnce(new Error('devices db down'))
    const out = await afterTeacherImport('g1', applied(Object.assign(statusChange(1), { deactivatedProfileIds: ['t1'] })))
    expect(out.accessReconcile).toMatchObject({ becauseStatusChanged: 1 })
    expect(out.departure).toMatchObject({ failed: true, message: 'devices db down' })
  })
})

describe('afterClassImport', () => {
  const opts = { curriculumList: { locations: {} }, dryRun: false }

  it('projects BEFORE it reconciles', async () => {
    // The union is derived from enrolment, so the access list can only be recomputed once `classId` is
    // settled. Reversed, the reconcile computes from a core the projection is about to move.
    const calls = []
    projectGroup.mockImplementationOnce(async () => { calls.push('project'); return { written: 2 } })
    reconcileGroup.mockImplementationOnce(async () => { calls.push('reconcile'); return {} })
    await afterClassImport('g1', applied({ enrolled: 4 }), opts)
    expect(calls).toEqual(['project', 'reconcile'])
  })

  it('marks the group roster-active on a real apply', async () => {
    await afterClassImport('g1', applied({ enrolled: 1 }), opts)
    expect(markRosterActive).toHaveBeenCalled()
  })

  it('does NOTHING on a dry run', async () => {
    expect(await afterClassImport('g1', applied({ enrolled: 9 }), { ...opts, dryRun: true })).toEqual({})
    expect(markRosterActive).not.toHaveBeenCalled()
    expect(projectGroup).not.toHaveBeenCalled()
    expect(reconcileGroup).not.toHaveBeenCalled()
  })

  it('a status change takes the WIDER pass, not the cores-only one', async () => {
    await afterClassImport('g1', applied(Object.assign(statusChange(2), { enrolled: 3 })), opts)
    expect(reconcileAll).toHaveBeenCalled()
    expect(reconcileGroup).not.toHaveBeenCalled()
  })

  it('reconciles when a run only ADDED A TEACHER and enrolled nobody', async () => {
    // The commonest reason to reconcile used to be the one case that skipped it: the new teacher received
    // the class document and none of its children.
    await afterClassImport('g1', applied({ enrolled: 0, written: 1 }), opts)
    expect(reconcileGroup).toHaveBeenCalled()
  })

  // Characterisation, not approval: adding a teacher to an existing class takes the cores-only pass
  // (`statusChanged` is 0). A teacher-set change needs the wider pass too; when fixed, this
  // expectation flips to `reconcileAll` and the two lines below come out.
  it('pins the KNOWN GAP: adding a teacher takes the cores-only pass, so class-scoped records are never restamped', async () => {
    await afterClassImport('g1', applied({ enrolled: 0, written: 1 }), opts)
    expect(reconcileGroup).toHaveBeenCalled()
    expect(reconcileAll).not.toHaveBeenCalled()
  })

  it('reconciles when only the PROJECTION moved somebody', async () => {
    projectGroup.mockResolvedValueOnce({ written: 5 })
    await afterClassImport('g1', applied({ enrolled: 0, written: 0 }), opts)
    expect(reconcileGroup).toHaveBeenCalled()
  })

  it('skips the reconcile when the apply changed nothing at all', async () => {
    await afterClassImport('g1', applied({ enrolled: 0, written: 0 }), opts)
    expect(reconcileGroup).not.toHaveBeenCalled()
    expect(reconcileAll).not.toHaveBeenCalled()
  })

  it('still reconciles when the PROJECTION failed', async () => {
    // A failed projection means some cores may be stale, which is a reason to recompute, not a reason to
    // skip it -- and the failure is reported either way.
    projectGroup.mockRejectedValueOnce(new Error('fold blew up'))
    const out = await afterClassImport('g1', applied({ enrolled: 2 }), opts)
    expect(out.projection).toMatchObject({ failed: true, message: 'fold blew up' })
    expect(reconcileGroup).toHaveBeenCalled()
  })

  it('a marker that could not be written does not stop the rest', async () => {
    markRosterActive.mockRejectedValueOnce(new Error('no write'))
    const out = await afterClassImport('g1', applied({ enrolled: 2 }), opts)
    expect(projectGroup).toHaveBeenCalled()
    expect(out.accessReconcile).toBeDefined()
  })

  it('reports a failed reconcile rather than throwing', async () => {
    reconcileGroup.mockRejectedValueOnce(new Error('nope'))
    const out = await afterClassImport('g1', applied({ enrolled: 2 }), opts)
    expect(out.accessReconcile).toMatchObject({ failed: true, message: 'nope' })
  })
})
