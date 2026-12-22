/**
 * The group's own password policy (app-config.json) is the authority for device accounts; `T_PASSWORD_POLICY`
 * remains the fallback and governs web users. Absent and empty differ: an unreadable or key-less
 * app-config falls back to the env, an explicit empty string means any non-empty password.
 */

const OLD_ENV = process.env.T_PASSWORD_POLICY

// config.sh's real policy: upper + lower + digit + SYMBOL + 8. This is the string that refused her.
const SYMBOL_POLICY = '^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[~!@#$%^&\\*()\\-_=+<>,.;:|[\\]{}])(?=.{8,})'
// The strong policy every shipped app-config carries, and what the editor screen writes: no symbol.
const APP_CONFIG_POLICY = '(?=.*\\d)(?=.*[a-z])(?=.*[A-Z]).{8,}'

const files = new Map()
jest.mock('fs-extra', () => ({
  readFile: async (p) => {
    const key = String(p).replace(/\\/g, '/')
    if (!files.has(key)) { const e = new Error('ENOENT'); e.code = 'ENOENT'; throw e }
    return files.get(key)
  }
}))

const GROUP = 'group-test'
const CONFIG_PATH = `/tangerine/groups/${GROUP}/client/app-config.json`

const setGroupAppConfig = (obj) => files.set(CONFIG_PATH, JSON.stringify(obj))

describe('validatePassword with an explicit policy', () => {
  beforeEach(() => { files.clear(); jest.resetModules() })
  afterEach(() => {
    if (OLD_ENV === undefined) delete process.env.T_PASSWORD_POLICY
    else process.env.T_PASSWORD_POLICY = OLD_ENV
  })

  const load = () => require('./password-policy').validatePassword

  it('uses the policy it is HANDED, not the env', () => {
    process.env.T_PASSWORD_POLICY = SYMBOL_POLICY
    jest.resetModules()
    const v = load()
    // The exact live case: refused by the env, accepted by the group's own string.
    expect(v('Qwerty12').ok).toBe(false)
    expect(v('Qwerty12', APP_CONFIG_POLICY).ok).toBe(true)
  })

  it('still falls back to the env when handed undefined or null', () => {
    process.env.T_PASSWORD_POLICY = SYMBOL_POLICY
    jest.resetModules()
    const v = load()
    expect(v('Qwerty12', undefined).ok).toBe(false)
    expect(v('Qwerty12', null).ok).toBe(false)
    expect(v('Qwerty12!', undefined).ok).toBe(true)
  })

  it('treats an EMPTY handed policy as the group turning the policy off', () => {
    process.env.T_PASSWORD_POLICY = SYMBOL_POLICY
    jest.resetModules()
    const v = load()
    expect(v('abc', '').ok).toBe(true)
    // ...but never as "no password at all". Empty stays password_too_short, or the accounts store
    // fills with password-less rows that `accountLogin` would then have to refuse by luck.
    expect(v('', '').ok).toBe(false)
    expect(v('', '').reason).toBe('password_too_short')
    expect(v(undefined, '').reason).toBe('password_too_short')
  })

  it('checks against the default rule when the GROUP policy regex is malformed, exactly as for the env', () => {
    delete process.env.T_PASSWORD_POLICY
    jest.resetModules()
    const out = load()('anything-at-all', '(')
    expect(out.ok).toBe(false)
    expect(out.reason).toBe('password_policy')
    expect(load()('Abcdef12', '(').ok).toBe(true)
  })
})

describe('groupPasswordPolicy', () => {
  beforeEach(() => { files.clear(); jest.resetModules() })

  const load = () => require('./password-policy').groupPasswordPolicy

  it('reads passwordPolicy out of the group app-config the editor writes', async () => {
    setGroupAppConfig({ passwordPolicy: APP_CONFIG_POLICY, appName: 'Tangerine' })
    expect(await load()(GROUP)).toBe(APP_CONFIG_POLICY)
  })

  it('returns the empty string when the group set no_password_policy', async () => {
    setGroupAppConfig({ passwordPolicy: '' })
    expect(await load()(GROUP)).toBe('')
  })

  it('returns undefined - NOT empty - when the file is missing or unparseable', async () => {
    expect(await load()(GROUP)).toBeUndefined()
    files.set(CONFIG_PATH, 'not json at all {')
    jest.resetModules()
    expect(await load()(GROUP)).toBeUndefined()
  })

  it('returns undefined when the key is absent, so older content keeps the env policy', async () => {
    setGroupAppConfig({ appName: 'Tangerine' })
    expect(await load()(GROUP)).toBeUndefined()
  })

  it('returns undefined for a non-string passwordPolicy rather than coercing one', async () => {
    setGroupAppConfig({ passwordPolicy: 12 })
    expect(await load()(GROUP)).toBeUndefined()
  })

  it('never throws, and reads nothing, for an unsafe group id', async () => {
    setGroupAppConfig({ passwordPolicy: APP_CONFIG_POLICY })
    expect(await load()('../../etc')).toBeUndefined()
  })
})

describe('validatePasswordForGroup', () => {
  beforeEach(() => { files.clear(); jest.resetModules() })
  afterEach(() => {
    if (OLD_ENV === undefined) delete process.env.T_PASSWORD_POLICY
    else process.env.T_PASSWORD_POLICY = OLD_ENV
  })

  it('accepts the password the GROUP allows and the env would refuse', async () => {
    process.env.T_PASSWORD_POLICY = SYMBOL_POLICY
    setGroupAppConfig({ passwordPolicy: APP_CONFIG_POLICY })
    jest.resetModules()
    const v = require('./password-policy').validatePasswordForGroup
    expect((await v(GROUP, 'Qwerty12')).ok).toBe(true)
  })

  it('is not a bypass - a password the GROUP refuses is still refused', async () => {
    delete process.env.T_PASSWORD_POLICY
    setGroupAppConfig({ passwordPolicy: APP_CONFIG_POLICY })
    jest.resetModules()
    const v = require('./password-policy').validatePasswordForGroup
    const out = await v(GROUP, 'qwerty')
    expect(out.ok).toBe(false)
    expect(out.reason).toBe('password_policy')
  })

  it('falls back to the env for a group with no app-config of its own', async () => {
    process.env.T_PASSWORD_POLICY = '.{4,}'
    jest.resetModules()
    const v = require('./password-policy').validatePasswordForGroup
    expect((await v(GROUP, 'abcd')).ok).toBe(true)
    expect((await v(GROUP, 'ab')).ok).toBe(false)
  })
})

describe('effectivePasswordPolicyForGroup', () => {
  const OLD_RECIPE = process.env.T_PASSWORD_RECIPE
  beforeEach(() => { files.clear(); jest.resetModules() })
  afterEach(() => {
    if (OLD_ENV === undefined) delete process.env.T_PASSWORD_POLICY
    else process.env.T_PASSWORD_POLICY = OLD_ENV
    if (OLD_RECIPE === undefined) delete process.env.T_PASSWORD_RECIPE
    else process.env.T_PASSWORD_RECIPE = OLD_RECIPE
  })
  const load = () => require('./password-policy')

  it('returns the group policy and recipe when the group set one', async () => {
    process.env.T_PASSWORD_POLICY = SYMBOL_POLICY
    process.env.T_PASSWORD_RECIPE = 'env recipe'
    setGroupAppConfig({ passwordPolicy: APP_CONFIG_POLICY, passwordRecipe: 'group recipe' })
    expect(await load().effectivePasswordPolicyForGroup(GROUP)).toEqual({ passwordPolicy: APP_CONFIG_POLICY, passwordRecipe: 'group recipe' })
  })

  it('returns an empty policy when the group turned it off', async () => {
    process.env.T_PASSWORD_POLICY = SYMBOL_POLICY
    setGroupAppConfig({ passwordPolicy: '' })
    expect((await load().effectivePasswordPolicyForGroup(GROUP)).passwordPolicy).toBe('')
  })

  it('returns the env policy and recipe when the group has no opinion', async () => {
    process.env.T_PASSWORD_POLICY = SYMBOL_POLICY
    process.env.T_PASSWORD_RECIPE = 'env recipe'
    setGroupAppConfig({ appName: 'Tangerine' })
    expect(await load().effectivePasswordPolicyForGroup(GROUP)).toEqual({ passwordPolicy: SYMBOL_POLICY, passwordRecipe: 'env recipe' })
  })

  it('returns the default policy with a non-empty recipe when neither group nor env has one', async () => {
    delete process.env.T_PASSWORD_POLICY
    delete process.env.T_PASSWORD_RECIPE
    const out = await load().effectivePasswordPolicyForGroup(GROUP)
    expect(out.passwordPolicy).toBe(load().DEFAULT_POLICY)
    expect(out.passwordRecipe.length).toBeGreaterThan(0)
  })

  it('sends the default rule and recipe to tablets when the group or env regex does not compile', async () => {
    process.env.T_PASSWORD_RECIPE = 'env recipe'
    setGroupAppConfig({ passwordPolicy: '(', passwordRecipe: 'group recipe' })
    const fromGroup = await load().effectivePasswordPolicyForGroup(GROUP)
    expect(fromGroup).toEqual({ passwordPolicy: load().DEFAULT_POLICY, passwordRecipe: load().DEFAULT_RECIPE })
    process.env.T_PASSWORD_POLICY = '('
    setGroupAppConfig({ appName: 'Tangerine' })
    expect(await load().effectivePasswordPolicyForGroup(GROUP)).toEqual(fromGroup)
  })

  it('agrees with validatePasswordForGroup on what it refuses', async () => {
    process.env.T_PASSWORD_POLICY = SYMBOL_POLICY
    const { effectivePasswordPolicyForGroup, validatePasswordForGroup } = load()
    const { passwordPolicy } = await effectivePasswordPolicyForGroup(GROUP)
    expect(new RegExp(passwordPolicy).test('Qwerty12')).toBe(false)
    expect((await validatePasswordForGroup(GROUP, 'Qwerty12')).ok).toBe(false)
  })
})
