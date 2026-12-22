/**
 * The one password rule shared by the server, the tablet and the editor (`shared/identity/password-rule.js`).
 * Settings (length, upper and lower case, number, special character) become one regex.
 */
const {
  DEFAULT_POLICY, DEFAULT_SETTINGS, MIN_LENGTH_FLOOR,
  policyCompiles, usablePolicy, passwordMeetsPolicy,
  policyFromSettings, settingsFromPolicy, recipeFromSettings
} = require('../../shared/identity/password-rule.js')

describe('shared password rule', () => {
  it('the default settings give exactly the default regex every content set ships', () => {
    expect(DEFAULT_SETTINGS).toEqual({ minLength: 8, upperAndLower: true, number: true, special: false })
    expect(policyFromSettings(DEFAULT_SETTINGS)).toBe(DEFAULT_POLICY)
    expect(DEFAULT_POLICY).toBe('(?=.*\\d)(?=.*[a-z])(?=.*[A-Z]).{8,}')
    expect(MIN_LENGTH_FLOOR).toBe(8)
  })

  const cases = [
    { settings: { minLength: 8, upperAndLower: false, number: false, special: false }, pass: ['abcdefgh'], fail: ['abcdefg'] },
    { settings: { minLength: 10, upperAndLower: true, number: false, special: false }, pass: ['Abcdefghij'], fail: ['abcdefghij', 'ABCDEFGHIJ', 'Abcdefghi'] },
    { settings: { minLength: 8, upperAndLower: false, number: true, special: false }, pass: ['abcdefg1'], fail: ['abcdefgh'] },
    { settings: { minLength: 8, upperAndLower: false, number: false, special: true }, pass: ['abcdefg!', 'abc defg'], fail: ['abcdefg1'] },
    { settings: { minLength: 12, upperAndLower: true, number: true, special: true }, pass: ['Abcdefghij1!'], fail: ['Abcdefghij12', 'abcdefghij1!', 'Abcdefgh1!'] }
  ]
  cases.forEach(({ settings, pass, fail }) => {
    it(`settings ${JSON.stringify(settings)} admit ${pass} and refuse ${fail}, and read back unchanged`, () => {
      const policy = policyFromSettings(settings)
      expect(policyCompiles(policy)).toBe(true)
      pass.forEach(pw => expect(passwordMeetsPolicy(pw, policy)).toBe(true))
      fail.forEach(pw => expect(passwordMeetsPolicy(pw, policy)).toBe(false))
      expect(settingsFromPolicy(policy)).toEqual(settings)
    })
  })

  it('reads the settings back from the default regex, and gives null for a hand-written regex', () => {
    expect(settingsFromPolicy(DEFAULT_POLICY)).toEqual(DEFAULT_SETTINGS)
    expect(settingsFromPolicy('.{4,}')).toEqual({ minLength: 4, upperAndLower: false, number: false, special: false })
    expect(settingsFromPolicy('^.{4,}$')).toBe(null)
    expect(settingsFromPolicy('^[0-9]{4}$')).toBe(null)
    expect(settingsFromPolicy('')).toBe(null)
    expect(settingsFromPolicy(undefined)).toBe(null)
  })

  it('a malformed regex is checked as the default rule, never as no rule and never as refuse-all', () => {
    expect(policyCompiles('(')).toBe(false)
    expect(usablePolicy('(')).toBe(DEFAULT_POLICY)
    expect(passwordMeetsPolicy('anything-at-all', '(')).toBe(false)
    expect(passwordMeetsPolicy('Abcdef12', '(')).toBe(true)
  })

  it('an empty rule is off, and a valid regex is used as written', () => {
    expect(usablePolicy('')).toBe('')
    expect(passwordMeetsPolicy('x', '')).toBe(true)
    expect(usablePolicy('.{4,}')).toBe('.{4,}')
    expect(passwordMeetsPolicy('abcd', '.{4,}')).toBe(true)
    expect(passwordMeetsPolicy('abc', '.{4,}')).toBe(false)
  })

  it('describes the settings in one sentence', () => {
    expect(recipeFromSettings(DEFAULT_SETTINGS)).toBe('At least 8 characters, with an uppercase letter, a lowercase letter and a number.')
    expect(recipeFromSettings({ minLength: 10, upperAndLower: false, number: false, special: false })).toBe('At least 10 characters.')
    expect(recipeFromSettings({ minLength: 12, upperAndLower: true, number: true, special: true }))
      .toBe('At least 12 characters, with an uppercase letter, a lowercase letter, a number and a special character such as ! or #.')
    expect(recipeFromSettings({ minLength: 8, upperAndLower: false, number: false, special: true }))
      .toBe('At least 8 characters, with a special character such as ! or #.')
  })
})
