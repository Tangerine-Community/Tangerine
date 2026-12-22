/**
 * Where a tablet with nobody on it lands: the wizard for an improved-sync group, login otherwise.
 * Import '../../app.module' first: UserService import cycle.
 */
import '../../app.module'
import { LoginGuard } from './login-guard.service'

function guardFor(options: {
  appConfig: any,
  installed?: boolean,
  usernames?: Array<string>,
  loggedIn?: boolean
}): { guard: LoginGuard, router: any } {
  const router: any = { navigate: jasmine.createSpy('navigate') }
  const userService: any = {
    isLoggedIn: () => options.loggedIn === true,
    hasProfile: async () => true,
    logout: async () => true,
    getUsernames: async () => options.usernames || []
  }
  const deviceService: any = { isRegistered: async () => true }
  const variableService: any = { get: async (key: string) => key === 'installed' ? options.installed !== false : undefined }
  const appConfigService: any = { getAppConfig: async () => options.appConfig }
  return { guard: new LoginGuard(router, userService, deviceService, variableService, appConfigService), router }
}

const STATE: any = { url: '/case-management' }

describe('LoginGuard — first run on a tablet with no users', () => {

  it('opens the self-registration wizard on an improved group', async () => {
    const { guard, router } = guardFor({ appConfig: { syncCompatibilityMode: 'improved' } })
    expect(await guard.canActivate({} as any, STATE)).toBe(false)
    expect(router.navigate).toHaveBeenCalledWith(['self-register'], { queryParams: { returnUrl: '/case-management' } })
  })

  it('opens login, not the wizard, on an As-is (legacy) group', async () => {
    const { guard, router } = guardFor({ appConfig: { syncCompatibilityMode: 'legacy' } })
    expect(await guard.canActivate({} as any, STATE)).toBe(false)
    expect(router.navigate).toHaveBeenCalledWith(['login'], { queryParams: { returnUrl: '/case-management' } })
    expect(router.navigate).not.toHaveBeenCalledWith(['self-register'], jasmine.anything())
  })

  it('opens login on a group whose app-config predates improved sync (no mode at all)', async () => {
    const { guard, router } = guardFor({ appConfig: {} })
    await guard.canActivate({} as any, STATE)
    expect(router.navigate).toHaveBeenCalledWith(['login'], jasmine.anything())
    expect(router.navigate).not.toHaveBeenCalledWith(['self-register'], jasmine.anything())
  })

  it('opens login on an improved group once somebody is registered on the tablet', async () => {
    const { guard, router } = guardFor({ appConfig: { syncCompatibilityMode: 'improved' }, usernames: ['teacher1'] })
    await guard.canActivate({} as any, STATE)
    expect(router.navigate).toHaveBeenCalledWith(['login'], jasmine.anything())
    expect(router.navigate).not.toHaveBeenCalledWith(['self-register'], jasmine.anything())
  })

  it('does not open the wizard while the app is still installing', async () => {
    const { guard, router } = guardFor({ appConfig: { syncCompatibilityMode: 'improved' }, installed: false })
    await guard.canActivate({} as any, STATE)
    expect(router.navigate).not.toHaveBeenCalledWith(['self-register'], jasmine.anything())
  })

  it('ADMIT: lets a logged-in user with a profile through, without redirecting', async () => {
    const { guard, router } = guardFor({ appConfig: { syncCompatibilityMode: 'improved' }, loggedIn: true })
    expect(await guard.canActivate({} as any, STATE)).toBe(true)
    expect(router.navigate).not.toHaveBeenCalled()
  })
})
