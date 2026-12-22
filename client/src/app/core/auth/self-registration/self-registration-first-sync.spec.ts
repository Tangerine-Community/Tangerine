/**
 * Activating a self-registration starts the first pull immediately; START waits on it, capped.
 * Import '../../../app.module' first: UserService import cycle throws at load otherwise.
 */
import '../../../app.module'
import { SelfRegistrationComponent } from './self-registration.component'

function makeComponent(sync: (username: string) => Promise<any>): any {
  const router: any = { navigate: jasmine.createSpy('navigate') }
  const userService: any = {}
  const lockBoxService: any = {}
  const variableService: any = {}
  const improvedCredentialService: any = {}
  const syncingService: any = { sync: jasmine.createSpy('sync').and.callFake(sync) }
  const appConfigService: any = { getAppConfig: async () => ({}) }
  const component = new SelfRegistrationComponent(
    router, userService, lockBoxService, variableService,
    improvedCredentialService, syncingService, appConfigService
  )
  component.username = ' salma '
  return component
}

describe('self-registration — the first sync', () => {
  it('starts as soon as registration is activated, without being awaited', () => {
    let resolveSync
    const component = makeComponent(() => new Promise(resolve => { resolveSync = resolve }))

    component.beginFirstSync()

    // Fired, and the wizard did not block on it — the finish screen renders while it runs.
    expect(component.syncingService.sync).toHaveBeenCalledTimes(1)
    expect(component.preparing).toBe(false)
    resolveSync()
  })

  it('syncs the trimmed username, not whatever the field happened to hold', async () => {
    const component = makeComponent(async () => true)

    component.beginFirstSync()

    expect(component.syncingService.sync).toHaveBeenCalledWith('salma')
  })

  it('never starts a second pull, however often it is called', () => {
    const component = makeComponent(async () => true)

    component.beginFirstSync()
    component.beginFirstSync()
    component.beginFirstSync()

    expect(component.syncingService.sync).toHaveBeenCalledTimes(1)
  })

  it('waits for the pull on START, then lands', async () => {
    let resolveSync
    const component = makeComponent(() => new Promise(resolve => { resolveSync = resolve }))
    component.beginFirstSync()

    const started = component.start()
    // Still on the finish screen, and the button says so rather than looking frozen.
    expect(component.preparing).toBe(true)
    expect(component.router.navigate).not.toHaveBeenCalled()

    resolveSync()
    await started

    expect(component.preparing).toBe(false)
    expect(component.router.navigate).toHaveBeenCalledWith(['/'])
  })

  it('lands anyway when the pull FAILS, rather than stranding her on the wizard', async () => {
    // She is registered either way; the next ordinary sync will retry. Refusing to move on would
    // make a network problem look like a broken registration.
    const component = makeComponent(async () => { throw new Error('offline') })
    component.beginFirstSync()

    await component.start()

    expect(component.preparing).toBe(false)
    expect(component.router.navigate).toHaveBeenCalledWith(['/'])
  })

  it('does not wait at all when no sync was ever started', async () => {
    // The pending and offline outcomes are upload-only by design — there is nothing to pull, so the
    // button must not pause for something that will never happen.
    const component = makeComponent(async () => true)

    await component.start()

    expect(component.syncingService.sync).not.toHaveBeenCalled()
    expect(component.router.navigate).toHaveBeenCalledWith(['/'])
  })

  it('gives up on a pull that never finishes, and still lands', async () => {
    jasmine.clock().install()
    try {
      const component = makeComponent(() => new Promise(() => { /* never settles */ }))
      component.beginFirstSync()

      const started = component.start()
      expect(component.preparing).toBe(true)

      jasmine.clock().tick(20001)
      await started

      expect(component.preparing).toBe(false)
      expect(component.router.navigate).toHaveBeenCalledWith(['/'])
    } finally {
      jasmine.clock().uninstall()
    }
  })
})
