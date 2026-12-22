/**
 * Absent `syncCreatedByMe` is read differently by the two `getPullSelector` branches (own-records admits on
 * `!== false`, the default requires truthy). Pinned, not fixed: do not "tidy" either branch (aligning them would
 * stop old credentials pulling their own records); the manifest view must mirror both readings (`manifest-view-map.js`).
 */
const { getPullSelector } = require('../../../shared/sync/pull-selector.js')

const ME = 'user-me'

function baseDetails (extra) {
  return {
    createdByUserId: ME,
    deviceId: 'device-1',
    deviceSyncLocations: [],
    collectedAtLocations: [],
    formInfos: [{ id: 'obs', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: false } }],
    ...extra
  }
}

const hasClause = (selector, clause) => (selector.$or || [])
  .some(entry => JSON.stringify(entry) === JSON.stringify(clause))

const ownRecordsClauseFor = (branchDetails, flag) => {
  const extra = flag === 'absent' ? {} : { syncCreatedByMe: flag }
  return hasClause(getPullSelector(baseDetails({ ...branchDetails, ...extra }), 'client'), { createdBy: ME })
}

const OWN_BRANCH = { pullOwnRecordsOnly: true }
const DEFAULT_BRANCH = { pullOwnRecordsOnly: false }

describe('the own-records flag, per selector branch', () => {
  describe('own-records-only branch', () => {
    it('PULLS own records when the flag is absent — only an explicit false suppresses', () => {
      expect(ownRecordsClauseFor(OWN_BRANCH, 'absent')).toBe(true)
    })
    it('does not pull own records when the flag is explicitly false', () => {
      expect(ownRecordsClauseFor(OWN_BRANCH, false)).toBe(false)
    })
    it('pulls own records when the flag is explicitly true', () => {
      expect(ownRecordsClauseFor(OWN_BRANCH, true)).toBe(true)
    })
  })

  describe('default branch', () => {
    it('does NOT pull own records when the flag is absent — truthy is required here', () => {
      expect(ownRecordsClauseFor(DEFAULT_BRANCH, 'absent')).toBe(false)
    })
    it('does not pull own records when the flag is explicitly false', () => {
      expect(ownRecordsClauseFor(DEFAULT_BRANCH, false)).toBe(false)
    })
    // ASSERT THE ADMIT CASE. Every assertion above is satisfied by a branch that emits the clause
    // under no condition at all.
    it('pulls own records when the flag is explicitly true', () => {
      expect(ownRecordsClauseFor(DEFAULT_BRANCH, true)).toBe(true)
    })
  })

  it('the branches AGREE on both explicit values, and disagree only on absent', () => {
    expect({
      absent: { own: ownRecordsClauseFor(OWN_BRANCH, 'absent'), default: ownRecordsClauseFor(DEFAULT_BRANCH, 'absent') },
      explicitTrue: { own: ownRecordsClauseFor(OWN_BRANCH, true), default: ownRecordsClauseFor(DEFAULT_BRANCH, true) },
      explicitFalse: { own: ownRecordsClauseFor(OWN_BRANCH, false), default: ownRecordsClauseFor(DEFAULT_BRANCH, false) }
    }).toEqual({
      // The disagreement, stated out loud so it cannot be removed by accident.
      absent: { own: true, default: false },
      explicitTrue: { own: true, default: true },
      explicitFalse: { own: false, default: false }
    })
  })

  // The own profile is NOT gated by this flag in EITHER branch, whatever its value: it carries the
  // user's trust state and her sync scope, so a device cut off from it stops receiving every later
  // change to either, silently, with sync still reporting success.
  it('always delivers the own profile, in both branches, for every value of the flag', () => {
    for (const branch of [OWN_BRANCH, DEFAULT_BRANCH]) {
      for (const flag of ['absent', true, false]) {
        const extra = flag === 'absent' ? {} : { syncCreatedByMe: flag }
        const selector = getPullSelector(baseDetails({ ...branch, ...extra }), 'client')
        expect(hasClause(selector, { _id: ME })).toBe(true)
      }
    }
  })
})
