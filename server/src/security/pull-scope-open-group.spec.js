/**
 * An Open group downloads own records only: every pull door resolves through `resolvePullScope`, which must drop
 * any per-user location scope and the assignment (`accessUserIds`) axis for Open, and leave Closed untouched.
 */
const { resolvePullScope } = require('../../../shared/sync/resolve-pull-scope.js')
const { getPullSelector } = require('../../../shared/sync/pull-selector.js')

const USER = 'user-profile-1'
const SCHOOL = [{ level: 'region', value: 'r1' }, { level: 'school', value: 's1' }]
const adminScope = { syncScope: [{ path: SCHOOL, direction: 'both', collectedAt: true }], syncCreatedByMe: true, syncTrustState: 'trusted' }

function resolve (groupConfig, trustDoc = adminScope) {
  return resolvePullScope({
    userProfileId: USER,
    getTrustDoc: async () => trustDoc,
    getProfile: async () => null,
    getGroupConfig: async () => groupConfig
  })
}

function selectorOf (axes) {
  return getPullSelector({ ...axes, formInfos: [] }, 'client')
}

const hasAccessClause = (selector) => selector.$or.some(c => c.accessUserIds)

describe('pull scope in an Open group', () => {
  const open = { mode: 'improved', registrationMode: 'open', syncLevel: '2-way', defaultDirection: 'up' }
  const closed = { ...open, registrationMode: 'closed' }

  it('ignores an admin-set location scope', async () => {
    const axes = await resolve(open)
    expect(axes.deviceSyncLocations).toEqual([])
    expect(axes.collectedAtLocations).toEqual([])
    expect(axes.pullOwnRecordsOnly).toBe(true)
  })

  it('still delivers the user her own records and profile', async () => {
    const selector = selectorOf(await resolve(open))
    expect(selector.$or).toContainEqual({ createdBy: USER })
    expect(selector.$or).toContainEqual({ _id: USER })
  })

  it('drops the assigned-records axis', async () => {
    expect(hasAccessClause(selectorOf(await resolve(open)))).toBe(false)
  })

  it('leaves a Closed group with the admin scope and the assigned-records axis', async () => {
    const axes = await resolve(closed)
    expect(axes.deviceSyncLocations).toEqual([{ value: SCHOOL }])
    expect(axes.pullOwnRecordsOnly).toBe(false)
    expect(hasAccessClause(selectorOf({ ...axes, pullOwnRecordsOnly: true }))).toBe(true)
  })

  it('leaves an upload-only Open group without own records', async () => {
    const axes = await resolve({ ...open, syncLevel: '1-way' }, { syncTrustState: 'trusted', syncScope: [] })
    expect(selectorOf(axes).$or).not.toContainEqual({ createdBy: USER })
  })
})
