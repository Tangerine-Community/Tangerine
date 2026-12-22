/**
 * The server-side password gate. The point of these tests is that the API can no longer be talked
 * into accepting a password the client UI would refuse: strength is enforced where the password is
 * SET, not merely advertised by /configuration/passwordPolicyConfig.
 */
const OLD_ENV = process.env.T_PASSWORD_POLICY

describe('validatePassword', () => {
  afterEach(() => {
    if (OLD_ENV === undefined) delete process.env.T_PASSWORD_POLICY
    else process.env.T_PASSWORD_POLICY = OLD_ENV
    jest.resetModules()
  })

  const load = () => require('./password-policy').validatePassword

  it('accepts a password meeting the default policy (>=8, upper+lower+digit)', () => {
    delete process.env.T_PASSWORD_POLICY
    jest.resetModules()
    expect(load()('Abcdef12').ok).toBe(true)
  })

  it('rejects a password that is too short even if complex', () => {
    delete process.env.T_PASSWORD_POLICY
    jest.resetModules()
    expect(load()('Ab1').ok).toBe(false)
  })

  it('rejects a long password missing a character class', () => {
    delete process.env.T_PASSWORD_POLICY
    jest.resetModules()
    expect(load()('alllowercase').ok).toBe(false)   // no upper, no digit
    expect(load()('ALLUPPER123').ok).toBe(false)    // no lower
    expect(load()('NoDigitsHere').ok).toBe(false)   // no digit
  })

  it('reports missing/empty as password_too_short, present-but-weak as password_policy', () => {
    delete process.env.T_PASSWORD_POLICY
    jest.resetModules()
    const v = load()
    expect(v('').reason).toBe('password_too_short')
    expect(v(undefined).reason).toBe('password_too_short')
    expect(v(null).reason).toBe('password_too_short')
    expect(v('weak').reason).toBe('password_policy')
  })

  it('honours a custom T_PASSWORD_POLICY env (min 4, any chars)', () => {
    process.env.T_PASSWORD_POLICY = '.{4,}'
    jest.resetModules()
    const v = require('./password-policy').validatePassword
    expect(v('abcd').ok).toBe(true)
    expect(v('ab').ok).toBe(false)
  })

  it('checks against the default rule when the env policy regex is malformed (owner 2026-12-15)', () => {
    process.env.T_PASSWORD_POLICY = '(' // invalid regex
    jest.resetModules()
    const v = require('./password-policy').validatePassword
    const out = v('anything-at-all')
    expect(out.ok).toBe(false)
    expect(out.reason).toBe('password_policy')
    expect(v('Abcdef12').ok).toBe(true)
  })
})
