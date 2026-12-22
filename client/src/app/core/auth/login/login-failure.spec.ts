import { loginFailureMessage, loginErrorMessage } from './login-failure'

/**
 * Finding 71 — every refusal said the same thing, and it was the thing that would not work.
 */
describe('loginFailureMessage — finding 71', () => {

  it('REGRESSION: an unknown username and a wrong password do NOT say the same thing', () => {
    // The whole finding in one assertion. One sentence for two causes is what sent a teacher who had
    // mistyped her username back to her password over and over.
    expect(loginFailureMessage(true)).not.toBe(loginFailureMessage(false))
  })

  it('names the password when the account exists on this device', () => {
    expect(loginFailureMessage(true).toLowerCase()).toContain('password')
  })

  it('names the username when no such account is on this device', () => {
    const message = loginFailureMessage(false).toLowerCase()
    expect(message).toContain('username')
    // And says what to do instead of retrying: register the device.
    expect(message).toContain('register')
  })

  it('a store that threw is a third thing again, and does not blame the credentials', () => {
    const message = loginErrorMessage().toLowerCase()
    expect(message).not.toContain('password')
    expect(message).not.toBe(loginFailureMessage(true).toLowerCase())
    expect(message).not.toBe(loginFailureMessage(false).toLowerCase())
  })

  it('ADMIT CASE: every message is non-empty', () => {
    // A missing translation key that resolved to '' would leave the screen silent, which is the
    // other half of the finding — a refusal with no message at all.
    expect(loginFailureMessage(true).length).toBeGreaterThan(0)
    expect(loginFailureMessage(false).length).toBeGreaterThan(0)
    expect(loginErrorMessage().length).toBeGreaterThan(0)
  })
})
