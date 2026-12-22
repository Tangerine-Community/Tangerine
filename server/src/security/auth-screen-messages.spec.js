/**
 * Source scans (not behaviour tests) of the client's markup and strings: an error must render next to its input,
 * and refusals must not all say the same thing. A server Jest spec can read client source with `fs`.
 */

const fs = require('fs')
const path = require('path')

const CLIENT = path.join(__dirname, '..', '..', '..', 'client', 'src', 'app')
const read = p => fs.readFileSync(path.join(CLIENT, p), 'utf8')

describe('finding 71 — the username error has to sit under the username field', () => {
  const html = read(path.join('core', 'auth', 'self-registration', 'self-registration.component.html'))

  it('REGRESSION: the `usernameError` span comes BEFORE the email input', () => {
    // The finding: it used to live in the `precheck-feedback` block below the email field, so an
    // invalid username disabled NEXT while its explanation rendered past the username hint, past the
    // whole email input and past the email hint. The teacher saw a button that had stopped working.
    const error = html.indexOf('*ngIf="usernameError"')
    const email = html.indexOf('type="email"')
    expect(error).toBeGreaterThan(-1)
    expect(email).toBeGreaterThan(-1)
    expect(error).toBeLessThan(email)
  })

  it('REGRESSION: the "already used on this device" span does too', () => {
    const taken = html.indexOf("That username is already used on this device.")
    const email = html.indexOf('type="email"')
    expect(taken).toBeGreaterThan(-1)
    expect(taken).toBeLessThan(email)
  })

  it('ADMIT CASE: every condition that disables NEXT still renders something', () => {
    // A control that blocks with no explanation is the finding. `!username.trim()` is the one
    // exception and is deliberate — an untouched field is not a mistake.
    const nextButton = html.slice(html.indexOf('[disabled]="advancing || !username.trim()'))
    const gate = nextButton.slice(0, nextButton.indexOf('>'))
    for (const condition of ['usernameError', 'usernameTaken', 'usernameTakenOnServer']) {
      expect(gate).toContain(condition)
      // …and each one has at least one `*ngIf` in the template that shows the teacher why.
      expect(html).toContain(`*ngIf="${condition}`)
    }
  })

  it('the server-collision box stays where it is — it is a form, not a field error', () => {
    // Deliberately NOT moved: it carries its own input and button, and hoisting it between the
    // username field and its hint would push the rest of the step off a phone screen.
    const box = html.indexOf('collision-box')
    const email = html.indexOf('type="email"')
    expect(box).toBeGreaterThan(email)
  })
})

describe('finding 71 — one refusal, one sentence', () => {
  const login = read(path.join('core', 'auth', 'login', 'login.component.ts'))

  it('REGRESSION: the login screen no longer answers "Login Unsuccesful" to everything', () => {
    // Two causes — no such account on this device, and a password that did not match — used to share
    // one sentence, and it was the password one. A teacher who mistyped her username retried the one
    // thing that was already correct.
    expect(login).not.toContain("_TRANSLATE('Login Unsuccesful')")
    expect(login).toContain('loginFailureMessage(')
    expect(login).toContain('loginErrorMessage()')
  })

  it('the failure branch asks whether the account exists before it chooses', () => {
    // The message is only honest if something distinguished the two cases. One local read, on the
    // failure path only.
    expect(login).toContain('doesUserExist(this.user.username)')
  })
})
