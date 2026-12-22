import { GroupService } from './group.service'

/**
 * Saving Sync Setup bakes the improved-sync settings into app-config.json, the tablet's offline answer to "open or closed"
 * (a closed group must not bake `open`; As-is must be left untouched). `fs-extra` is an in-memory file.
 */
const files = new Map<string, string>()
jest.mock('fs-extra', () => ({
  pathExists: async (p: string) => files.has(p),
  readFile: async (p: string) => files.get(p),
  writeFile: async (p: string, data: string) => { files.set(p, data) }
}))

const GROUP_ID = 'group-a'
const PATH = `/tangerine/groups/${GROUP_ID}/client/app-config.json`
const BAKED = { groupId: GROUP_ID, homeUrl: 'case-management', uploadToken: 'tok', registrationMode: 'open' }

const service = (): any => Object.create(GroupService.prototype)
const bake = async (improvedSync?: any) => {
  const config: any = improvedSync === undefined ? {} : { improvedSync }
  await service().applyImprovedSyncToAppConfig({ _id: GROUP_ID, config })
  return JSON.parse(files.get(PATH))
}

beforeEach(() => {
  files.clear()
  files.set(PATH, JSON.stringify(BAKED))
})

describe('GroupService.applyImprovedSyncToAppConfig — the offline copy of the group settings', () => {

  it('bakes a closed group as closed, over a stale open', async () => {
    const out = await bake({ mode: 'improved', registrationMode: 'closed' })
    expect(out.registrationMode).toBe('closed')
    expect(out.syncCompatibilityMode).toBe('improved')
  })

  it('ADMIT: bakes an open group as open', async () => {
    const out = await bake({ mode: 'improved', registrationMode: 'open' })
    expect(out.registrationMode).toBe('open')
  })

  it('bakes a group with no registration mode as closed, never open', async () => {
    const out = await bake({ mode: 'improved' })
    expect(out.registrationMode).toBe('closed')
  })

  it('bakes an unknown registration mode as closed', async () => {
    const out = await bake({ mode: 'improved', registrationMode: 'wide-open' })
    expect(out.registrationMode).toBe('closed')
  })

  it('bakes legacy (As-is) sync mode with the registration toggle it was saved with', async () => {
    const out = await bake({ mode: 'legacy', registrationMode: 'open' })
    expect(out.syncCompatibilityMode).toBe('legacy')
    expect(out.registrationMode).toBe('open')
  })

  it('leaves the app-config untouched for a group with no improved-sync settings', async () => {
    const before = files.get(PATH)
    await service().applyImprovedSyncToAppConfig({ _id: GROUP_ID, config: {} })
    expect(files.get(PATH)).toBe(before)
  })

  it('never writes the entry code into the app-config the tablet downloads', async () => {
    const out = await bake({ mode: 'improved', registrationMode: 'closed', entryCode: 'SECRET42', reusableEntryCode: true })
    expect(JSON.stringify(out)).not.toContain('SECRET42')
    expect(out.entryCode).toBeUndefined()
  })

  it('keeps the keys it does not own', async () => {
    const out = await bake({ mode: 'improved', registrationMode: 'closed' })
    expect(out.homeUrl).toBe('case-management')
    expect(out.uploadToken).toBe('tok')
    expect(out.groupId).toBe(GROUP_ID)
  })

  it('does nothing when the group has no app-config.json yet', async () => {
    files.clear()
    await expect(service().applyImprovedSyncToAppConfig({ _id: GROUP_ID, config: { improvedSync: { mode: 'improved' } } })).resolves.toBeUndefined()
    expect(files.has(PATH)).toBe(false)
  })
})
