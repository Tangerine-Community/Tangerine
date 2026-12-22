import { GroupDevicePasswordPolicyComponent } from './group-device-password-policy.component'

/**
 * Password policy for device accounts: four settings (length, upper and lower case, number, special
 * character) saved as the `passwordPolicy` regex tablets and server read.
 * The component is constructed directly, not through TestBed.
 */

function makeComponent (groupConfig: any = {}, serverConfig: any = {}): any {
  const posted: any[] = []
  const processMonitor: any = { start: () => ({ id: 'p' }), stop: () => {} }
  const http: any = {
    get: (url: string) => ({ toPromise: async () => url.includes('passwordPolicyConfig') ? serverConfig : groupConfig }),
    post: (url: string, body: any) => { posted.push({ url, body }); return { toPromise: async () => ({}) } }
  }
  const component: any = new GroupDevicePasswordPolicyComponent(processMonitor, http, { snapshot: { paramMap: { get: () => 'group-1' } } } as any)
  component.posted = posted
  return component
}

function savedAppConfig (component: any): any {
  return JSON.parse(component.posted[0].body.fileContents)
}

function filled (overrides: any = {}): any {
  const component = makeComponent()
  Object.assign(component, {
    passwordPolicyCategory: 'custom_password_policy',
    minLength: 8, upperAndLower: true, requireNumber: true, requireSpecial: false,
    passwordPolicyDescription: 'At least 8 characters.', accountRecoveryQuestion: 'First school?'
  }, overrides)
  return component
}

describe('GroupDevicePasswordPolicyComponent: an incomplete rule is not saved', () => {
  it('refuses to save with no category chosen', async () => {
    const component = makeComponent()
    await component.submit()
    expect(component.validationError).toBeTruthy()
    expect(component.posted.length).toBe(0)
  })

  it('refuses a length below 8', async () => {
    const component = filled({ minLength: 7 })
    await component.submit()
    expect(component.validationError).toContain('8')
    expect(component.posted.length).toBe(0)
  })

  it('refuses a length that is not a whole number', async () => {
    for (const minLength of [null, 'abc', 9.5]) {
      const component = filled({ minLength })
      await component.submit()
      expect(component.validationError).toBeTruthy()
      expect(component.posted.length).toBe(0)
    }
  })

  it('refuses an empty description', async () => {
    const component = filled({ passwordPolicyDescription: '   ' })
    await component.submit()
    expect(component.validationError).toContain('description')
    expect(component.posted.length).toBe(0)
  })
})

describe('GroupDevicePasswordPolicyComponent: what a complete rule writes', () => {
  it('saves the settings as the regex every reader checks, with the description and question', async () => {
    const component = filled({ minLength: 10, upperAndLower: true, requireNumber: false, requireSpecial: true, passwordPolicyDescription: 'Ten, mixed case, special' })
    await component.submit()
    expect(component.validationError).toBe('')
    const saved = savedAppConfig(component)
    expect(saved.passwordPolicy).toBe('(?=.*[a-z])(?=.*[A-Z])(?=.*[^A-Za-z0-9]).{10,}')
    expect(new RegExp(saved.passwordPolicy).test('Abcdefghi!')).toBe(true)
    expect(new RegExp(saved.passwordPolicy).test('Abcdefghij')).toBe(false)
    expect(saved.passwordRecipe).toBe('Ten, mixed case, special')
    expect(saved.securityQuestionText).toBe('First school?')
    expect(saved.noPassword).toBe(false)
  })

  it('the default settings save the default rule', async () => {
    const component = filled()
    await component.submit()
    expect(savedAppConfig(component).passwordPolicy).toBe('(?=.*\\d)(?=.*[a-z])(?=.*[A-Z]).{8,}')
  })

  it('still saves a group that is on "no password", whose description is legitimately empty', async () => {
    const component = makeComponent()
    component.passwordPolicyCategory = 'no_password'
    await component.submit()
    expect(component.validationError).toBe('')
    expect(savedAppConfig(component).noPassword).toBe(true)
  })

  it('changing a setting rewrites the description to match', () => {
    const component = filled({ minLength: 12, requireSpecial: true })
    component.settingsChanged()
    expect(component.passwordPolicyDescription).toBe('At least 12 characters, with an uppercase letter, a lowercase letter, a number and a special character such as ! or #.')
  })
})

describe('GroupDevicePasswordPolicyComponent: opens on the rule in force', () => {
  it('a group rule built from settings reads back as those settings, with its own description', async () => {
    const component = makeComponent({ passwordPolicy: '(?=.*[a-z])(?=.*[A-Z]).{10,}', passwordRecipe: 'Group text' })
    await component.ngOnInit()
    expect(component.passwordPolicyCategory).toBe('custom_password_policy')
    expect([component.minLength, component.upperAndLower, component.requireNumber, component.requireSpecial]).toEqual([10, true, false, false])
    expect(component.passwordPolicyDescription).toBe('Group text')
    expect(component.handWrittenRule).toBe('')
  })

  it('a group with no rule opens on the server rule and its description', async () => {
    const component = makeComponent({}, { T_PASSWORD_POLICY: '(?=.*\\d).{10,}', T_PASSWORD_RECIPE: 'Ten characters and a digit' })
    await component.ngOnInit()
    expect([component.minLength, component.upperAndLower, component.requireNumber, component.requireSpecial]).toEqual([10, false, true, false])
    expect(component.passwordPolicyDescription).toBe('Ten characters and a digit')
  })

  it('with no server rule either, it opens on the default settings', async () => {
    const component = makeComponent({}, {})
    await component.ngOnInit()
    expect([component.minLength, component.upperAndLower, component.requireNumber, component.requireSpecial]).toEqual([8, true, true, false])
    expect(component.passwordPolicyDescription).toBe('At least 8 characters, with an uppercase letter, a lowercase letter and a number.')
  })

  it('a hand-written regex is shown, and the form opens on the default settings that replace it', async () => {
    const component = makeComponent({ passwordPolicy: '^[0-9]{4}$', passwordRecipe: 'Four digits' })
    await component.ngOnInit()
    expect(component.handWrittenRule).toBe('^[0-9]{4}$')
    expect([component.minLength, component.upperAndLower, component.requireNumber, component.requireSpecial]).toEqual([8, true, true, false])
    expect(component.passwordPolicyDescription).toBe('At least 8 characters, with an uppercase letter, a lowercase letter and a number.')
  })

  it('a group already on "no password" still reads back as that', async () => {
    const component = makeComponent({ noPassword: true }, {})
    await component.ngOnInit()
    expect(component.passwordPolicyCategory).toBe('no_password')
  })
})
