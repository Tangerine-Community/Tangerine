/**
 * `reconcileAll` orchestration: reads the trust store once and hands the same answer to every step.
 * Every step is mocked; this tests the order, the sharing and the isolation, not the recomputes.
 */
const mockTrust = () => ({ trusted: new Set(), blocked: new Set(), stated: new Set() })
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} }, clog () {} }))

jest.mock('../../../db.js', () => function DB (groupId) { return { groupId } })
jest.mock('./roster-active-marker', () => ({ isRosterActive: jest.fn(async () => true) }))
jest.mock('./location-store', () => ({ readList: jest.fn(async () => []) }))
jest.mock('./case-definitions', () => ({ loadCaseDefinitions: jest.fn(async () => ({})) }))
jest.mock('./placement', () => ({ projectGroup: jest.fn(async () => ({ checked: 0, written: 0 })) }))
jest.mock('../../../routes/device-credential-issue', () => ({ readUserTrustSets: jest.fn(async () => mockTrust()) }))
jest.mock('../../../access-user-ids/reconcile', () => ({
  reconcileGroup: jest.fn(async () => ({ checked: 0, written: 0 })),
  reconcileClassAccess: jest.fn(async () => ({ checked: 0, written: 0, deactivatedTeachers: 0 }))
}))
jest.mock('../../../access-user-ids/reconcile-responses', () => ({
  reconcileResponseAccess: jest.fn(async () => ({ stampable: 0, written: 0, teacherless: 0 })),
  reconcileStudentLogAccess: jest.fn(async () => ({ stampable: 0, written: 0, teacherless: 0 })),
  reconcilePlacementLogAccess: jest.fn(async () => ({ stampable: 0, written: 0, unknownStudent: 0, conflicts: 0 }))
}))
jest.mock('../../../access-user-ids/revoke-deactivated', () => ({
  revokeDeactivatedAccess: jest.fn(async () => ({
    deactivatedTeachers: 0, scanned: 0, drifted: [], written: 0, emptied: 0, conflicts: 0
  }))
}))

const { isRosterActive } = require('./roster-active-marker')
const { readUserTrustSets } = require('../../../routes/device-credential-issue')
const { reconcileGroup, reconcileClassAccess } = require('../../../access-user-ids/reconcile')
const {
  reconcileResponseAccess, reconcileStudentLogAccess, reconcilePlacementLogAccess
} = require('../../../access-user-ids/reconcile-responses')
const { revokeDeactivatedAccess } = require('../../../access-user-ids/revoke-deactivated')
const { reconcileAll } = require('./reconcile-all')

const GROUP = 'group-sunrise'

// `clearAllMocks` resets calls but LEAVES implementations standing, which is what makes the default
// resolutions above survive every test. A test that wants a different answer says so itself.
beforeEach(() => {
  jest.clearAllMocks()
  isRosterActive.mockResolvedValue(true)
  readUserTrustSets.mockResolvedValue(mockTrust())
})

const optionsOf = (fn) => fn.mock.calls[0][1]

describe('the trust sets reach every step that can use them', () => {
  const sets = () => ({ trusted: new Set(['trusted-teacher']), blocked: new Set(['blocked-teacher']), stated: new Set(['trusted-teacher', 'blocked-teacher']) })

  it('hands the SAME trust to the cores, the responses, the eval log and the classes', async () => {
    const userTrust = sets()
    readUserTrustSets.mockResolvedValue(userTrust)

    await reconcileAll(GROUP)

    // `toBe`, not `toEqual`: one object shared, so no two steps can disagree about who is trusted even
    // if a confirmation lands mid-pass.
    expect(optionsOf(reconcileGroup).userTrust).toBe(userTrust)
    expect(optionsOf(reconcileResponseAccess).userTrust).toBe(userTrust)
    expect(optionsOf(reconcileStudentLogAccess).userTrust).toBe(userTrust)
    expect(optionsOf(reconcileClassAccess).userTrust).toBe(userTrust)
  })

  it('reads the devices store ONCE for the whole pass', async () => {
    await reconcileAll(GROUP)
    expect(readUserTrustSets).toHaveBeenCalledTimes(1)
    expect(readUserTrustSets).toHaveBeenCalledWith(GROUP)
  })

  // The placement log copies the cores' lists rather than computing its own, so passing it the trust would
  // imply it filters by something it never reads. Step 2 is what makes those lists correct.
  it('does not hand it to the placement log, which inherits from the cores', async () => {
    readUserTrustSets.mockResolvedValue(sets())
    await reconcileAll(GROUP)
    expect(optionsOf(reconcilePlacementLogAccess).userTrust).toBeUndefined()
  })

  it('reports how many users are trusted and blocked, so a summary shows what the pass saw', async () => {
    readUserTrustSets.mockResolvedValue({ trusted: new Set(['a', 'b', 'c']), blocked: new Set(['d']), stated: new Set(['a', 'b', 'c', 'd']) })
    const summary = await reconcileAll(GROUP)
    expect(summary.trust).toEqual({ trustedUsers: 3, blockedUsers: 1 })
  })

  // ADMIT CASE. A group where nobody is trusted yet is an answer, not a failure: every step still runs.
  it('runs every step on an empty answer', async () => {
    const summary = await reconcileAll(GROUP)
    expect(summary.cores).toBeDefined()
    expect(summary.responses).toBeDefined()
    expect(summary.evalLog).toBeDefined()
    expect(summary.placementLog).toBeDefined()
    expect(summary.classAccess).toBeDefined()
    expect(summary.revoked).toBeDefined()
  })

  // FAIL-CLOSED. An unreadable trust store must write NOTHING that depends on trust -- not "nobody
  // is trusted" (strip every teacher) and not "everybody is" (put every unconfirmed profile back). The
  // steps that need it are not called; the next sync runs the pass again.
  it('skips every trust step, and says so, when the trust store cannot be read', async () => {
    readUserTrustSets.mockRejectedValue(new Error('devices database unreachable'))
    const summary = await reconcileAll(GROUP)
    expect(summary.trust).toEqual({ failed: 'devices database unreachable' })
    for (const step of [reconcileGroup, reconcileResponseAccess, reconcileStudentLogAccess, reconcileClassAccess, revokeDeactivatedAccess]) {
      expect(step).not.toHaveBeenCalled()
    }
    for (const key of ['cores', 'responses', 'evalLog', 'classAccess', 'revoked']) {
      expect(summary[key]).toEqual({ skipped: 'trust-unreadable' })
    }
    // The steps that do not read trust still run.
    expect(summary.projection).toBeDefined()
    expect(reconcilePlacementLogAccess).toHaveBeenCalled()
  })
})

describe('the gate and the isolation', () => {
  it('does not read the devices store for a group with no roster data', async () => {
    // Every sync of every group calls this. A group delivered by the location axis instead earns nothing
    // from any step, and must not pay an `allDocs` on `{group}-devices` to find that out.
    isRosterActive.mockResolvedValue(false)
    const summary = await reconcileAll(GROUP)
    expect(summary).toEqual({ skipped: 'no-roster-data' })
    expect(readUserTrustSets).not.toHaveBeenCalled()
    expect(reconcileGroup).not.toHaveBeenCalled()
  })

  it('runs the class recompute even when an earlier step throws', async () => {
    // Finding 65's document is the last step, and a failure above it must not be what leaves a departed
    // teacher on the class.
    reconcileResponseAccess.mockRejectedValue(new Error('couch unreachable'))
    const summary = await reconcileAll(GROUP)
    expect(summary.responses).toEqual({ failed: 'couch unreachable' })
    expect(reconcileClassAccess).toHaveBeenCalled()
    expect(summary.classAccess).toMatchObject({ checked: 0 })
  })

  it('passes write:false straight through for a dry drift report', async () => {
    await reconcileAll(GROUP, { write: false })
    expect(optionsOf(reconcileGroup).write).toBe(false)
    expect(optionsOf(reconcileClassAccess).write).toBe(false)
  })
})

/**
 * Step 7, the subtraction: the wiring, not the rule (the rule is in `revoke-deactivated.spec.js`).
 * It must run LAST (it heals the eval log, placement log and `usage-log`, which no recompute
 * subtracts from) and still run when something above it fails.
 */
describe('step 7 — the subtraction runs, runs last, and is not skipped by a failure above it', () => {
  const orderOf = (fn) => fn.mock.invocationCallOrder[0]

  it('is called, with the SAME trust every other step was handed', async () => {
    const userTrust = { trusted: new Set(), blocked: new Set(['blocked-teacher']), stated: new Set(['blocked-teacher']) }
    readUserTrustSets.mockResolvedValue(userTrust)

    await reconcileAll(GROUP)

    expect(revokeDeactivatedAccess).toHaveBeenCalledTimes(1)
    // `toBe`: one object shared by the whole pass, so the subtraction cannot disagree with the
    // recomputes about who is deactivated even if a block lands mid-pass.
    expect(optionsOf(revokeDeactivatedAccess).userTrust).toBe(userTrust)
  })

  // THE ORDERING RULE. Every step above rebuilds a list from a rule that already excludes a
  // deactivated teacher, so none of them adds her back and a subtraction after them is stable. Run it
  // earlier and the recomputes would simply write her back on.
  it('runs AFTER every recompute, not before one', async () => {
    await reconcileAll(GROUP)
    for (const earlier of [
      reconcileGroup, reconcileResponseAccess, reconcileStudentLogAccess,
      reconcilePlacementLogAccess, reconcileClassAccess
    ]) {
      expect(orderOf(earlier)).toBeLessThan(orderOf(revokeDeactivatedAccess))
    }
  })

  it('still runs when a step above it throws', async () => {
    // The three families it exists for are precisely the ones nothing else can repair, so a failure
    // above it must not be what leaves a departed teacher on the eval log.
    reconcileClassAccess.mockRejectedValueOnce(new Error('couch unreachable'))
    const summary = await reconcileAll(GROUP)
    expect(summary.classAccess).toEqual({ failed: 'couch unreachable' })
    expect(revokeDeactivatedAccess).toHaveBeenCalled()
    expect(summary.revoked).toMatchObject({ scanned: 0 })
  })

  it('its own failure is isolated too, and does not lose the steps above it', async () => {
    revokeDeactivatedAccess.mockRejectedValueOnce(new Error('couch unreachable'))
    const summary = await reconcileAll(GROUP)
    expect(summary.revoked).toEqual({ failed: 'couch unreachable' })
    expect(summary.classAccess).toMatchObject({ checked: 0 })
  })

  it('passes write:false through, so a dry report writes nothing', async () => {
    await reconcileAll(GROUP, { write: false })
    expect(optionsOf(revokeDeactivatedAccess).write).toBe(false)
  })

  it('reports what it removed, INCLUDING the documents it emptied', async () => {
    // An emptied list is undeliverable and correct, and reporting it is what stops it reading as a
    // silent data loss the next time somebody counts.
    revokeDeactivatedAccess.mockResolvedValue({
      deactivatedTeachers: 2, scanned: 16, drifted: [], written: 16, emptied: 3, conflicts: 1
    })
    const summary = await reconcileAll(GROUP)
    expect(summary.revoked).toEqual({
      deactivatedTeachers: 2, scanned: 16, written: 16, emptied: 3, conflicts: 1
    })
  })

  // ADMIT CASE. Every assertion above passes against a pass that runs the subtraction on everything;
  // this is the one that fails if the gate stops working.
  it('is not run at all for a group with no roster data', async () => {
    isRosterActive.mockResolvedValue(false)
    await reconcileAll(GROUP)
    expect(revokeDeactivatedAccess).not.toHaveBeenCalled()
  })
})
