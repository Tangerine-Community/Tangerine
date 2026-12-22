/**
 * The username-collision panel at login: both exits (merge into the existing account, rename this device's identity).
 * Import '../../../app.module' FIRST -- the `UserService` import cycle.
 */
import '../../../app.module'
import { LoginComponent } from './login.component'

function makeComponent(opts: any = {}): any {
  const router: any = { navigate: jasmine.createSpy('navigate') }
  const userService: any = {
    doesUserExist: jasmine.createSpy('doesUserExist').and.callFake(
      async (name: string) => (opts.takenLocally || []).indexOf(name) !== -1),
    // The panel asks `isUsernameTaken`, which folds case: the alias it offers has to be free by the
    // same reckoning the SERVER uses, or the rename lands on a name the account store already holds.
    isUsernameTaken: jasmine.createSpy('isUsernameTaken').and.callFake(
      async (name: string) => (opts.takenLocally || []).map((n: string) => n.toLowerCase())
        .indexOf(String(name || '').trim().toLowerCase()) !== -1),
    renameUsername: jasmine.createSpy('renameUsername').and.callFake(async () => {
      if (opts.renameThrows) { throw new Error('local db locked') }
    }),
    getUsernames: async () => []
  }
  const improvedCredentialService: any = {
    usernameAvailable: jasmine.createSpy('usernameAvailable').and.callFake(
      async (name: string) => ({ available: (opts.takenCentrally || []).indexOf(name) === -1, hasAccount: false })),
    // One verdict per call, in order; then 'ok'. A list lets a test lose the race once, then win.
    // A lost race leaves the name taken on the server, as the real write does.
    ensureCentralAccount: jasmine.createSpy('ensureCentralAccount').and.callFake(async (name: string) => {
      const status = (opts.provision || []).shift() || 'ok'
      if (status === 'collision') { (opts.takenCentrally = opts.takenCentrally || []).push(name) }
      return { status }
    }),
    // Finding 121: every rename now goes through the credential service, which renames the account.
    renameLocalUser: (from: string, to: string) => userService.renameUsername(from, to),
    aliasRoots: Object.assign({}, opts.aliasRoots || {}),
    aliasRoot: async (name: string) => improvedCredentialService.aliasRoots[name] || name,
    renameToAlias: jasmine.createSpy('renameToAlias').and.callFake(async (from: string, to: string, root: string) => {
      await userService.renameUsername(from, to)
      improvedCredentialService.aliasRoots[to] = root
    })
  }
  const component: any = new LoginComponent(
    {} as any, router, userService, userService,
    { get: async () => null, set: async () => {} } as any,
    { getAppConfig: async () => ({}) } as any,
    improvedCredentialService
  )
  component.returnUrl = '/'
  return component
}

describe('login username collision -- the panel', () => {
  it('opens with the typed credentials held and a free alias suggested', async () => {
    const c = makeComponent({ takenLocally: ['990001_01'] })

    await c.handleUsernameCollision('990001', 'MyOwnPass1')

    expect(c.collisionMode).toBe(true)
    expect(c.collisionUsername).toBe('990001')
    expect(c.suggestedName).toMatch(/^990001_[1-9][0-9]$/)
    expect(c.errorMessage).toBe('')
  })

  it('skips a suggestion that is taken on this device or CENTRALLY', async () => {
    // The device cannot see other devices' names; only the server can. A suggestion that passes the
    // local check and then collides again would send the teacher round the same loop.
    const all: string[] = []
    for (let n = 10; n <= 98; n++) { all.push(`990001_${n}`) }
    const c = makeComponent({ takenLocally: all.slice(0, 40), takenCentrally: all.slice(40) })

    await c.handleUsernameCollision('990001', 'MyOwnPass1')

    expect(c.suggestedName).toBe('990001_99')
  })

  it('never stacks a suffix: a device already renamed to an alias is offered root_NN again', async () => {
    // T3 in the device test accepted zzc121_01, lost it, and was then offered zzc121_01_01.
    const c = makeComponent({ aliasRoots: { '990001_47': '990001' } })

    await c.handleUsernameCollision('990001_47', 'MyOwnPass1')

    expect(c.suggestedName).toMatch(/^990001_[1-9][0-9]$/)
  })

  it('sends "this was me" to sign in to the EXISTING account, renaming nothing', async () => {
    const c = makeComponent()
    await c.handleUsernameCollision('990001', 'MyOwnPass1')

    c.collisionSignIn()

    expect(c.router.navigate).toHaveBeenCalledWith(['/account-signin'], { queryParams: { username: '990001' } })
    expect(c.userService.renameUsername).not.toHaveBeenCalled()
    expect(c.collisionMode).toBe(false)
  })

  it('renames the device user and re-provisions the central account UNDER THE NEW NAME', async () => {
    // The whole point of the rename exit. Provisioning under the old name would recreate the
    // collision; not provisioning at all leaves the device with no central login (finding 58).
    const c = makeComponent()
    await c.handleUsernameCollision('990001', 'MyOwnPass1')

    const alias = c.suggestedName
    await c.collisionRename()

    expect(c.improvedCredentialService.renameToAlias).toHaveBeenCalledWith('990001', alias, '990001')
    expect(c.improvedCredentialService.ensureCentralAccount).toHaveBeenCalledWith(alias, 'MyOwnPass1')
    expect(c.collisionMode).toBe(false)
    expect(c.router.navigate).toHaveBeenCalledWith(['/'])
  })

  it('does not keep the typed password after a successful rename', async () => {
    const c = makeComponent()
    await c.handleUsernameCollision('990001', 'MyOwnPass1')

    await c.collisionRename()

    expect(c.collisionPassword).toBe('')
  })

  it('refuses an edited alias that is taken on this device, and keeps the panel open', async () => {
    const c = makeComponent({ takenLocally: ['taken'] })
    await c.handleUsernameCollision('990001', 'MyOwnPass1')
    c.suggestedName = 'taken'

    await c.collisionRename()

    expect(c.userService.renameUsername).not.toHaveBeenCalled()
    expect(c.collisionMode).toBe(true)
    expect(c.errorMessage).not.toBe('')
    // Released, or the teacher's next attempt does nothing at all.
    expect(c.collisionBusy).toBe(false)
  })

  it('refuses an alias the SERVER already holds, renames nothing, and offers another', async () => {
    // Device test #4: T3 typed zzc121, which the server held, and the panel accepted it.
    const c = makeComponent({ takenCentrally: ['990001'] })
    await c.handleUsernameCollision('990001', 'MyOwnPass1')
    c.suggestedName = '990001'

    await c.collisionRename()

    expect(c.userService.renameUsername).not.toHaveBeenCalled()
    expect(c.collisionMode).toBe(true)
    expect(c.errorMessage).not.toBe('')
    expect(c.suggestedName).toMatch(/^990001_[1-9][0-9]$/)
    expect(c.collisionBusy).toBe(false)
  })

  it('stays on the panel with a fresh suggestion when another tablet took the alias first', async () => {
    // Device test #3: T2 and T3 both accepted zzc121_01; the account went to T2 and T3 was sent home
    // with a name no account answers to. The account write is the only check two tablets cannot
    // both pass, so its `collision` must be honoured.
    const c = makeComponent({ provision: ['collision'] })
    await c.handleUsernameCollision('990001', 'MyOwnPass1')
    const lost = c.suggestedName

    await c.collisionRename()

    expect(c.collisionMode).toBe(true)
    expect(c.router.navigate).not.toHaveBeenCalled()
    expect(c.errorMessage).not.toBe('')
    expect(c.collisionUsername).toBe(lost)
    expect(c.suggestedName).toMatch(/^990001_[1-9][0-9]$/)
    expect(c.suggestedName).not.toBe(lost)
    expect(c.collisionBusy).toBe(false)

    // ADMIT: the second try wins and lands, renamed from the lost alias, root unchanged.
    const second = c.suggestedName
    await c.collisionRename()
    expect(c.improvedCredentialService.renameToAlias).toHaveBeenCalledWith(lost, second, '990001')
    expect(c.router.navigate).toHaveBeenCalledWith(['/'])
  })

  it('keeps the panel open and stays usable when the rename itself fails', async () => {
    const c = makeComponent({ renameThrows: true })
    await c.handleUsernameCollision('990001', 'MyOwnPass1')

    await c.collisionRename()

    expect(c.collisionMode).toBe(true)
    expect(c.errorMessage).not.toBe('')
    expect(c.collisionBusy).toBe(false)
    expect(c.improvedCredentialService.ensureCentralAccount).not.toHaveBeenCalled()
  })

  it('ignores an empty alias rather than renaming to nothing', async () => {
    const c = makeComponent()
    await c.handleUsernameCollision('990001', 'MyOwnPass1')
    c.suggestedName = '   '

    await c.collisionRename()

    expect(c.userService.renameUsername).not.toHaveBeenCalled()
    expect(c.collisionMode).toBe(true)
  })

  it('ignores a second submit while the first is still running', async () => {
    const c = makeComponent()
    await c.handleUsernameCollision('990001', 'MyOwnPass1')
    c.collisionBusy = true

    await c.collisionRename()

    expect(c.userService.renameUsername).not.toHaveBeenCalled()
  })
})

// Finding 121 (b): a teacher who registered with a personal code is never asked "was that you?". The code
// proved who she is, so somebody else holds the name; the server says so with `claimed`.
describe('login username collision -- a profile claimed with a personal code', () => {
  it('opens in rename-only mode', async () => {
    const c = makeComponent()
    await c.handleUsernameCollision('990001', 'MyOwnPass1', true)
    expect(c.collisionMode).toBe(true)
    expect(c.collisionClaimed).toBe(true)
  })

  it('refuses the sign-in-to-merge exit even if it is reached', async () => {
    const c = makeComponent()
    await c.handleUsernameCollision('990001', 'MyOwnPass1', true)
    c.collisionSignIn()
    expect(c.router.navigate).not.toHaveBeenCalled()
    expect(c.collisionMode).toBe(true)
  })

  it('ADMIT: a collision with no claim still offers both exits', async () => {
    const c = makeComponent()
    await c.handleUsernameCollision('990001', 'MyOwnPass1')
    expect(c.collisionClaimed).toBe(false)
    c.collisionSignIn()
    expect(c.router.navigate).toHaveBeenCalled()
  })
})
