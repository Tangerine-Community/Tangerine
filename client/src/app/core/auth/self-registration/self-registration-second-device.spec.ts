/**
 * A code that was already used, typed rather than scanned, still offers the additional-device path.
 *
 * Import app.module first: UserService import cycle.
 */
import '../../../app.module'
import { SelfRegistrationComponent } from './self-registration.component'

function makeComponent(claimResolve: (arg: any) => Promise<any>): any {
  const router: any = { navigate: jasmine.createSpy('navigate') }
  const improvedCredentialService: any = {
    claimResolve: jasmine.createSpy('claimResolve').and.callFake(claimResolve),
    precheckEntryCode: jasmine.createSpy('precheckEntryCode').and.returnValue(Promise.resolve('invalid'))
  }
  const component = new SelfRegistrationComponent(
    router, {} as any, {} as any, {} as any,
    improvedCredentialService, { sync: () => Promise.resolve() } as any,
    { getAppConfig: async () => ({}) } as any
  )
  component.entryCode = '990001'
  return component
}

const consumedQr = {
  ok: true, result: 'consumed', door: 'qr',
  userProfileId: 'user-profile-salma', displayName: 'Salma', profile: { _id: 'user-profile-salma' }
}

describe('self-registration — a used code that was TYPED', () => {
  it('offers the additional-device path for a consumed MINTED code, not an admin errand', async () => {
    const component = makeComponent(async () => consumedQr)

    await component.runPrecheck()

    expect(component.secondDeviceOffer).toBe(true)
    expect(component.secondDevicePersonName).toBe('Salma')
    expect(component.claimError).toBe('')
    expect(component.precheckState).not.toBe('invalid')
  })

  it('routes the additional device to SIGN IN, never back through create-an-account', async () => {
    // A spent code is not a password: the second device must prove the central account via /account-signin.
    const component = makeComponent(async () => consumedQr)
    await component.runPrecheck()

    component.confirmSecondDevice()

    expect((component as any).router.navigate).toHaveBeenCalledWith(['/account-signin'])
    expect(component.claimMode).toBe(false)
    expect(component.secondDevice).toBe(false)
  })

  it('still sends a consumed claim-FIELD to the admin — there is no self-service second device there', async () => {
    // Door C single-use is a security control: the user must not be able to re-open it herself.
    const component = makeComponent(async () => ({ ok: true, result: 'consumed', door: 'field' }))

    await component.runPrecheck()

    expect(component.secondDeviceOffer).toBe(false)
    expect(component.precheckState).toBe('invalid')
    expect(component.claimError).toContain('supervisor')
  })

  it('does not offer a second device when the consumed claim discloses no profile', async () => {
    const component = makeComponent(async () => ({ ok: true, result: 'consumed', door: 'qr' }))

    await component.runPrecheck()

    expect(component.secondDeviceOffer).toBe(false)
    expect(component.precheckState).toBe('invalid')
  })

  it('clears the offer when declined, so the next attempt starts clean', async () => {
    const component = makeComponent(async () => consumedQr)
    await component.runPrecheck()

    component.declineSecondDevice()

    expect(component.secondDeviceOffer).toBe(false)
    expect(component.claimMode).toBe(false)
    expect(component.secondDevice).toBe(false)
  })
})
