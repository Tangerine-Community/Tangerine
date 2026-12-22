/**
 * `isUsernameTaken`: case-insensitive uniqueness check for a new name (the server folds names to lower case).
 * Separate from `doesUserExist`, which gates login/resetPassword and must stay exact.
 * Import '../../app.module' first: UserService import cycle.
 */
import '../../app.module'
import { UserService } from './user.service'

/** UserService with only `usersDb` stubbed: these two methods read nothing else. */
function makeService(usernames: string[]): any {
  const service: any = Object.create(UserService.prototype)
  service.usersDb = {
    allDocs: async () => ({ rows: usernames.map(username => ({ doc: { username } })) })
  }
  return service
}

describe('isUsernameTaken — the device agrees with the server about what one name is', () => {

  // ADMIT FIRST. This decides whether anyone may register at all; a check that answers "taken" to
  // everything would pass every collision test ever written and let nobody sign up.
  it('says a genuinely new name is free', async () => {
    const service = makeService(['siti hassan rajab', 'salama'])

    expect(await service.isUsernameTaken('mwajuma')).toBe(false)
  })

  it('catches the same name in a different case', async () => {
    const service = makeService(['siti hassan rajab'])

    expect(await service.isUsernameTaken('Siti Hassan Rajab')).toBe(true)
  })

  it('catches a stored name whose case differs from the typed one', async () => {
    const service = makeService(['MArafa'])

    expect(await service.isUsernameTaken('marafa')).toBe(true)
  })

  it('still catches an exact match', async () => {
    const service = makeService(['salama'])

    expect(await service.isUsernameTaken('salama')).toBe(true)
  })

  it('ignores surrounding whitespace on the typed name', async () => {
    const service = makeService(['asaada'])

    expect(await service.isUsernameTaken('  Asaada ')).toBe(true)
  })

  it('answers false for an empty name rather than matching everything', async () => {
    const service = makeService(['salama'])

    expect(await service.isUsernameTaken('')).toBe(false)
    expect(await service.isUsernameTaken(null)).toBe(false)
  })

  it('survives a user row with no username', async () => {
    const service: any = Object.create(UserService.prototype)
    service.usersDb = { allDocs: async () => ({ rows: [{ doc: {} }, { doc: { username: 'salama' } }] }) }

    expect(await service.isUsernameTaken('Salama')).toBe(true)
  })

})

describe('doesUserExist stays EXACT — it gates login, not registration', () => {

  // If this ever starts folding case, sign-in breaks: the existence check would admit a spelling
  // that `confirmPassword` and `getUserAccount` then fail to resolve.
  it('does not match a different case', async () => {
    const service = makeService(['siti hassan rajab'])

    expect(await service.doesUserExist('Siti Hassan Rajab')).toBe(false)
    expect(await service.doesUserExist('siti hassan rajab')).toBe(true)
  })

})
