import { GroupUserSyncScopeComponent } from './group-user-sync-scope.component'

/**
 * The "Central tablet login account" card: Reset password must not consume the typed password,
 * and this screen carries no password rule of its own (the group policy decides).
 * Constructed directly, not through TestBed.
 */

function makeComponent (options: { createAccount?: (...args: any[]) => Promise<any> } = {}): any {
  const calls: any = { reset: [], create: [], userSync: [] }
  const errors: string[] = []
  const groupDevicesService: any = {
    getAccount: async () => ({ exists: true, username: 'teacher1', active: true, mustChangePassword: false }),
    createAccount: options.createAccount || (async (...args: any[]) => { calls.create.push(args) }),
    resetAccount: async (...args: any[]) => { calls.reset.push(args) },
    setAccountActive: async () => {},
    setUserSync: async (...args: any[]) => { calls.userSync.push(args) }
  }
  const route: any = { snapshot: { params: { groupId: 'group-1', responseId: 'profile-1' } } }
  const groupsService: any = {}
  const tangyFormService: any = {}
  const errorHandler: any = { handleError: (message: string) => errors.push(message) }
  const sanitizer: any = { bypassSecurityTrustHtml: (html: string) => html }
  const component: any = new GroupUserSyncScopeComponent(
    route, groupsService, groupDevicesService, tangyFormService, errorHandler, sanitizer, <any>{}
  )
  component.groupId = 'group-1'
  component.responseId = 'profile-1'
  component.accountExists = true
  component.draftAccountUsername = 'teacher1'
  component.calls = calls
  component.errors = errors
  // Every action asks first (owner 2026-11-20). The question goes through ask(), so a spec can
  // answer it without touching window.confirm.
  component.asked = []
  component.confirmAnswer = true
  component.ask = (question: string) => { component.asked.push(question); return component.confirmAnswer }
  return component
}

describe('GroupUserSyncScopeComponent — Reset password resets, it does not set', () => {

  it('sends NO password even when one is typed in the shared field', async () => {
    const component = makeComponent()
    component.draftAccountPassword = 'Qwerty12'

    await component.resetAccount()

    expect(component.calls.reset.length).toBe(1)
    const [groupId, userProfileId, password] = component.calls.reset[0]
    expect(groupId).toBe('group-1')
    expect(userProfileId).toBe('profile-1')
    expect(password).toBeUndefined()
  })

  it('sends no password when the field is empty either', async () => {
    const component = makeComponent()
    component.draftAccountPassword = ''

    await component.resetAccount()

    expect(component.calls.reset[0][2]).toBeUndefined()
  })

  it('empties the password field afterwards, so the next press cannot reuse it', async () => {
    const component = makeComponent()
    component.draftAccountPassword = 'Qwerty12'

    await component.resetAccount()

    expect(component.draftAccountPassword).toBe('')
  })
})

describe('GroupUserSyncScopeComponent — the password rule belongs to the group, not this screen', () => {

  it('sends a short password to the server instead of refusing it locally', async () => {
    const component = makeComponent()
    component.draftAccountPassword = 'ab1'

    await component.createAccount()

    expect(component.calls.create.length).toBe(1)
    expect(component.calls.create[0][3]).toBe('ab1')
  })

  it('reports the group policy when the server is the one that refuses', async () => {
    const component = makeComponent({
      createAccount: async () => { throw { status: 400, error: { error: 'password_policy' } } }
    })
    component.draftAccountPassword = 'qwerty'

    await component.createAccount()

    expect(component.errors.join(' ')).toContain('password policy')
  })

  it('refuses an empty password before asking or saving', async () => {
    const component = makeComponent()
    component.draftAccountPassword = '  '

    await component.createAccount()

    expect(component.calls.create.length).toBe(0)
    expect(component.asked.length).toBe(0)
    expect(component.errors.join(' ')).toContain('Enter a password')
  })

  it('still refuses locally when there is no username, which is not a policy question', async () => {
    const component = makeComponent()
    component.draftAccountUsername = '   '
    component.draftAccountPassword = 'Qwerty12'

    await component.createAccount()

    expect(component.calls.create.length).toBe(0)
    expect(component.errors.join(' ')).toContain('username')
  })

  it('still names a taken username rather than blaming the password', async () => {
    const component = makeComponent({
      createAccount: async () => { throw { status: 409, error: { error: 'username_taken' } } }
    })
    component.draftAccountPassword = 'Qwerty12'

    await component.createAccount()

    expect(component.errors.join(' ')).toContain('already used')
  })
})

/**
 * A scope entry names one place: complete means childless, never a path depth.
 * The fixture is deliberately ragged (`d2` holds a school directly, `d1` holds a ward first).
 */
function makeScopeComponent (): any {
  const component = makeComponent()
  component.selectedListId = 'list-1'
  component.levels = ['Region', 'District', 'Ward', 'School']
  component.flatByList = {
    'list-1': [
      { id: 'r1', level: 'Region', label: 'North', parent: 'root' },
      { id: 'd1', level: 'District', label: 'Kaskazini A', parent: 'r1' },
      { id: 'w1', level: 'Ward', label: 'Kijito', parent: 'd1' },
      { id: 's1', level: 'School', label: 'Kijito Primary', parent: 'w1' },
      // Ragged: a district holding a school with no ward in between.
      { id: 'd2', level: 'District', label: 'Kaskazini B', parent: 'r1' },
      { id: 's3', level: 'School', label: 'Solo Primary', parent: 'd2' }
    ]
  }
  return component
}

describe('GroupUserSyncScopeComponent — a scope entry names one place', () => {

  it('is incomplete while the chosen node still has places under it', () => {
    const component = makeScopeComponent()
    component.selection = ['r1', 'd1']

    expect(component.selectionIsComplete).toBe(false)
  })

  it('is complete once the chosen node has nothing under it', () => {
    const component = makeScopeComponent()
    component.selection = ['r1', 'd1', 'w1', 's1']

    expect(component.selectionIsComplete).toBe(true)
  })

  it('accepts a branch that ends above the deepest level, which a depth rule would reject', () => {
    const component = makeScopeComponent()
    component.selection = ['r1', 'd2', 's3']

    expect(component.selectionIsComplete).toBe(true)
    expect(component.selection.length).toBeLessThan(component.levels.length)
  })

  it('refuses to add a district, naming what is missing', () => {
    const component = makeScopeComponent()
    component.selection = ['r1', 'd1']

    component.addEntry()

    expect(component.entries.length).toBe(0)
    expect(component.errors.join(' ')).toContain('Choose a location')
  })

  it('adds the school, and records no sub-location flag with it', () => {
    const component = makeScopeComponent()
    component.selection = ['r1', 'd1', 'w1', 's1']

    component.addEntry()

    expect(component.entries.length).toBe(1)
    expect(component.entries[0].path.map((n: any) => n.value)).toEqual(['r1', 'd1', 'w1', 's1'])
    expect('subtree' in component.entries[0]).toBe(false)
  })
})

/**
 * Saving must not pin syncCreatedByMe: absent means "follow the group posture", so send the toggle
 * only when the admin moved it (and always send it then; the admit case matters as much).
 */
describe('GroupUserSyncScopeComponent — the own-records toggle is sent only when touched', () => {

  it('sends undefined when the admin changed a location and never touched the toggle', async () => {
    const component = makeScopeComponent()
    component.entries = [{ locationListId: 'list-1', path: [{ level: 'School', value: 's1' }], direction: 'up' }]
    // Loaded from the server as the resolved answer. Loading is not touching.
    component.syncCreatedByMe = true

    await component.save()

    expect(component.calls.userSync.length).toBe(1)
    expect(component.calls.userSync[0][3]).toBeUndefined()
  })

  it('sends undefined even when the resolved value is false', async () => {
    const component = makeScopeComponent()
    component.syncCreatedByMe = false

    await component.save()

    expect(component.calls.userSync[0][3]).toBeUndefined()
  })

  // --- ADMIT CASES. The toggle has to still work. ---

  it('sends true once the admin has actually moved the toggle on', async () => {
    const component = makeScopeComponent()
    component.syncCreatedByMe = true
    component.syncCreatedByMeTouched = true

    await component.save()

    expect(component.calls.userSync[0][3]).toBe(true)
  })

  it('sends false once the admin has actually moved the toggle off', async () => {
    const component = makeScopeComponent()
    component.syncCreatedByMe = false
    component.syncCreatedByMeTouched = true

    await component.save()

    expect(component.calls.userSync[0][3]).toBe(false)
  })

  it('still sends the scope itself either way', async () => {
    const component = makeScopeComponent()
    component.entries = [{ locationListId: 'list-1', path: [{ level: 'School', value: 's1' }], direction: 'up' }]

    await component.save()

    const [groupId, userProfileId, entries] = component.calls.userSync[0]
    expect(groupId).toBe('group-1')
    expect(userProfileId).toBe('profile-1')
    expect(entries.length).toBe(1)
  })
})

/**
 * Owner 2026-11-19: a personal registration QR always works once. A second tablet is reached with the
 * central login ("Already have an account? Sign in on this device"), so the screen no longer offers a
 * reusable QR. A QR minted reusable before this keeps working until it is re-minted or revoked.
 */
describe('GroupUserSyncScopeComponent — a personal QR is always minted one-time', () => {
  it('mints with reusable = false even if an old reusable choice is still set', async () => {
    const component = makeComponent()
    const mints: any[] = []
    component.groupDevicesService.mintPersonalToken = async (...args: any[]) => { mints.push(args); return { token: 't', reusable: false } }
    component.renderPersonalQr = () => {}
    component.draftTokenReusable = true

    await component.mintPersonalToken()

    expect(mints.length).toBe(1)
    expect(mints[0][2]).toBe(false)
  })
})

/**
 * Owner 2026-11-20: every action on this screen asks before it runs, and a "no" sends nothing.
 */
describe('GroupUserSyncScopeComponent — every action asks first', () => {
  const trustCalls = (component: any) => {
    const calls: any[] = []
    component.groupDevicesService.setUserTrust = async (...args: any[]) => { calls.push(args) }
    component.tangyFormService.getResponse = async () => null
    return calls
  }

  it('asks before enabling downloads, and a no sends nothing', async () => {
    const component = makeComponent()
    const calls = trustCalls(component)
    component.trustState = 'unconfirmed'
    component.confirmAnswer = false

    await component.setTrust('trusted')

    expect(component.asked[0]).toContain("Are you sure you want to confirm this user and make them a trusted account? Trusted accounts can download data, as shown below.")
    expect(component.asked[0]).toContain("download only their own records, never other people's.")
    expect(calls.length).toBe(0)
    expect(component.trustState).toBe('unconfirmed')
  })

  it('ADMIT: a yes confirms the user', async () => {
    const component = makeComponent()
    const calls = trustCalls(component)
    component.trustState = 'unconfirmed'

    await component.setTrust('trusted')

    expect(calls.length).toBe(1)
    expect(calls[0][2]).toBe('trusted')
  })

  it('ADMIT: a confirm sends the scope this page lists, so the store holds what the approver saw', async () => {
    const component = makeComponent()
    const calls = trustCalls(component)
    component.trustState = 'unconfirmed'
    component.entries = [{ path: [{ level: 'school', value: 's1', label: 'School 1' }], direction: 'both' }]

    await component.setTrust('trusted')

    expect(component.asked[0]).toContain('School 1')
    expect(calls[0][4]).toEqual(component.entries)
  })

  it('an unlock asks the unlock question and sends no scope, so the stored one stands', async () => {
    const component = makeComponent()
    const calls = trustCalls(component)
    component.trustState = 'locked'
    component.entries = [{ path: [{ level: 'school', value: 's1' }], direction: 'both' }]

    await component.setTrust('trusted')

    expect(component.asked[0]).toBe('Are you sure you want to unlock this person on all devices?')
    expect(calls[0][4]).toBeUndefined()
  })

  it('asks the open-group question before revoking in an open group', async () => {
    const component = makeComponent()
    trustCalls(component)
    component.trustState = 'trusted'
    component.openGroup = true
    component.confirmAnswer = false

    await component.setTrust('unconfirmed')

    expect(component.asked[0]).toContain('they can upload again if they use "Sign in on this device"')
  })

  it('asks before revoking two-way sync', async () => {
    const component = makeComponent()
    const calls = trustCalls(component)
    component.trustState = 'trusted'
    component.confirmAnswer = false

    await component.setTrust('unconfirmed')

    expect(component.asked[0]).toBe('Are you sure you want to revoke this user? Nothing uploads or downloads until you confirm them again. Their records stay on the tablet.')
    expect(calls.length).toBe(0)
  })

  it('asks before minting a first QR, and before replacing one says the old one stops working', async () => {
    const component = makeComponent()
    const mints: any[] = []
    component.groupDevicesService.mintPersonalToken = async (...args: any[]) => { mints.push(args); return { token: 't', reusable: false } }
    component.renderPersonalQr = () => {}
    component.confirmAnswer = false

    component.personalToken = ''
    await component.mintPersonalToken()
    component.personalToken = 'old'
    await component.mintPersonalToken()

    expect(component.asked[0]).toContain('create a new personal QR code')
    expect(component.asked[1]).toBe("If you re-mint the QR code, the previous code for this user will no longer work. Are you sure you want to continue?")
    expect(mints.length).toBe(0)
  })

  it('asks before revoking the QR', async () => {
    const component = makeComponent()
    const revokes: any[] = []
    component.groupDevicesService.revokePersonalToken = async (...args: any[]) => { revokes.push(args) }
    component.confirmAnswer = false

    await component.revokePersonalToken()

    expect(component.asked.length).toBe(1)
    expect(revokes.length).toBe(0)
  })

  it('asks before updating the tablet login, and a no sends nothing', async () => {
    const component = makeComponent()
    component.draftAccountPassword = 'Qwerty12'
    component.confirmAnswer = false

    await component.createAccount()

    expect(component.asked.length).toBe(1)
    expect(component.calls.create.length).toBe(0)
  })

  it('asks before a password reset, naming when it happens', async () => {
    const component = makeComponent()
    component.confirmAnswer = false

    await component.resetAccount()

    expect(component.asked[0]).toBe('Are you sure you want to ask the user to reset their password? They will do this the next time they log in.')
    expect(component.calls.reset.length).toBe(0)
  })
})

describe('GroupUserSyncScopeComponent — the question is an in-app popup, not window.confirm', () => {
  it('ask() puts the question to the shared popup and returns its answer', async () => {
    const seen: string[] = []
    const appDialog: any = { confirm: async (q: string) => { seen.push(q); return false } }
    spyOn(window, 'confirm').and.returnValue(true)
    const component: any = new GroupUserSyncScopeComponent(<any>{}, <any>{}, <any>{}, <any>{}, <any>{}, <any>{}, appDialog)
    expect(await component.ask('Lock this user?')).toBe(false)
    expect(seen).toEqual(['Lock this user?'])
    expect(window.confirm).not.toHaveBeenCalled()
  })
})

describe('GroupUserSyncScopeComponent — stored scope in an open group', () => {

  it('shows the stored locations and marks the group open', () => {
    const component = makeComponent()
    const entry = { path: [{ level: 'school', value: 'school2' }] }
    component.applyUserSync({ syncScope: [entry], syncCreatedByMe: true, openGroup: true })
    expect(component.entries).toEqual([entry])
    expect(component.openGroup).toBe(true)
  })

  it('a closed group is not marked open', () => {
    const component = makeComponent()
    component.applyUserSync({ syncScope: [], syncCreatedByMe: false, openGroup: false })
    expect(component.openGroup).toBe(false)
    expect(component.syncCreatedByMe).toBe(false)
  })
})

describe('GroupUserSyncScopeComponent — confirmed status says what the user sends and gets back', () => {
  it('says two-way only when a location downloads', () => {
    const component = makeComponent()
    component.entries = [{ path: [], direction: 'both' }]
    expect(component.trustedLabel()).toBe('Confirmed — upload + download by location')
  })

  it('says sends records and gets own records back for an upload-only scope with own records on', () => {
    const component = makeComponent()
    component.entries = [{ path: [], direction: 'up' }]
    component.syncCreatedByMe = true
    expect(component.trustedLabel()).toBe('Confirmed — upload + download own records')
  })

  it('says sends records only when own records is off', () => {
    const component = makeComponent()
    component.entries = [{ path: [], direction: 'up' }]
    component.syncCreatedByMe = false
    expect(component.trustedLabel()).toBe('Confirmed — upload only')
  })

  it('in an open group a download scope is not used, so the user gets own records back', () => {
    const component = makeComponent()
    component.applyUserSync({ syncScope: [{ path: [], direction: 'both' }], syncCreatedByMe: true, openGroup: true })
    expect(component.trustedLabel()).toBe('Confirmed — upload + download own records')
    component.syncCreatedByMe = false
    expect(component.trustedLabel()).toBe('Confirmed — upload only')
  })
})

describe('GroupUserSyncScopeComponent — status of a user who is not confirmed', () => {
  it('follows the registration mode of the group', () => {
    const component = makeComponent()
    component.applyUserSync({ syncScope: [], syncCreatedByMe: true, openGroup: true })
    expect(component.unconfirmedLabel()).toBe('Not confirmed — upload only')
    component.applyUserSync({ syncScope: [], syncCreatedByMe: true, openGroup: false })
    expect(component.unconfirmedLabel()).toBe('Not confirmed — no upload or download')
  })
})
