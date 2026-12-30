/**
 * The username character rule on the registration wizard, and the clash prompt surviving it.
 * The field is rewritten to the storable form before either availability probe.
 * Import app.module first: UserService import cycle.
 */
import '../../../app.module'
import { SelfRegistrationComponent } from './self-registration.component'

function makeComponent(options: {
  existsLocally?: string[],
  takenOnServer?: string[],
  renameThrows?: boolean,
  provision?: string[]
} = {}): any {
  const existsLocally = options.existsLocally || []
  const takenOnServer = options.takenOnServer || []
  const probed: string[] = []
  const router: any = { navigate: jasmine.createSpy('navigate') }
  // The wizard asks `isUsernameTaken`, which folds case — the device has to agree with the server
  // about what ONE name is. `doesUserExist` (exact) is kept here only because it gates login.
  const userService: any = {
    doesUserExist: async (name: string) => existsLocally.indexOf(name) !== -1,
    isUsernameTaken: async (name: string) =>
      existsLocally.map(n => n.toLowerCase()).indexOf(String(name || '').trim().toLowerCase()) !== -1,
    renameUsername: jasmine.createSpy('renameUsername').and.callFake(async () => {
      if (options.renameThrows) { throw new Error('local db locked') }
    })
  }
  const improvedCredentialService: any = {
    usernameAvailable: async (name: string) => {
      probed.push(name)
      return { available: takenOnServer.indexOf(name) === -1 }
    },
    // One verdict per call, in order, then 'ok'; a lost race leaves the name taken on the server.
    ensureCentralAccount: jasmine.createSpy('ensureCentralAccount').and.callFake(async (name: string) => {
      const status = (options.provision || []).shift() || 'ok'
      if (status === 'collision') { takenOnServer.push(name) }
      return { status }
    }),
    // Finding 121: every rename now goes through the credential service, which renames the account.
    renameLocalUser: (from: string, to: string) => userService.renameUsername(from, to),
    renameToAlias: jasmine.createSpy('renameToAlias').and.callFake(
      (from: string, to: string) => userService.renameUsername(from, to))
  }
  const component: any = new SelfRegistrationComponent(
    router, userService, {} as any, {} as any,
    improvedCredentialService, { sync: () => Promise.resolve() } as any,
    { getAppConfig: async () => ({}) } as any
  )
  component.probed = probed
  return component
}

describe('self-registration — the username rule', () => {

  // ADMIT FIRST: an ordinary name must sail through, or the rule is just a wall.
  it('says nothing about an ordinary name', async () => {
    const component = makeComponent()
    component.username = 'janedoe'

    await component.checkUsername()

    expect(component.usernameError).toBe('')
    expect(component.usernameTaken).toBe(false)
    expect(component.usernameTakenOnServer).toBe(false)
  })

  it('says nothing while the field is still empty', () => {
    const component = makeComponent()
    component.username = ''

    expect(component.usernameError).toBe('')
  })

  it('rewrites a typed space to an underscore instead of complaining', async () => {
    const component = makeComponent()
    component.username = 'Jane Doe'

    await component.checkUsername()

    expect(component.username).toBe('jane_doe')
    expect(component.usernameError).toBe('')
  })

  it('complains about a character the server would refuse, and does not ask the server', async () => {
    const component = makeComponent()
    component.username = 'jane@doe.com'

    await component.checkUsername()

    expect(component.usernameError).toBeTruthy()
    expect(component.probed).toEqual([])
  })

  // #3370: a record from such a name used to reach the server with an empty tabletUserName.
  it('refuses a name in non-Latin letters', async () => {
    for (const name of ['мария', 'አበበ', 'محمد']) {
      const component = makeComponent()
      component.username = name

      await component.checkUsername()

      expect(component.usernameError).withContext(name).toBeTruthy()
      expect(component.probed).withContext(name).toEqual([])
    }
  })

  // Claim mode is not exempt: the person types the username in both modes,
  // so the character rule must apply there too.
  it('applies the character rule in claim mode too — the person typed this name', async () => {
    const component = makeComponent()
    component.claimMode = true
    component.username = 'jane doe'

    await component.checkUsername()

    // The space is storable, so it is REWRITTEN rather than refused, exactly as in self mode.
    expect(component.username).toBe('jane_doe')
    expect(component.usernameError).toBe('')
  })

  // The character rule's refusal side, in claim mode: a name the server would reject outright must
  // say so and must not cost two round trips.
  it('refuses an unstorable character in claim mode, and does not probe', async () => {
    const component = makeComponent()
    component.claimMode = true
    component.username = 'jane/../doe'

    await component.checkUsername()

    expect(component.usernameError).toBeTruthy()
    expect(component.probed).toEqual([])
  })

  // ADMIT CASE. Every assertion above passes against a rule that refuses everything in claim mode;
  // this is the one that fails if it does.
  it('still lets an ordinary claim-mode name through untouched', async () => {
    const component = makeComponent()
    component.claimMode = true
    component.username = 'mwajuma.h'

    await component.checkUsername()

    expect(component.username).toBe('mwajuma.h')
    expect(component.usernameError).toBe('')
  })

  // THE WIRING, not the rule. `usernameError` being right is worth nothing if the step gate does not
  // read it — that gap is exactly what shipped, since the Next button binds `!!usernameError`.
  it('stays on step 2 in claim mode when the name cannot be stored', async () => {
    const component = makeComponent()
    component.claimMode = true
    component.step = 2
    component.username = 'jane/../doe'

    await component.next()

    expect(component.step).toBe(2)
  })
})

describe('self-registration — the username clash prompt still fires', () => {

  it('probes the STORABLE name, so a space does not hide a real collision', async () => {
    const component = makeComponent({ takenOnServer: ['jane_doe'] })
    component.username = 'Jane Doe'

    await component.checkUsername()

    expect(component.probed[0]).toBe('jane_doe')
    expect(component.usernameTakenOnServer).toBe(true)
  })

  it('still raises the collision box for a plain taken name', async () => {
    const component = makeComponent({ takenOnServer: ['janedoe'] })
    component.username = 'janedoe'

    await component.checkUsername()

    expect(component.usernameTakenOnServer).toBe(true)
  })

  it('offers a suggestion the rule itself accepts', async () => {
    const component = makeComponent({ takenOnServer: ['janedoe'] })
    component.username = 'janedoe'

    await component.checkUsername()

    expect(component.suggestedUsername).toMatch(/^janedoe_[1-9][0-9]$/)
    component.username = component.suggestedUsername
    expect(component.usernameError).toBe('')
  })

  it('suggests from the underscored root, so the offer is storable too', async () => {
    const component = makeComponent({ takenOnServer: ['jane_doe'] })
    component.username = 'Jane Doe'

    await component.checkUsername()

    expect(component.suggestedUsername).toMatch(/^jane_doe_[1-9][0-9]$/)
  })

  it('still reports a name already used on this device', async () => {
    const component = makeComponent({ existsLocally: ['janedoe'] })
    component.username = 'janedoe'

    await component.checkUsername()

    expect(component.usernameTaken).toBe(true)
  })
})

/**
 * A personal registration code still types a username, so claim mode still runs the
 * server uniqueness probe.
 */
describe('claim mode (personal code) — the username is still checked', () => {

  // ADMIT FIRST: a code registration whose name IS free must proceed untouched.
  it('lets a free name through in claim mode', async () => {
    const component = makeComponent({ takenOnServer: ['someoneelse'] })
    component.claimMode = true
    component.username = 'mwajuma'

    await component.checkUsername()

    expect(component.usernameTakenOnServer).toBe(false)
    expect(component.usernameTaken).toBe(false)
  })

  it('probes the server in claim mode', async () => {
    const component = makeComponent()
    component.claimMode = true
    component.username = 'mwajuma'

    await component.checkUsername()

    expect(component.probed).toEqual(['mwajuma'])
  })

  it('reports a name already taken on the server, in claim mode', async () => {
    const component = makeComponent({ takenOnServer: ['salama'] })
    component.claimMode = true
    component.username = 'salama'

    await component.checkUsername()

    expect(component.usernameTakenOnServer).toBe(true)
  })

  // The live case: the server folds case, so the device must too or the clash is invisible here and
  // fatal there. `Siti Hassan Rajab` against a stored `siti hassan rajab`.
  it('reports a name taken on this device in a DIFFERENT case', async () => {
    const component = makeComponent({ existsLocally: ['siti hassan rajab'] })
    component.claimMode = true
    component.username = 'Siti Hassan Rajab'

    await component.checkUsername()

    expect(component.usernameTaken).toBe(true)
  })

})

/**
 * A code registration that collides anyway (server answers `username_taken`) renames to a free
 * alias without asking, because a personal code already settles who the teacher is.
 */
describe('claim mode (personal code) — a central-account collision resolves itself', () => {

  // ADMIT FIRST: the ordinary registration -- no collision -- must pass through untouched. A
  // resolver that renames everyone passes every collision test ever written.
  it('leaves an uncontested registration exactly as it was', async () => {
    const component = makeComponent()
    component.username = 'mwajuma'
    spyOn(component, 'resolveClaimCollision')

    await component.applyClaimProvision({ status: 'ok' }, 'MyOwnPass1')

    expect(component.resolveClaimCollision).not.toHaveBeenCalled()
    expect(component.username).toBe('mwajuma')
  })

  it('renames the device user to a free alias and provisions the central account under it', async () => {
    const component = makeComponent({ takenOnServer: ['salama'] })
    component.username = 'salama'

    await component.applyClaimProvision({ status: 'collision' }, 'MyOwnPass1')

    expect(component.username).toMatch(/^salama_[1-9][0-9]$/)
    expect(component.improvedCredentialService.renameToAlias)
      .toHaveBeenCalledWith('salama', component.username, 'salama')
    expect(component.improvedCredentialService.ensureCentralAccount)
      .toHaveBeenCalledWith(component.username, 'MyOwnPass1')
  })

  const aliases = (from: number, to: number, upper = false) => {
    const out: string[] = []
    for (let n = from; n <= to; n++) { out.push((upper ? 'SALAMA_' : 'salama_') + n) }
    return out
  }

  it('skips an alias that is itself taken on the server', async () => {
    const component = makeComponent({ takenOnServer: ['salama', ...aliases(10, 98)] })
    component.username = 'salama'

    await component.applyClaimProvision({ status: 'collision' }, 'MyOwnPass1')

    expect(component.username).toBe('salama_99')
  })

  it('skips an alias already used on this device, folding case', async () => {
    const component = makeComponent({ existsLocally: aliases(11, 99, true) })
    component.username = 'salama'

    await component.applyClaimProvision({ status: 'collision' }, 'MyOwnPass1')

    expect(component.username).toBe('salama_10')
  })

  it('tries another alias when a second tablet wrote the first one before her', async () => {
    // Same race the login panel had (device test 2026-11-18): the account write is the one check two
    // tablets cannot both pass, so its `collision` is answered with a fresh alias, not ignored.
    const component = makeComponent({ takenOnServer: ['salama'], provision: ['collision'] })
    component.username = 'salama'

    await component.applyClaimProvision({ status: 'collision' }, 'MyOwnPass1')

    const calls = component.improvedCredentialService.ensureCentralAccount.calls.allArgs().map((a: any) => a[0])
    expect(calls.length).toBe(2)
    expect(calls[1]).not.toBe(calls[0])
    expect(component.username).toBe(calls[1])
    // The second rename starts from the lost alias, and the root stays the name she typed.
    expect(component.improvedCredentialService.renameToAlias).toHaveBeenCalledWith(calls[0], calls[1], 'salama')
  })

  it('gives up after three lost races, leaving the device usable', async () => {
    const component = makeComponent({ takenOnServer: ['salama'], provision: ['collision', 'collision', 'collision', 'collision'] })
    component.username = 'salama'

    await component.applyClaimProvision({ status: 'collision' }, 'MyOwnPass1')

    expect(component.improvedCredentialService.ensureCentralAccount.calls.count()).toBe(3)
  })

  it('still adopts this profile\'s OWN account name rather than aliasing', async () => {
    // `adopt` outranks a collision: the profile already owns an account under a name an admin or an
    // import chose. Aliasing there would mint a second account for one teacher.
    const component = makeComponent()
    component.username = 'mwajuma'
    component.improvedCredentialService.adoptCentralUsername =
      jasmine.createSpy('adoptCentralUsername').and.returnValue(Promise.resolve('mwajuma juma'))

    await component.applyClaimProvision({ status: 'adopt', username: 'mwajuma juma' }, 'MyOwnPass1')

    expect(component.username).toBe('mwajuma juma')
    expect(component.userService.renameUsername).not.toHaveBeenCalled()
  })

  it('leaves the device usable when the rename itself fails', async () => {
    // Registration must still finish. A device with a local login and no central account is exactly
    // where it stands today -- the failure must not also cost her the local account.
    const component = makeComponent({ takenOnServer: ['salama'], renameThrows: true })
    component.username = 'salama'

    await component.applyClaimProvision({ status: 'collision' }, 'MyOwnPass1')

    expect(component.username).toBe('salama')
    expect(component.improvedCredentialService.ensureCentralAccount).not.toHaveBeenCalled()
  })

  // Finding 121 (d): a rename she did not choose must be shown to her, or she signs in tomorrow with
  // the name she typed and is refused.
  it('remembers the typed name when the collision renamed her, for the finish screen', async () => {
    const component = makeComponent({ takenOnServer: ['salama'] })
    component.username = 'salama'

    await component.applyClaimProvision({ status: 'collision' }, 'MyOwnPass1')

    expect(component.renamedFrom).toBe('salama')
    expect(component.username).toMatch(/^salama_[1-9][0-9]$/)
  })

  it('remembers the typed name when an adopted account name replaced it', async () => {
    const component = makeComponent()
    component.username = 'mwajuma'
    component.improvedCredentialService.adoptCentralUsername =
      jasmine.createSpy('adoptCentralUsername').and.returnValue(Promise.resolve('mwajuma juma'))

    await component.applyClaimProvision({ status: 'adopt', username: 'mwajuma juma' }, 'MyOwnPass1')

    expect(component.renamedFrom).toBe('mwajuma')
  })

  it('ADMIT: no rename, nothing to show', async () => {
    const component = makeComponent()
    component.username = 'mwajuma'

    await component.applyClaimProvision({ status: 'ok' }, 'MyOwnPass1')

    expect(component.renamedFrom).toBe('')
  })

  it('a failed rename shows nothing (she keeps the name she typed)', async () => {
    const component = makeComponent({ takenOnServer: ['salama'], renameThrows: true })
    component.username = 'salama'

    await component.applyClaimProvision({ status: 'collision' }, 'MyOwnPass1')

    expect(component.renamedFrom).toBe('')
  })

  it('does not rename when no free alias can be found', async () => {
    const taken = ['salama']
    // Every suffix the helper can mint: 10-99, then its 100-999 fallback.
    for (let i = 10; i <= 999; i++) { taken.push('salama_' + i) }
    const component = makeComponent({ takenOnServer: taken })
    component.username = 'salama'

    await component.applyClaimProvision({ status: 'collision' }, 'MyOwnPass1')

    expect(component.userService.renameUsername).not.toHaveBeenCalled()
    expect(component.username).toBe('salama')
  })
})

/**
 * The step guard in next() must refuse a taken name, not only the Next button's `[disabled]`.
 */
describe('self-registration — advancing past step 2', () => {

  // ADMIT FIRST: a free name must actually move the wizard on, or the guard is just a wall.
  it('advances when the name is free', async () => {
    const component = makeComponent()
    component.step = 2
    component.username = 'mwajuma'

    await component.next()

    expect(component.step).toBe(3)
  })

  it('stays on step 2 when the name is taken on the server', async () => {
    const component = makeComponent({ takenOnServer: ['salama'] })
    component.step = 2
    component.username = 'salama'

    await component.next()

    expect(component.step).toBe(2)
  })

  it('stays on step 2 when the name is taken on this device', async () => {
    const component = makeComponent({ existsLocally: ['salama'] })
    component.step = 2
    component.username = 'salama'

    await component.next()

    expect(component.step).toBe(2)
  })
})

/**
 * The silent rewrite raises a notice, but the storable name is still what gets registered.
 * Not an error: Next stays enabled.
 */
describe('self-registration — the rewrite tells her it happened (finding 85)', () => {

  // - `usernameAdjusted` IS A FLAG, NOT A SECOND NAME. There is one username and it is the storable
  // one in `username`; nothing here is stored, sent to the server, or carried past this screen.

  // ADMIT FIRST: an untouched name must raise no notice, or the field cries wolf on every keystroke.
  it('says nothing when the typed name is already storable', async () => {
    const component = makeComponent()
    component.username = 'rehema.r3'

    await component.checkUsername()

    expect(component.usernameAdjusted).toBe(false)
    expect(component.username).toBe('rehema.r3')
  })

  it('reports the name it replaced when a space becomes an underscore', async () => {
    const component = makeComponent()
    component.username = 'rehema qa1'

    await component.checkUsername()

    expect(component.username).toBe('rehema_qa1')
    expect(component.usernameAdjusted).toBe(true)
    // Still not an error — the corrected name registers.
    expect(component.usernameError).toBe('')
  })

  // - A CAPITAL IS NOT REPORTED (owner ruling 2026-08-30). Login folds case, so `Rehema` and
  // `rehema` are one name to sign in with and she has lost nothing she typed. A SPACE changes the
  // characters of her name; a capital does not.
  it('says nothing about a capital folded to lower case', async () => {
    const component = makeComponent()
    component.username = 'Rehema.QA1'

    await component.checkUsername()

    expect(component.username).toBe('rehema.qa1')
    expect(component.usernameAdjusted).toBe(false)
  })

  it('still reports the space when the name has both a space and a capital', async () => {
    const component = makeComponent()
    component.username = 'Rehema QA1'

    await component.checkUsername()

    expect(component.username).toBe('rehema_qa1')
    expect(component.usernameAdjusted).toBe(true)
  })

  it('clears the notice once she types a name that needs no correction', async () => {
    const component = makeComponent()
    component.username = 'rehema qa1'
    await component.checkUsername()
    expect(component.usernameAdjusted).toBe(true)

    component.username = 'rehema_qa2'
    await component.checkUsername()

    expect(component.usernameAdjusted).toBe(false)
  })

  // A refusal and a correction on the same screenful contradict each other: the field would show the
  // recipe AND claim the name was accepted under another spelling. The refusal wins.
  it('raises no notice when the name is refused outright', async () => {
    const component = makeComponent()
    component.username = 'jane@doe.com'

    await component.checkUsername()

    expect(component.usernameError).toBeTruthy()
    expect(component.usernameAdjusted).toBe(false)
  })
})

/**
 * The alias the wizard mints (resolveClaimCollision, applySuggestedUsername) obeys the same
 * character rule as a typed name. Old accounts are untouched; the rule applies to new names.
 */
describe('self-registration — a minted alias obeys the same rule', () => {

  it('sanitizes the root it builds the alias from', async () => {
    const component = makeComponent()

    expect(await component.suggestAvailableUsername('Jane Doe')).toMatch(/^jane_doe_[1-9][0-9]$/)
  })

  it('leaves an already-storable root alone', async () => {
    const component = makeComponent()

    expect(await component.suggestAvailableUsername('jane_doe')).toMatch(/^jane_doe_[1-9][0-9]$/)
  })

  // The fallback still has to be a legal name, not the empty string with a suffix.
  it('falls back to a legal root when the base sanitizes to nothing', async () => {
    const component = makeComponent()

    expect(await component.suggestAvailableUsername('@@@')).toMatch(/^user_[1-9][0-9]$/)
  })
})

/**
 * The collision box: "not me, use this instead". The suggestion is rendered into an EDITABLE input,
 * so whatever she leaves in it is a name she typed and takes the same rule as step 2's field.
 */
describe('self-registration — the collision box takes the same rule', () => {

  it('corrects a suggestion she edited to contain a space', async () => {
    const component = makeComponent()
    component.suggestedUsername = 'jane doe_01'

    await component.applySuggestedUsername()

    expect(component.username).toBe('jane_doe_01')
    expect(component.usernameError).toBe('')
    expect(component.usernameAdjusted).toBe(true)
  })

  it('refuses a suggestion she edited to contain an illegal character', async () => {
    const component = makeComponent()
    component.suggestedUsername = 'jane@doe_01'

    await component.applySuggestedUsername()

    expect(component.usernameError).toBeTruthy()
  })

  // ADMIT. The ordinary case — she takes the suggestion as offered.
  it('accepts the suggestion untouched when it is already legal', async () => {
    const component = makeComponent()
    component.suggestedUsername = 'jane_doe_01'

    await component.applySuggestedUsername()

    expect(component.username).toBe('jane_doe_01')
    expect(component.usernameError).toBe('')
    expect(component.usernameAdjusted).toBe(false)
  })
})

describe('self-registration — WHY the name was refused (finding 85)', () => {

  // ADMIT FIRST, and the empty field too: `usernameError` binds the NEXT button, so a complaint
  // about a field nobody has typed in yet would lock the wizard on its own first screen.
  it('says nothing about a name it accepts, or about an empty field', () => {
    const component = makeComponent()

    component.username = 'janedoe'
    expect(component.usernameError).toBe('')

    component.username = ''
    expect(component.usernameError).toBe('')
  })

  it('names the character it refused, instead of reciting the rule at her', () => {
    const component = makeComponent()
    component.username = "o'brien"

    expect(component.usernameError).toContain("'")
  })

  it('blames the first position, not the dot, for a name that starts with one', () => {
    // A dot is legal; it is only illegal FIRST. Reading the rule off the character set would tell
    // her a dot cannot be used and then admit `jane.doe` a moment later.
    const component = makeComponent()
    component.username = '.jane'

    // Not `toContain('start')`: the recipe says "starting with a letter or digit".
    expect(component.usernameError).toContain('has to start')
    expect(component.usernameError).not.toContain('cannot contain')
  })

  it('still carries the whole rule after the cause', () => {
    const component = makeComponent()
    component.username = 'jane@doe'

    expect(component.usernameError).toContain('a-z')
  })
})
