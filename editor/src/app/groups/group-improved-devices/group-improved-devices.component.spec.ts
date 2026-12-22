import { GroupImprovedDevicesComponent } from './group-improved-devices.component'

/**
 * Unassigned users load on first expand, not on page load, and carry the server's real total.
 * Constructed directly, not through TestBed.
 */
function makeComponent (): any {
  const calls = { devices: 0, unassigned: 0 }
  const groupDevicesService: any = {
    listImprovedDevices: async () => { calls.devices++; return [] },
    listUnassignedUsers: async () => {
      calls.unassigned++
      return { users: [{ userProfileId: 'p1', username: 'aisha' }], total: 120, limit: 50, truncated: true }
    }
  }
  const route: any = { snapshot: { params: { groupId: 'group-1' } } }
  const component: any = new GroupImprovedDevicesComponent(route, <any>{}, groupDevicesService,
    <any>{ handleError: () => {} }, <any>{})
  component.groupId = 'group-1'
  component.calls = calls
  return component
}

describe('GroupImprovedDevicesComponent — unassigned users load on demand', () => {

  it('page load reads devices only, with the unassigned section collapsed', async () => {
    const component = makeComponent()
    await component.load()
    expect(component.calls.devices).toBe(1)
    expect(component.calls.unassigned).toBe(0)
    expect(component.showUnassigned).toBe(false)
    expect(component.ready).toBe(true)
  })

  it('first expand loads them once, with the real total', async () => {
    const component = makeComponent()
    await component.load()
    await component.toggleUnassigned()
    expect(component.calls.unassigned).toBe(1)
    expect(component.unassignedUsers.length).toBe(1)
    expect(component.unassignedTotal).toBe(120)
    expect(component.unassignedTruncated).toBe(true)
    await component.toggleUnassigned()
    await component.toggleUnassigned()
    expect(component.calls.unassigned).toBe(1)
  })
})

describe('GroupImprovedDevicesComponent — status and scope say what a user sends and gets back', () => {
  const up = [{ path: [{ level: 'School', value: 's1' }], direction: 'up' }]
  const both = [{ path: [{ level: 'School', value: 's1' }], direction: 'both' }]

  it('a confirmed user with upload scope and own records gets own records back', () => {
    const component = makeComponent()
    expect(component.trustedLabel({ syncScope: up, syncCreatedByMe: true })).toBe('Confirmed — upload + download own records')
    expect(component.scopeSummary({ syncScope: up, syncCreatedByMe: true })).toBe('1 location · upload only · download own records')
  })

  it('a confirmed user with upload scope only sends records', () => {
    const component = makeComponent()
    expect(component.trustedLabel({ syncScope: up, syncCreatedByMe: false })).toBe('Confirmed — upload only')
    expect(component.scopeSummary({ syncScope: [], syncCreatedByMe: false })).toBe('Upload only')
  })

  it('a confirmed user with a download scope is two-way (admit case)', () => {
    const component = makeComponent()
    expect(component.trustedLabel({ syncScope: both, syncCreatedByMe: true })).toBe('Confirmed — upload + download by location')
    expect(component.scopeSummary({ syncScope: both, syncCreatedByMe: false })).toBe('1 location · upload + download by location')
  })

  it('in an open group a download scope is not used, so the user gets own records back', () => {
    const component = makeComponent()
    expect(component.trustedLabel({ syncScope: both, syncCreatedByMe: true, openGroup: true })).toBe('Confirmed — upload + download own records')
    expect(component.trustedLabel({ syncScope: both, syncCreatedByMe: false, openGroup: true })).toBe('Confirmed — upload only')
  })
})

describe('GroupImprovedDevicesComponent — status of a user who is not confirmed', () => {
  it('follows the registration mode of the group', () => {
    const component = makeComponent()
    expect(component.unconfirmedLabel({ openGroup: true })).toBe('Not confirmed — upload only')
    expect(component.unconfirmedLabel({ openGroup: false })).toBe('Not confirmed — no upload or download')
  })
})
