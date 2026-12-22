/**
 * Daily login: the first use of each calendar day asks for the password again (checked at app start,
 * on resume and when leaving a form; never mid-entry).
 * Import '../../app.module' first: the `UserService` import cycle.
 */
import '../../app.module'
import { UserService, localDay } from './user.service'
import { AppComponent } from '../../app.component'

const KEY = 'currentUserLoginDay'

describe('daily login -- the login day', () => {
  afterEach(() => { localStorage.removeItem(KEY); jasmine.clock().uninstall() })

  it('localDay is the LOCAL calendar date, YYYY-MM-DD', () => {
    expect(localDay(new Date(2026, 10, 19, 23, 59))).toBe('2026-11-19')
    expect(localDay(new Date(2026, 0, 2, 0, 1))).toBe('2026-01-02')
  })

  it('ADMIT: a login today is a session from today', () => {
    const s: any = Object.create(UserService.prototype)
    s.recordLoginDay()
    expect(s.isSessionFromAnotherDay()).toBe(false)
  })

  it('a login yesterday is a session from another day', () => {
    jasmine.clock().install()
    jasmine.clock().mockDate(new Date(2026, 10, 18, 22, 0))
    const s: any = Object.create(UserService.prototype)
    s.recordLoginDay()
    jasmine.clock().mockDate(new Date(2026, 10, 19, 7, 0))
    expect(s.isSessionFromAnotherDay()).toBe(true)
  })

  it('a session with no recorded day (an older build) counts as another day', () => {
    const s: any = Object.create(UserService.prototype)
    expect(s.isSessionFromAnotherDay()).toBe(true)
  })
})

describe('daily login -- app start', () => {
  const rig = (fromAnotherDay: boolean) => {
    const s: any = Object.create(UserService.prototype)
    s.appConfigService = { getAppConfig: async () => ({}) }
    s.isLoggedIn = () => true
    s.getCurrentUser = () => 'zawadi'
    s.isSessionFromAnotherDay = () => fromAnotherDay
    s.setCurrentUser = jasmine.createSpy('setCurrentUser').and.returnValue(Promise.resolve('zawadi'))
    s.logout = jasmine.createSpy('logout').and.returnValue(Promise.resolve())
    return s
  }

  it('ends a session from another day instead of restoring it', async () => {
    const s = rig(true)
    await s.initialize()
    expect(s.logout).toHaveBeenCalledWith(true)
    expect(s.setCurrentUser).not.toHaveBeenCalled()
  })

  it('ADMIT: restores a session from today', async () => {
    const s = rig(false)
    await s.initialize()
    expect(s.setCurrentUser).toHaveBeenCalledWith('zawadi')
    expect(s.logout).not.toHaveBeenCalled()
  })
})

describe('daily login -- back from the background, or leaving a form', () => {
  const rig = (opts: { url?: string, fromAnotherDay?: boolean, loggedIn?: boolean } = {}) => {
    const c: any = Object.create(AppComponent.prototype)
    c.currentUrl = opts.url || '/'
    c.isLoggedIn = opts.loggedIn !== false
    c.userService = {
      isSessionFromAnotherDay: () => opts.fromAnotherDay !== false,
      logout: jasmine.createSpy('logout').and.returnValue(Promise.resolve())
    }
    c.zone = { run: (fn: any) => fn() }
    c.router = { navigate: jasmine.createSpy('navigate') }
    return c
  }

  it('a new day sends her to the login screen', async () => {
    const c = rig()
    await c.checkDailyLogin()
    // The same logout as the Logout button (no skipReload), so nothing of the session stays behind.
    expect(c.userService.logout).toHaveBeenCalledWith()
    expect(c.router.navigate).toHaveBeenCalledWith(['/login'])
  })

  it('ADMIT: the same day leaves her where she is', async () => {
    const c = rig({ fromAnotherDay: false })
    await c.checkDailyLogin()
    expect(c.userService.logout).not.toHaveBeenCalled()
    expect(c.router.navigate).not.toHaveBeenCalled()
  })

  for (const url of ['/tangy-forms/new/form-1', '/class-form?formId=x', '/class-forms-player', '/case/event/form/c/e/f', '/manage-user-profile?returnUrl=%2Fredirect']) {
    it(`never interrupts data entry (${url})`, async () => {
      const c = rig({ url })
      await c.checkDailyLogin()
      expect(c.userService.logout).not.toHaveBeenCalled()
    })
  }

  for (const from of ['/class-form?formId=x', '/case/event/form/c/e/f', '/tangy-forms/new/form-1', '/manage-user-profile']) {
    it(`asks once she leaves a data-entry screen (${from})`, () => {
      const c = rig({ url: from })
      c.checkDailyLogin = jasmine.createSpy('checkDailyLogin')
      c.onRouteChanged('/')
      expect(c.checkDailyLogin).toHaveBeenCalled()
    })
  }

  it('ADMIT: moving between ordinary screens does not ask', () => {
    const c = rig({ url: '/forms-list' })
    c.checkDailyLogin = jasmine.createSpy('checkDailyLogin')
    c.onRouteChanged('/')
    expect(c.checkDailyLogin).not.toHaveBeenCalled()
  })

  it('does nothing when nobody is logged in', async () => {
    const c = rig({ loggedIn: false })
    await c.checkDailyLogin()
    expect(c.userService.logout).not.toHaveBeenCalled()
  })
})

describe('daily login -- a real login records the day', () => {
  afterEach(() => localStorage.removeItem(KEY))

  it('login() records today', async () => {
    const s: any = Object.create(UserService.prototype)
    s.doesUserExist = async () => true
    s.confirmPassword = async () => true
    s.belongsToAnotherGroup = async () => false
    s.appConfigService = { getAppConfig: async () => ({}) }
    s.getUserAccount = async () => ({ username: 'zawadi' })
    s.setCurrentUser = async () => 'zawadi'
    s.deviceService = { initialize: async () => {} }
    s.variableService = { set: async () => {} }
    s.getUserDatabase = async () => ({})
    s.getCurrentUser = () => 'zawadi'
    s.getUserProfile = async () => ({ _id: 'p1' })
    s.getRoles = () => []
    s.userLoggedIn$ = { next: () => {} }
    await s.login('zawadi', 'pw')
    expect(localStorage.getItem(KEY)).toBe(localDay(new Date()))
  })
})
