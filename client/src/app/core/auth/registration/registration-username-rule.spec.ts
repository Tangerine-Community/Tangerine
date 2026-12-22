/**
 * The username character rule on the web registration screen; all creation paths share `shared/identity/username-rule.js`.
 * Import '../../../app.module' first: UserService import cycle.
 */
import '../../../app.module'
import { RegistrationComponent } from './registration.component'

function makeComponent(): any {
  const userService: any = {
    isLoggedIn: () => false,
    create: jasmine.createSpy('create').and.returnValue(Promise.resolve({ statusCode: 200 })),
    isUsernameTaken: async () => false
  }
  const route: any = { snapshot: { queryParams: {} } }
  const router: any = { navigate: jasmine.createSpy('navigate') }
  const appConfigService: any = { getAppConfig: async () => ({}) }
  const component: any = new RegistrationComponent(userService, route, router, appConfigService)
  component.userSignup = {
    username: '', password: '', confirmPassword: '', securityQuestionResponse: '', email: ''
  }
  component.noPassword = true
  // Registration ends by logging her in; that half is not this spec's subject.
  component.loginUserAfterRegistration = () => {}
  return component
}

describe('web registration — the username character rule', () => {

  // ADMIT FIRST: an ordinary name must reach the server, or every assertion below passes against a
  // screen that refuses everything.
  it('lets an ordinary name through and stores it as typed', async () => {
    const component = makeComponent()
    component.userSignup.username = 'janedoe'

    await component.register()

    expect(component.userSignup.username).toBe('janedoe')
    expect(component.userService.create).toHaveBeenCalled()
  })

  it('folds a typed space to an underscore rather than refusing', async () => {
    const component = makeComponent()
    component.userSignup.username = 'Jane Doe'

    await component.register()

    expect(component.userSignup.username).toBe('jane_doe')
    expect(component.userService.create).toHaveBeenCalled()
  })

  it('refuses a character the server would refuse, and does not call the server', async () => {
    const component = makeComponent()
    component.userSignup.username = 'jane@doe.com'

    await component.register()

    expect(component.statusMessage).toBeTruthy()
    expect(component.userService.create).not.toHaveBeenCalled()
    // The screen must be usable again after a refusal, or the rule costs her the form.
    expect(component.disableSubmit).toBe(false)
  })

  it('refuses a name shorter than the rule allows', async () => {
    const component = makeComponent()
    component.userSignup.username = 'jd'

    await component.register()

    expect(component.userService.create).not.toHaveBeenCalled()
  })
})

/**
 * The availability probe must check the name that will be stored: it sanitizes exactly as
 * `register()` does (whitespace becomes an underscore, not deleted).
 */
describe('web registration — the probe asks about the stored name', () => {

  it('probes the folded name, not the name with its spaces deleted', async () => {
    const component = makeComponent()
    const asked: string[] = []
    component.userService.isUsernameTaken = async (name: string) => { asked.push(name); return false }

    await component.doesUserExist('Jane Doe')

    expect(asked).toEqual(['jane_doe'])
    expect(component.userSignup.username).toBe('jane_doe')
  })

  // ADMIT: an ordinary name is passed through untouched, so the probe is not just lower-casing noise.
  it('probes an ordinary name unchanged', async () => {
    const component = makeComponent()
    const asked: string[] = []
    component.userService.isUsernameTaken = async (name: string) => { asked.push(name); return false }

    await component.doesUserExist('janedoe')

    expect(asked).toEqual(['janedoe'])
  })

  it('still reports a name that IS taken', async () => {
    const component = makeComponent()
    component.userService.isUsernameTaken = async () => true

    const taken = await component.doesUserExist('Jane Doe')

    expect(taken).toBe(true)
  })
})

/**
 * The rewrite must not be silent: a typed space is reported, a typed capital is not (login folds case).
 * The flag is computed from the name as typed, and suppressed when the name is invalid.
 */
describe('web registration — a folded space is announced, a folded capital is not', () => {

  it('announces the folded name when a space was typed', async () => {
    const component = makeComponent()

    await component.doesUserExist('Jane Doe')

    expect(component.usernameAdjusted).toBe(true)
    expect(component.userSignup.username).toBe('jane_doe')
  })

  // ADMIT: the ordinary name must NOT raise a notice, or every registration carries a warning.
  it('says nothing for a name that needed no change', async () => {
    const component = makeComponent()

    await component.doesUserExist('janedoe')

    expect(component.usernameAdjusted).toBe(false)
  })

  it('says nothing for a capital alone', async () => {
    const component = makeComponent()

    await component.doesUserExist('JaneDoe')

    expect(component.usernameAdjusted).toBe(false)
    expect(component.userSignup.username).toBe('janedoe')
  })

  it('still announces when a space and a capital were both typed', async () => {
    const component = makeComponent()

    await component.doesUserExist('Jane Doe')

    expect(component.usernameAdjusted).toBe(true)
  })

  it('says nothing for a name the rule refuses, even one that had a space', async () => {
    const component = makeComponent()

    await component.doesUserExist('jane doe@')

    expect(component.usernameAdjusted).toBe(false)
  })

  it('clears the notice once she retypes a name with no space', async () => {
    const component = makeComponent()

    await component.doesUserExist('Jane Doe')
    expect(component.usernameAdjusted).toBe(true)

    await component.doesUserExist('janedoe')

    expect(component.usernameAdjusted).toBe(false)
  })
})

describe('web registration — WHY the name was refused (finding 85)', () => {

  // ADMIT FIRST. A screen that always carries a complaint passes every assertion below.
  it('says nothing at all about a name it accepts', async () => {
    const component = makeComponent()
    component.userSignup.username = 'janedoe'

    await component.register()

    expect(component.statusMessage.message).toBeFalsy()
  })

  it('names the character it refused, instead of reciting the rule at her', async () => {
    const component = makeComponent()
    component.userSignup.username = 'jane@doe'

    await component.register()

    expect(component.userService.create).not.toHaveBeenCalled()
    expect(component.statusMessage.message).toContain('@')
  })

  // THE OBJECT FORM. The template renders `statusMessage.message` inside
  // `[id]="statusMessage.type"`, so assigning a bare string — which is what this did — put the
  // sentence where nothing reads it and the screen refused the name in total silence.
  it('puts the refusal where the template actually reads it', async () => {
    const component = makeComponent()
    component.userSignup.username = 'jane@doe'

    await component.register()

    expect(typeof component.statusMessage).toBe('object')
    expect(component.statusMessage.type).toBe('error')
    expect(component.statusMessage.message.length).toBeGreaterThan(0)
  })

  it('blames the length, not a character, for a name that is only too short', async () => {
    const component = makeComponent()
    component.userSignup.username = 'ab'

    await component.register()

    // Not `toContain('3')`: the recipe says "3-64", so the generic message would pass it.
    expect(component.statusMessage.message).toContain('at least 3')
    expect(component.statusMessage.message).not.toContain('cannot contain')
  })
})

describe('web registration — an empty field is refused out loud', () => {

  // ADMIT FIRST: a name the rule accepts carries no complaint at all.
  it('says nothing about a name it accepts', async () => {
    const component = makeComponent()
    component.userSignup.username = 'janedoe'

    await component.register()

    expect(component.statusMessage.message).toBeFalsy()
  })

  // Same shape as the refusal above: assigned as a bare STRING, so the template's
  // `statusMessage.message` read undefined and the screen refused an empty field in silence.
  it('puts the required message where the template actually reads it', async () => {
    const component = makeComponent()
    component.userSignup.username = ''

    await component.register()

    expect(component.userService.create).not.toHaveBeenCalled()
    expect(typeof component.statusMessage).toBe('object')
    expect(component.statusMessage.type).toBe('error')
    expect(component.statusMessage.message).toContain('Username')
  })

  it('lets her try again after the refusal', async () => {
    const component = makeComponent()
    component.userSignup.username = ''

    await component.register()

    expect(component.disableSubmit).toBe(false)
  })
})
