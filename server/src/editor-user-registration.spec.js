/**
 * Editor "Add New User" form: every pattern attribute must compile under the `v` flag
 * (no bare `-` in a character class), and the password policy must be checked client-side.
 */
const fs = require('fs')
const path = require('path')
const { passwordPolicyError } = require('../../editor/src/app/core/auth/_services/password-policy.ts')

const EDITOR_SRC = path.join(__dirname, '../../editor/src')
const REGISTRATION_HTML = path.join(EDITOR_SRC, 'app/core/auth/_components/user-resgistration/user-resgistration.component.html')
// The policy config.defaults.sh ships as T_PASSWORD_POLICY.
const SHIPPED_POLICY = '^(?=.*[a-z])(?=.*[A-Z])(?=.*[0-9])(?=.*[~!@#$%^&\\*()\\-_=+<>,.;:|[\\]{}])(?=.{8,})'

function htmlFiles (dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const full = path.join(dir, entry.name)
    if (entry.isDirectory()) return htmlFiles(full)
    return entry.name.endsWith('.html') ? [full] : []
  })
}

describe('editor input pattern attributes', () => {
  const patterns = htmlFiles(EDITOR_SRC).flatMap(file =>
    [...fs.readFileSync(file, 'utf8').matchAll(/\spattern="([^"]+)"/g)].map(m => ({ file, pattern: m[1] }))
  )

  it('finds the email patterns', () => {
    expect(patterns.length).toBeGreaterThanOrEqual(3)
  })

  it('every pattern compiles with the v flag the browser uses', () => {
    const broken = patterns.filter(({ pattern }) => {
      try { new RegExp(pattern, 'v'); return false } catch (e) { return true }
    }).map(({ file, pattern }) => `${path.relative(EDITOR_SRC, file)}: ${pattern}`)
    expect(broken).toEqual([])
  })

  it('the email pattern admits modern addresses and refuses malformed ones', () => {
    const emails = patterns.filter(p => p.file.includes('_components') && p.file.endsWith('.component.html'))
    expect(new Set(emails.map(p => p.pattern)).size).toBe(1)
    const re = new RegExp(`^(?:${emails[0].pattern})$`, 'v')
    for (const ok of ['first.last@sub-domain.example.org', 'first-last@example.com', 'first+tag@example.com',
      'a@b.ai', 'x@y.es', 'nurse@health.clinic', 'o\'brien@example.co.uk']) {
      expect([ok, re.test(ok)]).toEqual([ok, true])
    }
    for (const bad of ['not-an-email', 'a@b', 'a@b.c', 'a b@c.com', '@example.com', 'a@@b.com']) {
      expect([bad, re.test(bad)]).toEqual([bad, false])
    }
  })
})

describe('passwordPolicyError', () => {
  it('admits a password that meets the shipped policy', () => {
    expect(passwordPolicyError('Abcdef1!', SHIPPED_POLICY)).toBeNull()
  })

  it('flags a password that misses the shipped policy', () => {
    expect(passwordPolicyError('abcdefgh', SHIPPED_POLICY)).toEqual({ passwordPolicy: true })
  })

  it('has no opinion when the server sent no policy or the field is empty', () => {
    expect(passwordPolicyError('x', undefined)).toBeNull()
    expect(passwordPolicyError('', SHIPPED_POLICY)).toBeNull()
  })
})

describe('registration template', () => {
  it('marks the password field when it misses the policy', () => {
    const html = fs.readFileSync(REGISTRATION_HTML, 'utf8')
    expect(html).toMatch(/<mat-error[^>]*password\.errors\?\.passwordPolicy/)
  })
})
