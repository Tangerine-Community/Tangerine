import { GroupService } from './group.service'

/**
 * "Apply these settings to every user": the reset runs only when the admin asked (it forces a full re-download)
 * and after the group document is written. Uses a bare GroupService instance (the full one opens PouchDB).
 */
const clearAllUserSyncSettings = jest.fn(async (groupId?: string) => 0)
jest.mock('../../../routes/device-credential-issue.js', () => ({
  clearAllUserSyncSettings: (groupId: string) => clearAllUserSyncSettings(groupId)
}))

const GROUP: any = { _id: 'group-a', config: { improvedSync: { mode: 'improved', syncLevel: '1-way' } } }

function service(): any {
  const order: Array<string> = []
  const s = Object.create(GroupService.prototype) as any
  s.groupsDb = {
    get: async () => GROUP,
    put: async () => { order.push('put') }
  }
  // The app-config mapping has its own tests; here it only has to record that it ran, so a missing
  // file on this machine cannot decide the outcome.
  s.applyImprovedSyncToAppConfig = async () => { order.push('app-config') }
  s.__order = order
  return s
}

beforeEach(() => {
  clearAllUserSyncSettings.mockClear()
  clearAllUserSyncSettings.mockImplementation(async () => 0)
})

describe('GroupService.updateSyncSettings — applying group settings to every user', () => {
  it('does NOT reset per-user settings on an ordinary save', async () => {
    const s = service()

    await s.updateSyncSettings(GROUP._id, GROUP.config.improvedSync)

    expect(clearAllUserSyncSettings).not.toHaveBeenCalled()
  })

  it('does not reset on anything short of an explicit true', async () => {
    const s = service()

    await s.updateSyncSettings(GROUP._id, GROUP.config.improvedSync, false)
    await s.updateSyncSettings(GROUP._id, GROUP.config.improvedSync, undefined)

    expect(clearAllUserSyncSettings).not.toHaveBeenCalled()
  })

  it('ADMIT CASE: resets this group when asked', async () => {
    const s = service()

    await s.updateSyncSettings(GROUP._id, GROUP.config.improvedSync, true)

    expect(clearAllUserSyncSettings).toHaveBeenCalledTimes(1)
    expect(clearAllUserSyncSettings).toHaveBeenCalledWith('group-a')
  })

  it('writes the group FIRST, so users fall back on the new settings and not the old', async () => {
    const s = service()
    clearAllUserSyncSettings.mockImplementation(async () => { s.__order.push('reset'); return 0 })

    await s.updateSyncSettings(GROUP._id, GROUP.config.improvedSync, true)

    // And the reset goes LAST. It is the only step that throws, so everything else must already have
    // happened -- otherwise a conflicted reset leaves the group saved but app-config.json stale on the
    // previous posture.
    expect(s.__order).toEqual(['put', 'app-config', 'reset'])
  })

  it('surfaces a failed reset instead of reporting success', async () => {
    // An admin who ticked the box and saw "saved" must not be left believing a reset happened. The
    // operation is idempotent, so the recovery is to save again.
    const s = service()
    clearAllUserSyncSettings.mockImplementation(async () => { throw new Error('conflict') })

    await expect(s.updateSyncSettings(GROUP._id, GROUP.config.improvedSync, true)).rejects.toThrow('conflict')
    // ...and the group itself was still saved and mirrored, so a retry is the only outstanding work.
    expect(s.__order).toEqual(['put', 'app-config'])
  })
})
