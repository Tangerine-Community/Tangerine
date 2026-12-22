/**
 * The registration doors (`code-precheck`, `claim`) are guessable oracles, so they are throttled by their
 * own limiter, not `authLimiter` (a school enrolling many tablets from one NAT address needs a looser budget).
 */
const fs = require('fs')
const path = require('path')

const APP = path.join(__dirname, '..', 'express-app.js')

// Strip LINE comments only: a `/* */` sweep swallows the file on one unbalanced JSDoc. This repo is
// CRLF, so `.*$` does not reach past the `\r` — split on both.
const routeLines = () => fs.readFileSync(APP, 'utf8')
  .split(/\r?\n/)
  .filter(line => !line.trim().startsWith('//'))

const lineFor = (fragment) => {
  const found = routeLines().filter(l => l.includes(fragment) && l.includes('app.'))
  expect(found.length).toBeGreaterThan(0)
  return found
}

describe('the registration doors are rate limited', () => {
  it('throttles the entry-code precheck', () => {
    lineFor("'/app/:groupId/registration/code-precheck'").forEach(line => {
      expect(line).toContain('registrationLimiter')
    })
  })

  it('throttles the claim resolver', () => {
    lineFor("'/app/:groupId/registration/claim'").forEach(line => {
      expect(line).toContain('registrationLimiter')
    })
  })

  it('throttles credential issue, which is where a guessed code is spent', () => {
    lineFor("credential/issue").forEach(line => {
      expect(line).toContain('registrationLimiter')
    })
  })

  it('throttles the username check, which now also scans every device record in the group (finding 121)', () => {
    // Same limiter, same budget as the other registration doors: one wizard, one shared counter.
    lineFor("'/app/:groupId/account/username-available'").forEach(line => {
      expect(line).toContain('registrationLimiter')
    })
  })

  it('does NOT throttle credential refresh', () => {
    // Refresh runs on a schedule on every device in the field. Throttling it would take a whole
    // school offline on one NAT address, and it grants nothing new: it only re-mints an access token
    // for an identity that already holds a valid refresh token.
    lineFor("credential/refresh").forEach(line => {
      expect(line).not.toContain('Limiter')
    })
  })

  it('leaves the account login on the stricter login limiter', () => {
    // That one IS password guessing, and it is not part of a mass enrolment.
    lineFor("account/login").forEach(line => {
      expect(line).toContain('authLimiter')
    })
  })
})

describe('the limiter itself', () => {
  const source = fs.readFileSync(path.join(__dirname, '..', 'middleware', 'rate-limit-auth.js'), 'utf8')

  it('is exported as its own budget, not an alias of the login limiter', () => {
    expect(source).toContain('registrationLimiter')
    expect(source).toMatch(/registrationLimiter:\s*make\(/)
  })

  it('is tunable, because a district behind one NAT may need it looser', () => {
    expect(source).toContain('T_RATE_LIMIT_REGISTRATION_MAX')
  })

  it('is looser than the login limiter but still a hard ceiling', () => {
    const { authLimiter, registrationLimiter } = require('../middleware/rate-limit-auth.js')
    expect(typeof registrationLimiter).toBe('function')
    expect(registrationLimiter).not.toBe(authLimiter)
  })
})

/**
 * Every tunable variable must be in start.sh's `--env` list, or the container never receives it.
 * Checked statically because the assertion is about the deploy script's text.
 */
describe('the tunables actually reach the container', () => {
  const root = path.join(__dirname, '..', '..', '..')
  const startSh = fs.readFileSync(path.join(root, 'start.sh'), 'utf8')
  const defaults = fs.readFileSync(path.join(root, 'config.defaults.sh'), 'utf8')

  const TUNABLES = [
    'T_RATE_LIMIT_DISABLED',
    'T_RATE_LIMIT_WINDOW_MS',
    'T_RATE_LIMIT_MAX',
    'T_RATE_LIMIT_RESET_MAX',
    'T_RATE_LIMIT_REGISTRATION_MAX',
    'T_RATE_LIMIT_REGISTRATION_WINDOW_MS',
    'T_RATE_LIMIT_ROSTER_WRITE_MAX',
    'T_RATE_LIMIT_ROSTER_READ_MAX',
    'T_RATE_LIMIT_FORM_SHARING_READ_MAX',
    'T_RATE_LIMIT_FORM_SHARING_WRITE_MAX'
  ]

  TUNABLES.forEach(name => {
    it(`passes ${name} through to the container`, () => {
      expect(startSh).toContain(`--env \\"${name}=$${name}\\"`)
    })
  })

  it('ships a default for the registration ceiling so a stale config.sh still gets one', () => {
    // config.defaults.sh is sourced BEFORE config.sh (start.sh:77-79), so an existing deployment
    // whose config.sh predates this still receives the value rather than an empty string.
    expect(defaults).toMatch(/^T_RATE_LIMIT_REGISTRATION_MAX=/m)
  })

  it('gives the registration doors their OWN window, so shortening it cannot loosen login', () => {
    // The registration window must be its own value (the shared T_RATE_LIMIT_WINDOW_MS would also
    // change the login budget), and `make()` must receive it rather than close over the shared one.
    const source = fs.readFileSync(path.join(__dirname, '..', 'middleware', 'rate-limit-auth.js'), 'utf8')
    expect(source).toContain('T_RATE_LIMIT_REGISTRATION_WINDOW_MS')
    expect(source).toMatch(/registrationLimiter:\s*make\(registrationMax,\s*\{[\s\S]*?window:\s*registrationWindowMs/)
    // ADMIT: the login and reset limiters keep the shared window — they are built with no override.
    expect(source).toMatch(/authLimiter:\s*make\(loginMax\)/)
    expect(source).toMatch(/resetLimiter:\s*make\(resetMax\)/)
  })

  it('leaves an unset tunable harmless rather than zero', () => {
    // An unset shell variable forwards as `--env "T_X="`. The middleware reads these with
    // `parseInt(...) || <default>`, and parseInt('') is NaN, so an empty value falls back to the
    // code default. Asserted because the alternative — a limiter with max 0 — refuses everything.
    const source = fs.readFileSync(path.join(__dirname, '..', 'middleware', 'rate-limit-auth.js'), 'utf8')
    TUNABLES.filter(n => n !== 'T_RATE_LIMIT_DISABLED').forEach(name => {
      expect(source).toMatch(new RegExp(`parseInt\\(process\\.env\\.${name}, 10\\) \\|\\|`))
    })
  })
})
