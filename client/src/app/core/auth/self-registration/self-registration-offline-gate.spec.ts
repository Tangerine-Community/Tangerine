/**
 * Offline with the lock on: neither `codeAcceptable` nor `register()` may let a code-less registration through.
 * Admit case: an open group has no code to check and must still register offline.
 * `import '../../../app.module'` FIRST: UserService import cycle.
 */
import '../../../app.module'
import { SelfRegistrationComponent } from './self-registration.component'

function makeComponent(options: {
  codeRequired?: boolean,
  precheck?: string,
  claimResolve?: any
} = {}): any {
  const router: any = { navigate: jasmine.createSpy('navigate') }
  const userService: any = {
    create: jasmine.createSpy('create').and.returnValue(Promise.resolve(true)),
    login: jasmine.createSpy('login').and.returnValue(Promise.resolve(true)),
    getUserAccount: async () => ({ userUUID: 'profile-1' }),
    getUserDatabase: async () => ({ get: async () => ({ _id: 'profile-1', items: [{ inputs: [] }] }), put: async () => ({ ok: true }) })
  }
  const improvedCredentialService: any = {
    precheckEntryCode: jasmine.createSpy('precheckEntryCode').and
      .returnValue(Promise.resolve(options.precheck || 'offline')),
    claimResolve: jasmine.createSpy('claimResolve').and
      .returnValue(Promise.resolve(options.claimResolve || null)),
    registerWithEntryCode: jasmine.createSpy('registerWithEntryCode').and.returnValue(Promise.resolve('offline'))
  }
  const syncingService: any = { push: async () => true, sync: async () => true }
  const component: any = new SelfRegistrationComponent(
    router, userService, {} as any, {} as any,
    improvedCredentialService, syncingService,
    { getAppConfig: async () => ({}) } as any
  )
  component.config = {}
  component.codeRequired = options.codeRequired !== false
  component.requiresLocation = false
  component.username = 'fatma'
  component.password = 'secret1'
  component.confirmPassword = 'secret1'
  component.securityAnswer = '1990'
  return component
}

describe('self-registration — the offline gate', () => {

  describe('codeAcceptable', () => {
    it('REFUSES to advance offline when the lock is on, however sure she is of the code', async () => {
      const component = makeComponent({ codeRequired: true, precheck: 'offline' })
      component.entryCode = '0777171130'
      component.precheckState = 'offline'

      // Nothing has verified that value. Next only checks again, and stays while the server is unreachable.
      expect(component.codeStepAction).toBe('check_again')
      await component.next()
      expect(component.step).toBe(1)
    })

    // ADMIT: an open group registers offline through "I don't have a code".
    it('still advances offline when no code is required and I don\'t have a code is picked', () => {
      const component = makeComponent({ codeRequired: false })
      component.settingsKnown = true
      component.noCode = true
      component.entryCode = ''
      component.precheckState = 'offline'

      expect(component.codeAcceptable).toBe(true)
    })

    it('an empty code box stops Next on an open group too', async () => {
      const component = makeComponent({ codeRequired: false })
      component.entryCode = ''
      component.precheckState = 'idle'

      expect(component.codeAcceptable).toBe(false)
      await component.next()
      expect(component.step).toBe(1)
    })

    // ADMIT: the ordinary online path must not be collateral damage.
    it('advances when the server accepted the code', () => {
      const component = makeComponent({ codeRequired: true })
      component.entryCode = 'SUNRISE24'
      component.precheckState = 'accepted'

      expect(component.codeAcceptable).toBe(true)
    })
  })

  describe('register()', () => {
    it('creates NOTHING when the lock is on and the precheck could not reach the server', async () => {
      const component = makeComponent({ codeRequired: true, precheck: 'offline' })
      component.entryCode = '0777171130'

      await component.register()

      // The account and its profile are what later collide on her phone number. Not created, no
      // collision — this is the whole fix.
      expect(component.userService.create).not.toHaveBeenCalled()
      expect(component.finishOutcome).toBe('needs_connection')
      expect(component.step).toBe(6)
    })

    // ADMIT: an open group offline must still complete, or offline-first onboarding is dead.
    it('still registers offline when no code is required', async () => {
      const component = makeComponent({ codeRequired: false, precheck: 'offline' })
      component.noCode = true
      component.entryCode = ''

      await component.register()

      expect(component.userService.create).toHaveBeenCalled()
      expect(component.finishOutcome).toBe('offline')
    })

    it('a double tap on REGISTER registers once', async () => {
      const component = makeComponent({ codeRequired: false, precheck: 'offline' })
      component.noCode = true
      component.entryCode = ''

      await Promise.all([component.register(), component.register()])

      expect(component.userService.create).toHaveBeenCalledTimes(1)
      expect(component.registering).toBe(false)
    })

    // The slow-tablet incident: the screen still held its default `codeRequired = false` when she
    // tapped "I don't have a code" on a code-only group. The server's `code_required` is the answer.
    it('creates NOTHING when the server says a code is required, whatever this screen believed', async () => {
      const component = makeComponent({ codeRequired: false, precheck: 'code_required' })
      component.noCode = true
      component.entryCode = ''

      await component.register()

      expect(component.userService.create).not.toHaveBeenCalled()
      expect(component.finishOutcome).toBe('rejected')
    })

    it('creates NOTHING when the server no longer accepts the code typed on the Access screen', async () => {
      // The admin rotated the group code between the Access screen and Register.
      const component = makeComponent({ codeRequired: false, precheck: 'invalid' })
      component.entryCode = 'OLDCODE'

      await component.register()

      expect(component.userService.create).not.toHaveBeenCalled()
      expect(component.finishOutcome).toBe('rejected')
      expect(component.codeRequired).toBe(true)
    })

    // ADMIT: a valid group code on a locked group still registers.
    it('still registers when the server accepts the group code', async () => {
      const component = makeComponent({ codeRequired: true, precheck: 'accepted' })
      component.entryCode = 'SUNRISE24'

      await component.register()

      expect(component.userService.create).toHaveBeenCalled()
    })

    // ADMIT: an open group online still registers code-less.
    it('still registers code-less online when the server says pending', async () => {
      const component = makeComponent({ codeRequired: false, precheck: 'pending' })
      component.noCode = true
      component.entryCode = ''

      await component.register()

      expect(component.userService.create).toHaveBeenCalled()
    })
  })

  describe('a typed code is only ever checked online', () => {
    it('an open group with a code typed offline creates NOTHING at Register', async () => {
      const component = makeComponent({ codeRequired: false, precheck: 'offline' })
      component.entryCode = 'SUNRISE24'

      await component.register()

      expect(component.userService.create).not.toHaveBeenCalled()
      expect(component.finishOutcome).toBe('needs_connection')
    })

    it('a code checked while offline turns Next into Check again, open group too', () => {
      const component = makeComponent({ codeRequired: false })
      component.entryCode = 'SUNRISE24'
      component.precheckState = 'offline'

      expect(component.codeStepAction).toBe('check_again')
      expect(component.codeAcceptable).toBe(true)
    })

    it('Check again that is still offline stays on the code step', async () => {
      const component = makeComponent({ codeRequired: false, precheck: 'offline' })
      component.entryCode = 'SUNRISE24'
      component.precheckState = 'offline'

      await component.next()

      expect(component.improvedCredentialService.precheckEntryCode).toHaveBeenCalledWith('SUNRISE24')
      expect(component.step).toBe(1)
    })

    it('ADMIT: Check again that the server accepts moves on', async () => {
      const component = makeComponent({ codeRequired: true, precheck: 'accepted' })
      component.entryCode = 'SUNRISE24'
      component.precheckState = 'offline'

      await component.next()

      expect(component.precheckState).toBe('accepted')
      expect(component.step).toBe(2)
    })

    it('next() itself refuses a code the server rejected, whatever the button shows', async () => {
      const component = makeComponent({ codeRequired: false })
      component.entryCode = 'WRONG'
      component.precheckState = 'invalid'

      await component.next()

      expect(component.step).toBe(1)
    })
  })

  describe('"I don\'t have a code"', () => {
    it('is not offered, and does nothing, before the group settings have loaded', () => {
      const component = makeComponent({ codeRequired: false })
      component.settingsKnown = false

      expect(component.noCodeOffered).toBe(false)
      component.setNoCode(true)
      expect(component.noCode).toBe(false)
      expect(component.step).toBe(1)
    })

    it('is not offered on a group that requires a code', () => {
      const component = makeComponent({ codeRequired: true })
      component.settingsKnown = true

      expect(component.noCodeOffered).toBe(false)
    })

    // ADMIT: once the settings say open, the link works as before.
    it('is offered, and moves on, once the settings say no code is required', () => {
      const component = makeComponent({ codeRequired: false })
      component.settingsKnown = true

      expect(component.noCodeOffered).toBe(true)
      component.setNoCode(true)
      expect(component.noCode).toBe(true)
    })
  })

  describe('"I don\'t have a code" switch', () => {
    function openGroup(): any {
      const component = makeComponent({ codeRequired: false })
      component.settingsKnown = true
      return component
    }

    it('switched on: clears the code, stays on the code step, and Next moves on', async () => {
      const component = openGroup()
      component.entryCode = 'WRONGX9'
      component.precheckState = 'invalid'

      component.setNoCode(true)

      expect(component.noCode).toBe(true)
      expect(component.entryCode).toBe('')
      expect(component.precheckState).toBe('idle')
      expect(component.step).toBe(1)
      expect(component.codeStepAction).toBe('next')
      await component.next()
      expect(component.step).toBe(2)
    })

    it('switched off again: Next is blocked until a code is accepted', () => {
      const component = openGroup()
      component.setNoCode(true)

      component.setNoCode(false)

      expect(component.noCode).toBe(false)
      expect(component.codeStepAction).toBe('blocked')
      expect(component.codeAcceptable).toBe(false)
    })

    it('switched on while offline with a typed code: Next moves on code-less, as the link did', () => {
      const component = openGroup()
      component.entryCode = 'CLAUDETEST2'
      component.precheckState = 'offline'
      expect(component.codeStepAction).toBe('check_again')

      component.setNoCode(true)

      expect(component.codeStepAction).toBe('next')
    })

    it('a code check that comes back after the switch is on is ignored', async () => {
      const component = openGroup()
      let answer: (v: string) => void
      component.improvedCredentialService.precheckEntryCode.and.returnValue(new Promise(r => { answer = r }))
      component.entryCode = 'WRONGX9'
      const check = component.runPrecheck()
      await Promise.resolve()
      await Promise.resolve()

      component.setNoCode(true)
      answer('invalid')
      await check

      expect(component.precheckState).toBe('idle')
      expect(component.codeStepAction).toBe('next')
    })

    it('a claim match that comes back after the switch is on is ignored', async () => {
      const component = openGroup()
      let answer: (v: any) => void
      component.improvedCredentialService.claimResolve.and.returnValue(new Promise(r => { answer = r }))
      component.entryCode = '0777171130'
      const check = component.runPrecheck()

      component.setNoCode(true)
      answer({ result: 'consumed' })
      await check

      expect(component.claimError).toBeFalsy()
      expect(component.codeStepAction).toBe('next')
    })

    it('a code check for a code the user has since changed is ignored', async () => {
      const component = openGroup()
      let answer: (v: string) => void
      component.improvedCredentialService.precheckEntryCode.and.returnValue(new Promise(r => { answer = r }))
      component.entryCode = 'WRONGX9'
      const check = component.runPrecheck()
      await Promise.resolve()
      await Promise.resolve()

      component.entryCode = 'CLAUDETEST2'
      answer('invalid')
      await check

      expect(component.precheckState).not.toBe('invalid')
      expect(component.noCode).toBe(false)
    })

    it('a claim match for a code the user has since changed is ignored', async () => {
      const component = openGroup()
      let answer: (v: any) => void
      component.improvedCredentialService.claimResolve.and.returnValue(new Promise(r => { answer = r }))
      component.entryCode = '0777171130'
      const check = component.runPrecheck()

      component.entryCode = 'CLAUDETEST2'
      answer({ result: 'consumed' })
      await check

      expect(component.claimError).toBeFalsy()
      expect(component.precheckState).not.toBe('invalid')
    })

    it('a scanned QR claim that comes back after the switch is on is ignored', async () => {
      const component = openGroup()
      let answer: (v: any) => void
      component.improvedCredentialService.claimResolve.and.returnValue(new Promise(r => { answer = r }))
      const scan = component.attemptClaimByToken('tok-1')

      component.setNoCode(true)
      answer({ result: 'ok', userProfileId: 'profile-9', profile: { _id: 'profile-9' } })
      await scan

      expect(component.claimMode).toBe(false)
      expect(component.noCodeOn).toBe(true)
      expect(component.precheckState).toBe('idle')
      expect(component.codeStepAction).toBe('next')
    })

    it('a typed claim code is recognized: claim mode, no switch, and Next moves on', async () => {
      const component = openGroup()
      component.improvedCredentialService.claimResolve.and.returnValue(Promise.resolve({
        result: 'ok', userProfileId: 'profile-9', profile: { _id: 'profile-9' }, displayName: 'Zawadi'
      }))
      component.entryCode = 'CLM1215Z'

      await component.runPrecheck()

      expect(component.claimMode).toBe(true)
      expect(component.claimCode).toBe('CLM1215Z')
      expect(component.claimedProfileId).toBe('profile-9')
      expect(component.precheckState).toBe('accepted')
      expect(component.noCodeOffered).toBe(false)
      expect(component.codeStepAction).toBe('next')
      expect(component.improvedCredentialService.precheckEntryCode).not.toHaveBeenCalled()
    })

    it('counts as off once the group turns out to need a code, so the code box comes back', () => {
      const component = openGroup()
      component.setNoCode(true)
      expect(component.noCodeOn).toBe(true)

      component.codeRequired = true

      expect(component.noCodeOn).toBe(false)
    })

    it('does nothing on a group that requires a code', () => {
      const component = makeComponent({ codeRequired: true })
      component.settingsKnown = true

      component.setNoCode(true)

      expect(component.noCode).toBe(false)
      expect(component.codeStepAction).toBe('blocked')
    })
  })

  describe('an ambiguous claim', () => {
    it('is reported as itself, not retried as an entry code', async () => {
      const component = makeComponent({ claimResolve: { result: 'ambiguous' } })
      component.entryCode = '0777171130'

      await component.runPrecheck()

      // Today the verdict is discarded (`claimError = ''`) and her phone is re-tried as an entry
      // code, so she is told her code is not recognised — the wrong problem and the wrong door.
      expect(component.claimError).toBeTruthy()
      expect(component.precheckState).toBe('invalid')
      expect(component.improvedCredentialService.precheckEntryCode).not.toHaveBeenCalled()
    })
  })
})

/**
 * The server decides before the tablet writes anything identifying: no identified `user-profile` is written or
 * pushed until the server has issued a credential (a dying wizard would leave an ambiguous claim value).
 * Admit cases: any server verdict (including `unconfirmed`) still writes and pushes; an open group offline still writes.
 */
describe('self-registration — nothing identifying is written before the server answers', () => {

  function makeOrdered(calls: Array<string>, options: {
    verdict?: string, issueThrows?: boolean, precheck?: string, codeRequired?: boolean
  } = {}): any {
    const router: any = { navigate: jasmine.createSpy('navigate') }
    const userService: any = {
      create: jasmine.createSpy('create').and.callFake(async () => { calls.push('create'); return true }),
      login: jasmine.createSpy('login').and.callFake(async () => { calls.push('login'); return true }),
      getUserAccount: async () => ({ userUUID: 'profile-1' }),
      getUserDatabase: async () => ({
        get: async () => ({ _id: 'profile-1', items: [{ inputs: [] }] }),
        put: async (doc: any) => { calls.push('put'); return { ok: true } },
        destroy: async () => { calls.push('destroy'); return { ok: true } }
      }),
      closeLocalAccount: jasmine.createSpy('closeLocalAccount').and.returnValue(Promise.resolve()),
      logout: jasmine.createSpy('logout').and.returnValue(Promise.resolve())
    }
    const improvedCredentialService: any = {
      precheckEntryCode: async () => options.precheck || 'accepted',
      claimResolve: async () => null,
      registerWithEntryCode: jasmine.createSpy('registerWithEntryCode').and.callFake(async () => {
        calls.push('issue')
        if (options.issueThrows) { throw new Error('network died mid-issue') }
        return options.verdict || 'unconfirmed'
      })
    }
    const syncingService: any = {
      push: async () => { calls.push('push'); return true },
      sync: async () => true
    }
    const component: any = new SelfRegistrationComponent(
      router, userService, {} as any, {} as any,
      improvedCredentialService, syncingService,
      { getAppConfig: async () => ({}) } as any
    )
    component.config = {}
    component.codeRequired = options.codeRequired !== false
    component.claimMode = false
    component.noCode = false
    component.requiresLocation = false
    component.entryCode = 'LETMEIN'
    component.username = 'fatma'
    component.password = 'secret1'
    component.confirmPassword = 'secret1'
    component.securityAnswer = '1990'
    component.beginFirstSync = () => { /* first sync is not what this asserts */ }
    return component
  }

  it('asks the server BEFORE it writes the identified profile', async () => {
    const calls: Array<string> = []
    const component = makeOrdered(calls)

    await component.register()

    expect(calls).toContain('issue')
    expect(calls).toContain('put')
    // Today this is put, push, issue — the write and the upload both precede the server's answer.
    expect(calls.indexOf('issue')).toBeLessThan(calls.indexOf('put'))
  })

  it('writes and pushes NOTHING when the issue call dies', async () => {
    const calls: Array<string> = []
    const component = makeOrdered(calls, { issueThrows: true })

    await component.register()

    // The server never agreed. A profile carrying her name must not be sitting in the upload queue
    // for a registration that did not happen.
    expect(calls).toContain('issue')
    expect(calls).not.toContain('put')
    expect(calls).not.toContain('push')
  })

  it('writes and pushes NOTHING when the server refuses the registration', async () => {
    const calls: Array<string> = []
    const component = makeOrdered(calls, { verdict: 'rejected' })

    await component.register()

    // A closed group refuses her upload anyway; a queued profile would only fail every sync.
    expect(calls).toContain('issue')
    expect(calls).not.toContain('put')
    expect(calls).not.toContain('push')
    expect(component.finishOutcome).toBe('pending')
  })

  it('ADMIT: a server that answers unconfirmed still gets the profile written and pushed', async () => {
    const calls: Array<string> = []
    const component = makeOrdered(calls, { verdict: 'unconfirmed' })

    await component.register()

    expect(calls).toContain('put')
    expect(calls).toContain('push')
    expect(component.finishOutcome).toBe('pending')
  })

  it('ADMIT: a trusted verdict still gets the profile written and pushed', async () => {
    const calls: Array<string> = []
    const component = makeOrdered(calls, { verdict: 'trusted' })

    await component.register()

    expect(calls).toContain('put')
    expect(calls).toContain('push')
    expect(component.finishOutcome).toBe('activated')
  })

  it('a typed code whose issue call gets no answer is refused, and the local account is undone', async () => {
    const calls: Array<string> = []
    const component = makeOrdered(calls, { verdict: 'offline' })

    await component.register()

    expect(component.finishOutcome).toBe('needs_connection')
    expect(component.userService.closeLocalAccount).toHaveBeenCalledWith('fatma', { remove: true })
    expect(component.userService.logout).toHaveBeenCalled()
    expect(calls).toContain('destroy')
    expect(calls).not.toContain('put')
    expect(calls).not.toContain('push')
  })

  it('ADMIT: a code-less registration whose issue call gets no answer keeps its local account', async () => {
    const calls: Array<string> = []
    const component = makeOrdered(calls, { codeRequired: false, precheck: 'pending', verdict: 'offline' })
    component.noCode = true
    component.entryCode = ''

    await component.register()

    expect(component.finishOutcome).toBe('offline')
    expect(component.userService.closeLocalAccount).not.toHaveBeenCalled()
    expect(calls).toContain('put')
  })

  it('ADMIT: an open group offline writes the profile without ever calling the server, code-less', async () => {
    const calls: Array<string> = []
    const component = makeOrdered(calls, { codeRequired: false, precheck: 'offline' })
    component.noCode = true
    component.entryCode = ''

    await component.register()

    expect(calls).not.toContain('issue')
    expect(calls).toContain('put')
    expect(component.finishOutcome).toBe('offline')
  })
})

/**
 * No network, no claim registration either: the claim path (Door B/C) must refuse offline, or the claim is never sent
 * and the server pins the user upload-only. `claimResolve` is the probe; it returns null only when unreachable.
 * Admit case: a reachable server registers exactly as before.
 */
describe('self-registration — the claim path needs a network too', () => {

  function makeClaim(options: { reachable?: boolean } = {}): any {
    const calls: Array<string> = []
    const component = makeComponent({
      claimResolve: options.reachable === false ? null : { ok: true, result: 'ok' }
    })
    component.claimMode = true
    component.claimCode = '0715657880'
    component.claimedProfile = { _id: 'roster-profile-1', form: { id: 'user-profile' } }
    component.userService.create = jasmine.createSpy('create').and.returnValue(Promise.resolve(true))
    component.userService.adoptProfile = jasmine.createSpy('adoptProfile').and.returnValue(Promise.resolve())
    component.improvedCredentialService.ensureCentralAccount =
      jasmine.createSpy('ensureCentralAccount').and.returnValue(Promise.resolve({ status: 'ok' }))
    component.improvedCredentialService.registerWithClaim =
      jasmine.createSpy('registerWithClaim').and.returnValue(Promise.resolve('trusted'))
    component.applyClaimProvision = async () => {}
    component.beginFirstSync = () => { calls.push('firstSync') }
    return component
  }

  it('creates NOTHING when the server cannot be reached', async () => {
    const component = makeClaim({ reachable: false })

    await component.register()

    // The local account and the adopted profile are what strand her: records collected against a
    // profile whose claim the server never saw, and a trust store about to be poisoned.
    expect(component.userService.create).not.toHaveBeenCalled()
    expect(component.userService.adoptProfile).not.toHaveBeenCalled()
    expect(component.improvedCredentialService.registerWithClaim).not.toHaveBeenCalled()
    expect(component.finishOutcome).toBe('needs_connection')
    expect(component.step).toBe(6)
  })

  it('ADMIT: a reachable server registers the claim exactly as before', async () => {
    const component = makeClaim({ reachable: true })

    await component.register()

    expect(component.userService.create).toHaveBeenCalled()
    expect(component.userService.adoptProfile).toHaveBeenCalled()
    expect(component.improvedCredentialService.registerWithClaim).toHaveBeenCalled()
    expect(component.finishOutcome).toBe('activated')
  })

  // The central login must come after the claim: before it, a plain issue for an already-trusted roster
  // profile is refused (`sign_in_required`) and no account row is written.
  it('asks for the central login only AFTER the claim has been accepted', async () => {
    const component = makeClaim({ reachable: true })
    const order: Array<string> = []
    component.improvedCredentialService.registerWithClaim =
      jasmine.createSpy('registerWithClaim').and.callFake(async () => { order.push('claim'); return 'trusted' })
    component.improvedCredentialService.ensureCentralAccount =
      jasmine.createSpy('ensureCentralAccount').and.callFake(async () => { order.push('central'); return { status: 'ok' } })
    component.beginFirstSync = () => { order.push('firstSync') }

    await component.register()

    expect(order).toEqual(['claim', 'central', 'firstSync'])
  })

  it('a rename the central login asks for lands before the first sync starts', async () => {
    const component = makeClaim({ reachable: true })
    let nameAtFirstSync = ''
    component.username = 'zawadi'
    component.applyClaimProvision = async () => { component.username = 'zawadi_01' }
    component.beginFirstSync = () => { nameAtFirstSync = component.username }

    await component.register()

    expect(nameAtFirstSync).toBe('zawadi_01')
  })

  it('a claim whose issue call gets no answer is refused, and the local account is undone', async () => {
    const component = makeClaim({ reachable: true })
    component.improvedCredentialService.registerWithClaim =
      jasmine.createSpy('registerWithClaim').and.returnValue(Promise.resolve('offline'))
    component.userService.closeLocalAccount = jasmine.createSpy('closeLocalAccount').and.returnValue(Promise.resolve())
    component.userService.logout = jasmine.createSpy('logout').and.returnValue(Promise.resolve())

    await component.register()

    expect(component.improvedCredentialService.ensureCentralAccount).not.toHaveBeenCalled()
    expect(component.userService.closeLocalAccount).toHaveBeenCalledWith('fatma', { remove: true })
    expect(component.finishOutcome).toBe('needs_connection')
  })
})

/**
 * Which answer the Access step trusts. The live `/registration/config` answer wins; when that call
 * fails, the group's baked app-config is the fallback, and a closed group must stay closed in it.
 * The link is the only way past the Access step without a code, so "no link" is the gate.
 */
describe('self-registration — the group settings the Access step trusts', () => {

  async function initWith(live: any, baked: any): Promise<any> {
    const improvedCredentialService: any = { getRegistrationConfig: async () => live, getPasswordRule: async () => ({ policy: '', recipe: '' }) }
    const appConfigService: any = {
      getAppConfig: async () => baked,
      getLocationList: async () => ({ locationsLevels: [] }),
      getFlatLocationList: async () => ({ locations: [] })
    }
    const component: any = new SelfRegistrationComponent(
      { navigate: () => {} } as any, {} as any, {} as any, {} as any,
      improvedCredentialService, {} as any, appConfigService
    )
    await component.ngOnInit()
    return component
  }

  const LIVE_CLOSED = { registrationMode: 'closed', codeRequired: true, defaultDirection: 'up' }
  const LIVE_OPEN = { registrationMode: 'open', codeRequired: false, defaultDirection: 'up' }

  it('offers no code-less link before the settings have loaded', () => {
    const component: any = new SelfRegistrationComponent(
      {} as any, {} as any, {} as any, {} as any, {} as any, {} as any, {} as any
    )
    expect(component.noCodeOffered).toBe(false)
  })

  it('settings call failed, group baked closed: no link, code required', async () => {
    const component = await initWith(null, { syncCompatibilityMode: 'improved', registrationMode: 'closed' })
    expect(component.codeRequired).toBe(true)
    expect(component.noCodeOffered).toBe(false)
  })

  it('settings call failed, improved group with no baked mode: treated as closed', async () => {
    const component = await initWith(null, { syncCompatibilityMode: 'improved' })
    expect(component.noCodeOffered).toBe(false)
  })

  it('ADMIT: settings call failed, group baked open: the link is offered', async () => {
    const component = await initWith(null, { syncCompatibilityMode: 'improved', registrationMode: 'open' })
    expect(component.codeRequired).toBe(false)
    expect(component.noCodeOffered).toBe(true)
  })

  it('the live answer wins over a stale baked open: closed live means no link', async () => {
    const component = await initWith(LIVE_CLOSED, { syncCompatibilityMode: 'improved', registrationMode: 'open' })
    expect(component.noCodeOffered).toBe(false)
  })

  it('ADMIT: the live answer wins over a stale baked closed: open live offers the link', async () => {
    const component = await initWith(LIVE_OPEN, { syncCompatibilityMode: 'improved', registrationMode: 'closed' })
    expect(component.noCodeOffered).toBe(true)
  })
})

describe('self-registration — the password step checks the rule the server enforces (owner 2026-12-14)', () => {
  it('a password the server rule refuses is flagged even when the group saved no rule', async () => {
    const component = makeComponent({ codeRequired: false })
    component.config = {}
    component.passwordRule = { policy: '(?=.*[!@#$%]).{8,}', recipe: 'Add a symbol.' }
    component.password = 'Qwerty12'
    expect(component.passwordPolicyError).toContain('Add a symbol.')
    component.password = 'Qwerty12!'
    expect(component.passwordPolicyError).toBe('')
  })

  it('ngOnInit takes the rule from the live registration config', async () => {
    const component = makeComponent({ codeRequired: false })
    component.improvedCredentialService.getRegistrationConfig = async () => ({ registrationMode: 'open', codeRequired: false, defaultDirection: 'up' })
    component.improvedCredentialService.getPasswordRule = async () => ({ policy: 'server-rule', recipe: 'r' })
    component.appConfigService = { getAppConfig: async () => ({}), getLocationList: async () => ({}), getFlatLocationList: async () => ({}) }
    await component.ngOnInit()
    expect(component.passwordRule).toEqual({ policy: 'server-rule', recipe: 'r' })
  })
})

describe('self-registration — the Password step cannot be skipped', () => {

  function atDetails(): any {
    const component = makeComponent({ codeRequired: false, precheck: 'offline' })
    component.noCode = true
    component.step = 2
    component.password = ''
    component.confirmPassword = ''
    component.securityAnswer = ''
    component.checkUsername = jasmine.createSpy('checkUsername').and
      .callFake(() => new Promise(resolve => setTimeout(resolve, 5)))
    return component
  }

  it('ADMIT: one tap on Next moves from details to the password', async () => {
    const component = atDetails()
    await component.next()
    expect(component.step).toBe(3)
    expect(component.advancing).toBe(false)
  })

  it('three taps on Next while the username is checked still stop at the password', async () => {
    const component = atDetails()
    await Promise.all([component.next(), component.next(), component.next()])
    expect(component.step).toBe(3)
    expect(component.checkUsername).toHaveBeenCalledTimes(1)
  })

  it('Next works again after a check that failed', async () => {
    const component = atDetails()
    component.checkUsername = async () => { throw new Error('db locked') }
    await component.next().catch(() => {})
    expect(component.advancing).toBe(false)
  })

  it('next() itself stays on the password step until both boxes and the answer are filled', async () => {
    const component = atDetails()
    component.step = 3
    await component.next()
    expect(component.step).toBe(3)

    component.password = 'secret1'
    component.confirmPassword = 'other'
    component.securityAnswer = '1990'
    await component.next()
    expect(component.step).toBe(3)

    component.confirmPassword = 'secret1'
    await component.next()
    expect(component.step).toBeGreaterThan(3)
  })

  it('next() itself stays on the password step when the group rule is not met', async () => {
    const component = makeComponent()
    component.step = 3
    component.passwordRule = { policy: '.{8,}', recipe: '' }
    await component.next()
    expect(component.step).toBe(3)
  })

  it('register() with no password creates NOTHING and goes back to the password step', async () => {
    for (const claimMode of [false, true]) {
      const component = atDetails()
      component.claimMode = claimMode
      component.step = 5
      await component.register()
      expect(component.userService.create).not.toHaveBeenCalled()
      expect(component.step).toBe(3)
      expect(component.registering).toBe(false)
    }
  })
})
