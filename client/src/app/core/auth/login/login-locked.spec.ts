/**
 * A locked user may not sign in on the tablet, online or offline; unlock goes through the server.
 * WARNING: import '../../../app.module' FIRST -- the `UserService` import cycle.
 */
import '../../../app.module'
import { LoginComponent } from './login.component'
import { AccountSigninComponent } from '../account-signin/account-signin.component'
import { lockedMessage } from './login-failure'
import { passwordMeetsRule } from '../password-rule'
import { UserService } from '../../../shared/_services/user.service'

function makeComponent(opts: { locked?: boolean, loginOk?: boolean, lockedLocally?: boolean }): any {
  const router: any = { navigate: jasmine.createSpy('navigate') }
  const userService: any = {
    login: async () => opts.loginOk !== false,
    logout: jasmine.createSpy('logout').and.callFake(async () => {}),
    lockLocalAccount: jasmine.createSpy('lockLocalAccount').and.callFake(async () => {}),
    isLockedLocally: async () => !!opts.lockedLocally,
    belongsToAnotherGroup: async () => false,
    doesUserExist: async () => true
  }
  const improvedCredentialService: any = {
    ensureCentralAccount: async () => ({ status: 'ok' }),
    isUserLocked: jasmine.createSpy('isUserLocked').and.callFake(async () => !!opts.locked),
    isForcedPasswordChange: async () => false,
    ensureCredential: async () => null,
    refusalDoor: async () => null,
    getPasswordRule: async () => ({ policy: '', recipe: '' }),
    syncServerPassword: async () => 'none'
  }
  const component: any = new LoginComponent(
    {} as any, router, userService, userService,
    { get: async () => null, set: async () => {} } as any,
    { getAppConfig: async () => ({}) } as any,
    improvedCredentialService
  )
  component.returnUrl = '/'
  component.improvedMode = true
  component.user = { username: 'asia', password: 'secret12' }
  return { component, router, userService, improvedCredentialService }
}

async function settle() {
  for (let i = 0; i < 20; i++) { await Promise.resolve() }
  await new Promise(r => setTimeout(r, 0))
}

describe('login -- a locked user (owner 2026-11-19)', () => {
  it('online: is signed out, her local password is scrambled, and she is told why', async () => {
    const { component, router, userService } = makeComponent({ locked: true })
    component.loginUser()
    await settle()
    expect(userService.lockLocalAccount).toHaveBeenCalledWith('asia')
    expect(userService.logout).toHaveBeenCalled()
    expect(router.navigate).not.toHaveBeenCalled()
    expect(component.errorMessage).toBe(lockedMessage())
  })

  it('a user who is not locked lands as before (the admit case)', async () => {
    const { component, router, userService, improvedCredentialService } = makeComponent({ locked: false })
    component.loginUser()
    await settle()
    expect(improvedCredentialService.isUserLocked).toHaveBeenCalledWith('asia')
    expect(userService.lockLocalAccount).not.toHaveBeenCalled()
    expect(userService.logout).not.toHaveBeenCalled()
    expect(router.navigate).toHaveBeenCalledWith(['/'])
  })

  it('offline: the local login fails and the screen says "locked", not "wrong password"', async () => {
    const { component, router } = makeComponent({ loginOk: false, lockedLocally: true })
    component.loginUser()
    await settle()
    expect(router.navigate).not.toHaveBeenCalled()
    expect(component.errorMessage).toBe(lockedMessage())
  })

  it('a wrong password on an account that is not locked still says "did not match" (admit)', async () => {
    const { component } = makeComponent({ loginOk: false, lockedLocally: false })
    component.loginUser()
    await settle()
    expect(component.errorMessage).not.toBe(lockedMessage())
    expect(component.errorMessage).toContain('did not match')
  })
})

describe('account sign-in -- a locked user (owner 2026-11-19)', () => {
  function makeSignin(res: any) {
    const router: any = { navigate: jasmine.createSpy('navigate') }
    const improvedCredentialService: any = { accountLogin: async () => res }
    const component: any = new AccountSigninComponent(
      {} as any, router, {} as any, {} as any, improvedCredentialService, {} as any
    )
    component.username = 'asia'
    component.password = 'central-pw'
    return { component, router }
  }

  it('the server refuses (423): the screen says "locked"', async () => {
    const { component, router } = makeSignin({ ok: false, locked: true })
    await component.signIn()
    expect(component.errorMessage).toBe(lockedMessage())
    expect(router.navigate).not.toHaveBeenCalled()
  })

  it('no answer from the server still says "could not reach" (admit)', async () => {
    const { component } = makeSignin({ ok: false })
    await component.signIn()
    expect(component.errorMessage).toContain('Could not reach the server')
  })
})

describe('login -- an existing password the rule refuses (owner 2026-12-14)', () => {
  function make(opts: { provision?: string, rule?: string, password?: string, serverAccount?: boolean }) {
    const router: any = { navigate: jasmine.createSpy('navigate') }
    const userService: any = {
      login: jasmine.createSpy('login').and.callFake(async () => true),
      logout: jasmine.createSpy('logout').and.callFake(async () => {}),
      changeUserPassword: jasmine.createSpy('changeUserPassword').and.callFake(async () => true),
      isLockedLocally: async () => false,
      belongsToAnotherGroup: async () => false,
      doesUserExist: async () => true
    }
    const improvedCredentialService: any = {
      ensureCentralAccount: jasmine.createSpy('ensureCentralAccount').and
        .callFake(async () => ({ status: opts.provision || 'ok' })),
      isUserLocked: async () => false,
      isForcedPasswordChange: async () => false,
      getPasswordRule: async () => ({ policy: opts.rule || '', recipe: 'Use 8 or more characters.' }),
      syncServerPassword: async () => 'none',
      pendingServerPassword: async () => null,
      rotateServerPassword: jasmine.createSpy('rotateServerPassword').and
        .callFake(async () => (opts.serverAccount ? 'rotated' : 'reset')),
      changeAccountPassword: jasmine.createSpy('changeAccountPassword').and
        .callFake(async () => (opts.serverAccount ? { ok: true } : { ok: false, invalid: true })),
      ensureCredential: async () => null,
      refusalDoor: async () => null
    }
    const component: any = new LoginComponent(
      {} as any, router, userService, userService,
      { get: async () => null, set: async () => {} } as any,
      { getAppConfig: async () => ({}) } as any,
      improvedCredentialService
    )
    component.returnUrl = '/'
    component.improvedMode = true
    component.user = { username: 'asia', password: opts.password || 'qwerty' }
    return { component, router, userService, improvedCredentialService }
  }

  it('online: the server refuses the account, so she must choose a new password before going on', async () => {
    const { component, router, userService } = make({ provision: 'weak' })
    component.loginUser()
    await settle()
    expect(component.weakPasswordMode).toBe(true)
    expect(userService.logout).toHaveBeenCalled()
    expect(router.navigate).not.toHaveBeenCalled()
  })

  it('offline: the known rule refuses her password, so she must choose a new one', async () => {
    const { component, router } = make({ provision: 'offline', rule: '.{8,}' })
    component.loginUser()
    await settle()
    expect(component.weakPasswordMode).toBe(true)
    expect(router.navigate).not.toHaveBeenCalled()
  })

  it('a password the rule accepts lands as before (admit)', async () => {
    const { component, router } = make({ provision: 'ok', rule: '.{8,}', password: 'longenough' })
    component.loginUser()
    await settle()
    expect(component.weakPasswordMode).toBeFalsy()
    expect(router.navigate).toHaveBeenCalledWith(['/'])
  })

  it('a new password that meets the rule replaces the old one and creates the server account', async () => {
    const { component, router, userService, improvedCredentialService } = make({ provision: 'weak', rule: '.{8,}' })
    component.loginUser()
    await settle()
    component.weakNewPassword = 'Better-pass1'
    component.weakConfirmPassword = 'Better-pass1'
    await component.submitWeakPasswordChange()
    expect(userService.changeUserPassword).toHaveBeenCalledWith({ username: 'asia', newPassword: 'Better-pass1' }, undefined)
    expect(userService.login).toHaveBeenCalledWith('asia', 'Better-pass1')
    expect(improvedCredentialService.ensureCentralAccount).toHaveBeenCalledWith('asia', 'Better-pass1')
    expect(router.navigate).toHaveBeenCalledWith(['/'])
  })

  it('her existing server account takes the new password too, checked against the old one', async () => {
    const { component, improvedCredentialService } = make({ provision: 'ok', rule: '.{8,}', serverAccount: true })
    component.loginUser()
    await settle()
    component.weakNewPassword = 'Better-pass1'
    component.weakConfirmPassword = 'Better-pass1'
    await component.submitWeakPasswordChange()
    expect(improvedCredentialService.rotateServerPassword).toHaveBeenCalledWith('asia', 'qwerty', 'Better-pass1')
    expect(improvedCredentialService.ensureCentralAccount).not.toHaveBeenCalledWith('asia', 'Better-pass1')
  })

  it('an admin reset still wins after the new password: she goes to the forced change, not home', async () => {
    const { component, router, improvedCredentialService } = make({ provision: 'weak', rule: '.{8,}' })
    component.loginUser()
    await settle()
    improvedCredentialService.isForcedPasswordChange = async () => true
    component.weakNewPassword = 'Better-pass1'
    component.weakConfirmPassword = 'Better-pass1'
    await component.submitWeakPasswordChange()
    expect(router.navigate).toHaveBeenCalledWith(['/account-signin'], { queryParams: { username: 'asia', forced: '1' } })
    expect(router.navigate).not.toHaveBeenCalledWith(['/'])
  })

  it('a new password the rule refuses is not saved', async () => {
    const { component, router, userService } = make({ provision: 'weak', rule: '.{8,}' })
    component.loginUser()
    await settle()
    component.weakNewPassword = 'short'
    component.weakConfirmPassword = 'short'
    await component.submitWeakPasswordChange()
    expect(userService.changeUserPassword).not.toHaveBeenCalled()
    expect(component.errorMessage).toContain('Use 8 or more characters.')
    expect(router.navigate).not.toHaveBeenCalled()
  })
})

describe('login -- the server password follows an offline change (owner 2026-12-15, B14)', () => {
  function make(opts: { rotate?: string, pending?: string | null, sync?: string }) {
    const order: string[] = []
    const router: any = { navigate: jasmine.createSpy('navigate') }
    const userService: any = {
      login: jasmine.createSpy('login').and.callFake(async () => true),
      logout: jasmine.createSpy('logout').and.callFake(async () => {}),
      changeUserPassword: jasmine.createSpy('changeUserPassword').and.callFake(async () => true),
      isLockedLocally: async () => false,
      belongsToAnotherGroup: async () => false,
      doesUserExist: async () => true
    }
    const improvedCredentialService: any = {
      ensureCentralAccount: jasmine.createSpy('ensureCentralAccount').and
        .callFake(async () => { order.push('ensureCentralAccount'); return { status: 'weak' } }),
      isUserLocked: async () => false,
      isForcedPasswordChange: async () => false,
      getPasswordRule: async () => ({ policy: '.{8,}', recipe: 'Use 8 or more characters.' }),
      pendingServerPassword: jasmine.createSpy('pendingServerPassword').and.callFake(async () => opts.pending || null),
      rotateServerPassword: jasmine.createSpy('rotateServerPassword').and.callFake(async () => opts.rotate || 'rotated'),
      syncServerPassword: jasmine.createSpy('syncServerPassword').and
        .callFake(async () => { order.push('syncServerPassword'); return opts.sync || 'none' }),
      ensureCredential: async () => null,
      refusalDoor: async () => null
    }
    const component: any = new LoginComponent(
      {} as any, router, userService, userService,
      { get: async () => null, set: async () => {} } as any,
      { getAppConfig: async () => ({}) } as any,
      improvedCredentialService
    )
    component.returnUrl = '/'
    component.improvedMode = true
    component.user = { username: 'asia', password: 'qwerty' }
    return { component, router, improvedCredentialService, order }
  }

  async function changeTo(component: any, password: string) {
    component.loginUser()
    await settle()
    component.weakNewPassword = password
    component.weakConfirmPassword = password
    await component.submitWeakPasswordChange()
  }

  it('the change goes to the server checked against her current server password', async () => {
    const { component, router, improvedCredentialService } = make({ rotate: 'rotated' })
    await changeTo(component, 'Better-pass1')
    expect(improvedCredentialService.rotateServerPassword).toHaveBeenCalledWith('asia', 'qwerty', 'Better-pass1')
    expect(router.navigate).toHaveBeenCalledWith(['/'])
  })

  it('offline: she still lands home (the old server password is kept by the service)', async () => {
    const { component, router, improvedCredentialService } = make({ rotate: 'kept' })
    await changeTo(component, 'Better-pass1')
    expect(improvedCredentialService.ensureCentralAccount).not.toHaveBeenCalledWith('asia', 'Better-pass1')
    expect(router.navigate).toHaveBeenCalledWith(['/'])
  })

  it('a second offline change still rotates from the ORIGINAL server password', async () => {
    const { component, improvedCredentialService } = make({ rotate: 'kept', pending: 'Qwerty12' })
    await changeTo(component, 'Better-pass1')
    expect(improvedCredentialService.pendingServerPassword).toHaveBeenCalledWith('asia', 'qwerty')
    expect(improvedCredentialService.rotateServerPassword).toHaveBeenCalledWith('asia', 'Qwerty12', 'Better-pass1')
  })

  it('no server account for the old password (reset or never made): the account is made with the new one', async () => {
    const { component, improvedCredentialService } = make({ rotate: 'reset' })
    await changeTo(component, 'Better-pass1')
    expect(improvedCredentialService.ensureCentralAccount).toHaveBeenCalledWith('asia', 'Better-pass1')
  })

  it('every login first settles a kept server password, before the account check', async () => {
    const { component, improvedCredentialService, order } = make({})
    component.loginUser()
    await settle()
    expect(improvedCredentialService.syncServerPassword).toHaveBeenCalledWith('asia', 'qwerty')
    expect(order.slice(0, 2)).toEqual(['syncServerPassword', 'ensureCentralAccount'])
  })

  it('a login whose server-password step fails still goes on', async () => {
    const { component, improvedCredentialService } = make({})
    improvedCredentialService.syncServerPassword = async () => { throw new Error('boom') }
    component.loginUser()
    await settle()
    expect(improvedCredentialService.ensureCentralAccount).toHaveBeenCalled()
  })
})

describe('the password rule, one check for every screen (owner 2026-12-15, gap 2)', () => {
  it('an empty rule takes any password', () => {
    expect(passwordMeetsRule('a', '')).toBe(true)
  })
  it('a password the rule matches passes (admit)', () => {
    expect(passwordMeetsRule('Better-pass1', '^.{8,}$')).toBe(true)
  })
  it('a password the rule does not match is refused', () => {
    expect(passwordMeetsRule('short', '^.{8,}$')).toBe(false)
  })
  it('a rule that is not a valid expression is checked as the default rule, as on the server', () => {
    expect(passwordMeetsRule('short', '([')).toBe(false)
    expect(passwordMeetsRule('Abcdef12', '([')).toBe(true)
  })
})

describe('account sign-in -- a password the rule refuses (owner 2026-12-15, gap 2)', () => {
  function makeSignin(password: string, rule = '^.{8,}$') {
    const router: any = { navigate: jasmine.createSpy('navigate') }
    const userService: any = {
      getUsernames: async () => [],
      belongsToAnotherGroup: async () => false,
      create: jasmine.createSpy('create').and.callFake(async () => true),
      adoptProfile: async () => {},
      login: jasmine.createSpy('login').and.callFake(async () => true)
    }
    const improvedCredentialService: any = {
      accountLogin: async () => ({ ok: true, profile: { _id: 'p1' } }),
      getPasswordRule: async () => ({ policy: rule, recipe: 'Use 8 or more characters.' }),
      changeAccountPassword: jasmine.createSpy('changeAccountPassword').and
        .callFake(async () => ({ ok: true, profile: { _id: 'p1' } })),
      clearForcedPasswordChange: async () => {}
    }
    const component: any = new AccountSigninComponent(
      {} as any, router, {} as any, userService, improvedCredentialService, { sync: async () => {} } as any
    )
    component.username = 'asia'
    component.password = password
    return { component, router, userService, improvedCredentialService }
  }

  it('a password the rule refuses: she must choose a new one, and nothing is made on the tablet', async () => {
    const { component, router, userService } = makeSignin('short')
    await component.signIn()
    expect(component.mustChange).toBe(true)
    expect(component.weakPassword).toBe(true)
    expect(userService.create).not.toHaveBeenCalled()
    expect(router.navigate).not.toHaveBeenCalled()
  })

  it('the new password replaces the old one on the server and makes the tablet account', async () => {
    const { component, router, userService, improvedCredentialService } = makeSignin('short')
    await component.signIn()
    component.newPassword = 'Better-pass1'
    component.confirmPassword = 'Better-pass1'
    await component.submitNewPassword()
    expect(improvedCredentialService.changeAccountPassword).toHaveBeenCalledWith('asia', 'short', 'Better-pass1')
    expect(userService.create.calls.mostRecent().args[0].password).toBe('Better-pass1')
    expect(router.navigate).toHaveBeenCalled()
  })

  it('the new password is checked against the live rule', async () => {
    const { component } = makeSignin('short')
    await component.signIn()
    component.newPassword = 'abc'
    component.confirmPassword = 'abc'
    expect(component.canSubmitNewPassword).toBe(false)
    component.newPassword = 'Better-pass1'
    component.confirmPassword = 'Better-pass1'
    expect(component.canSubmitNewPassword).toBe(true)
  })

  it('a password the rule takes signs in straight away (admit)', async () => {
    const { component, router, userService } = makeSignin('Long-enough-1')
    await component.signIn()
    expect(component.mustChange).toBe(false)
    expect(userService.create.calls.mostRecent().args[0].password).toBe('Long-enough-1')
    expect(router.navigate).toHaveBeenCalled()
  })

  it('no rule in force signs in straight away (admit)', async () => {
    const { component, router } = makeSignin('short', '')
    await component.signIn()
    expect(component.mustChange).toBe(false)
    expect(router.navigate).toHaveBeenCalled()
  })
})

describe('account sign-in -- the account has no profile on the server yet (owner 2026-12-15, fix A)', () => {
  function makeSignin(res: any, usernames: string[] = []) {
    const userService: any = {
      getUsernames: async () => usernames,
      belongsToAnotherGroup: async () => false,
      confirmPassword: async () => true,
      create: jasmine.createSpy('create').and.callFake(async () => true),
      adoptProfile: jasmine.createSpy('adoptProfile').and.callFake(async () => {}),
      rekeyProfile: jasmine.createSpy('rekeyProfile').and.callFake(async () => {}),
      login: async () => true
    }
    const improvedCredentialService: any = {
      accountLogin: async () => res,
      getPasswordRule: async () => ({ policy: '', recipe: '' }),
      clearForcedPasswordChange: async () => {}
    }
    const component: any = new AccountSigninComponent(
      {} as any, { navigate: () => {} } as any, {} as any, userService, improvedCredentialService, { sync: async () => {} } as any
    )
    component.username = 'asia'
    component.password = 'Long-enough-1'
    return { component, userService }
  }

  it('the new tablet account uses the profile id the server account points to', async () => {
    const { component, userService } = makeSignin({ ok: true, userProfileId: 'acc-profile-1' })
    await component.signIn()
    expect(userService.rekeyProfile).toHaveBeenCalledWith('asia', 'acc-profile-1')
    expect(userService.adoptProfile).not.toHaveBeenCalled()
  })

  it('a server profile is adopted as before, not re-keyed (admit)', async () => {
    const { component, userService } = makeSignin({ ok: true, userProfileId: 'p1', profile: { _id: 'p1', _rev: '1-a' } })
    await component.signIn()
    expect(userService.adoptProfile).toHaveBeenCalled()
    expect(userService.rekeyProfile).not.toHaveBeenCalled()
  })

  it('an account already on this tablet is left on its own profile', async () => {
    const { component, userService } = makeSignin({ ok: true, userProfileId: 'acc-profile-1' }, ['asia'])
    await component.signIn()
    expect(userService.rekeyProfile).not.toHaveBeenCalled()
  })
})

describe('UserService.rekeyProfile', () => {
  function makeService(userUUID: string) {
    const docs: any = { [userUUID]: { _id: userUUID, _rev: '1-x', form: { id: 'user-profile' }, items: [{ id: 'item1', inputs: [] }] } }
    const account: any = { _id: 'asia', userUUID, initialProfileComplete: false }
    const userDb: any = {
      get: async (id) => { if (!docs[id]) { throw new Error('missing') } return docs[id] },
      put: async (doc) => { docs[doc._id] = doc; return { ok: true } },
      db: { remove: async (doc) => { delete docs[doc._id] } }
    }
    const service: any = Object.create(UserService.prototype)
    service.getUserDatabase = async () => userDb
    service.getUserAccount = async () => account
    service.saveUserAccount = jasmine.createSpy('saveUserAccount').and.callFake(async (a) => a)
    return { service, docs, account }
  }

  it('moves the profile to the server id and points the account at it', async () => {
    const { service, docs, account } = makeService('local-1')
    await service.rekeyProfile('asia', 'acc-profile-1')
    expect(docs['acc-profile-1'].form.id).toBe('user-profile')
    expect(docs['acc-profile-1']._rev).toBeUndefined()
    expect(docs['local-1']).toBeUndefined()
    expect(account.userUUID).toBe('acc-profile-1')
    expect(account.initialProfileComplete).toBe(false)
    expect(service.saveUserAccount).toHaveBeenCalled()
  })

  it('does nothing when the ids already match', async () => {
    const { service, docs } = makeService('acc-profile-1')
    await service.rekeyProfile('asia', 'acc-profile-1')
    expect(docs['acc-profile-1']._rev).toBe('1-x')
    expect(service.saveUserAccount).not.toHaveBeenCalled()
  })
})

describe('UserService.refreshChangedDefaultUserDocs', () => {
  const NEW_MAP = 'function (doc) { emit(doc.form.id, true) }'
  const shipped = [[{ _id: '_design/tangy-form', views: { responsesUnLockedAndNotUploaded: { map: NEW_MAP } } }]]

  function makeService(stored: any) {
    const docs: any = stored ? { [stored._id]: stored } : {}
    const userDb: any = {
      get: async (id) => { if (!docs[id]) { throw { status: 404 } } return docs[id] },
      put: jasmine.createSpy('put').and.callFake(async (doc) => { docs[doc._id] = { ...doc, _rev: '2-y' }; return { ok: true } })
    }
    const service: any = Object.create(UserService.prototype)
    service.defaultUserDocs = shipped
    service.getUserDatabase = async () => userDb
    return { service, docs, userDb }
  }

  it('rewrites a design doc whose stored views differ from the app code', async () => {
    const { service, docs, userDb } = makeService({ _id: '_design/tangy-form', _rev: '1-x', views: { responsesUnLockedAndNotUploaded: { map: 'function (doc) { old }' } } })
    await service.refreshChangedDefaultUserDocs('qwerty12')
    expect(userDb.put).toHaveBeenCalledTimes(1)
    expect(userDb.put.calls.argsFor(0)[0]._rev).toBe('1-x')
    expect(docs['_design/tangy-form'].views.responsesUnLockedAndNotUploaded.map).toBe(NEW_MAP)
  })

  it('writes nothing when the stored views already match, so no view is rebuilt', async () => {
    const { service, userDb } = makeService({ _id: '_design/tangy-form', _rev: '1-x', views: { responsesUnLockedAndNotUploaded: { map: NEW_MAP } } })
    await service.refreshChangedDefaultUserDocs('qwerty12')
    expect(userDb.put).not.toHaveBeenCalled()
  })

  it('writes nothing when only the revision or the key order differs', async () => {
    const { service, userDb } = makeService({ views: { responsesUnLockedAndNotUploaded: { map: NEW_MAP } }, _rev: '4-q', _id: '_design/tangy-form' })
    service.defaultUserDocs = [[{ _id: '_design/tangy-form', _rev: '1-stale', views: { responsesUnLockedAndNotUploaded: { map: NEW_MAP } } }]]
    await service.refreshChangedDefaultUserDocs('qwerty12')
    expect(userDb.put).not.toHaveBeenCalled()
  })

  it('writes nothing when the stored doc only adds the database stamps', async () => {
    const { service, userDb } = makeService({ _id: '_design/tangy-form', _rev: '3-s', views: { responsesUnLockedAndNotUploaded: { map: NEW_MAP } }, tangerineModifiedOn: 1, lastModified: 1, deviceId: 'd1', buildId: 'b1', uploadDatetime: '' })
    await service.refreshChangedDefaultUserDocs('qwerty12')
    expect(userDb.put).not.toHaveBeenCalled()
  })

  it('installs a design doc the device does not have', async () => {
    const { service, docs } = makeService(null)
    await service.refreshChangedDefaultUserDocs('qwerty12')
    expect(docs['_design/tangy-form'].views.responsesUnLockedAndNotUploaded.map).toBe(NEW_MAP)
  })

  it('the update step writes nothing when the stored views already match', async () => {
    const { service, userDb } = makeService({ _id: '_design/tangy-form', _rev: '1-x', views: { responsesUnLockedAndNotUploaded: { map: NEW_MAP } } })
    await service.updateDefaultUserDocs('qwerty12')
    expect(userDb.put).not.toHaveBeenCalled()
  })

  it('the update step still rewrites a doc whose views differ', async () => {
    const { service, docs } = makeService({ _id: '_design/tangy-form', _rev: '1-x', views: { responsesUnLockedAndNotUploaded: { map: 'function (doc) { old }' } } })
    await service.updateDefaultUserDocs('qwerty12')
    expect(docs['_design/tangy-form'].views.responsesUnLockedAndNotUploaded.map).toBe(NEW_MAP)
  })

  it('runs at every login, and a failure there does not stop the login', async () => {
    const service: any = Object.create(UserService.prototype)
    service.doesUserExist = async () => true
    service.confirmPassword = async () => true
    service.belongsToAnotherGroup = async () => false
    service.appConfigService = { getAppConfig: async () => ({}) }
    service.getUserAccount = async () => ({ username: 'qwerty12' })
    service.setCurrentUser = async () => {}
    service.recordLoginDay = () => {}
    service.deviceService = { initialize: async () => {} }
    service.variableService = { set: async () => {} }
    service.getUserDatabase = async () => ({})
    service.getCurrentUser = () => 'qwerty12'
    service.getUserProfile = async () => ({ _id: 'p1' })
    service.getRoles = () => []
    service.userLoggedIn$ = { next: () => {} }
    service.refreshChangedDefaultUserDocs = jasmine.createSpy('refresh').and.returnValue(Promise.reject(new Error('disk')))

    expect(await service.login('qwerty12', 'pw')).toBe(true)
    expect(service.refreshChangedDefaultUserDocs).toHaveBeenCalledWith('qwerty12')
  })
})

/** The code typed at sign-in is either the group's entry code or a personal code. */
describe('LoginComponent, the code step at sign-in', () => {
  function makeCodeStep(precheck: string, entryVerdict = 'unconfirmed', claimVerdict = 'trusted') {
    const { component, router, improvedCredentialService: service } = makeComponent({})
    service.precheckEntryCode = jasmine.createSpy('precheckEntryCode').and.resolveTo(precheck)
    service.registerWithEntryCode = jasmine.createSpy('registerWithEntryCode').and.resolveTo(entryVerdict)
    service.registerWithClaim = jasmine.createSpy('registerWithClaim').and.resolveTo(claimVerdict)
    service.clearRefusal = jasmine.createSpy('clearRefusal').and.resolveTo(undefined)
    service.getRefusal = async () => ({ error: 'invalid_claim', attemptsRemaining: 4 })
    component.codeStepMode = true
    component.codeStepUsername = 'asia'
    component.codeStepThen = '/home'
    component.codeStepValue = ' GROUP1 '
    return { component, router, service }
  }

  it('sends the group entry code as an entry code and continues to the app', async () => {
    const { component, router, service } = makeCodeStep('accepted')
    await component.submitLoginCode()
    expect(service.registerWithEntryCode).toHaveBeenCalledWith('asia', 'GROUP1')
    expect(service.registerWithClaim).not.toHaveBeenCalled()
    expect(service.clearRefusal).toHaveBeenCalledWith('asia')
    expect(component.codeStepMode).toBe(false)
    expect(component.codeStepBusy).toBe(false)
    expect(router.navigate).toHaveBeenCalledWith(['/home'])
  })

  it('sends any other code as a personal code', async () => {
    const { component, router, service } = makeCodeStep('invalid')
    await component.submitLoginCode()
    expect(service.registerWithClaim).toHaveBeenCalledWith('asia', { claimCode: 'GROUP1' })
    expect(service.registerWithEntryCode).not.toHaveBeenCalled()
    expect(router.navigate).toHaveBeenCalledWith(['/home'])
  })

  it('stays on the step when neither kind of code is accepted', async () => {
    const { component, router } = makeCodeStep('invalid', 'rejected', 'rejected')
    await component.submitLoginCode()
    expect(component.codeStepMode).toBe(true)
    expect(component.codeStepMessage).toContain('4')
    expect(router.navigate).not.toHaveBeenCalled()
  })

  it('sends no code when the check cannot reach the server', async () => {
    const { component, router, service } = makeCodeStep('offline')
    await component.submitLoginCode()
    expect(service.registerWithEntryCode).not.toHaveBeenCalled()
    expect(service.registerWithClaim).not.toHaveBeenCalled()
    expect(component.codeStepMessage).toContain('No connection')
    expect(router.navigate).not.toHaveBeenCalled()
  })

  it('stays on the step when the entry code is refused at registration', async () => {
    const { component, router } = makeCodeStep('accepted', 'rejected')
    await component.submitLoginCode()
    expect(component.codeStepMode).toBe(true)
    expect(router.navigate).not.toHaveBeenCalled()
  })
})
