/**
 * The web-session signing secret must survive a server restart. Resolution mirrors device-credential.js:
 * env var, then persisted file, then ephemeral with a loud warning (env-only would still rotate in develop.sh/test.sh).
 * Each test reloads the module with jest.resetModules(): that is the simulated restart.
 */
const fs = require('fs')
const os = require('os')
const path = require('path')

const ENV_KEYS = ['T_SESSION_JWT_SECRET', 'T_SESSION_JWT_SECRET_FILE']

let tmpDir
let saved

const loadFresh = () => {
  jest.resetModules()
  return require('./auth-utils.js')
}

const claims = { username: 'operator', permissions: {} }

beforeEach(() => {
  saved = {}
  for (const k of ENV_KEYS) { saved[k] = process.env[k]; delete process.env[k] }
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'session-secret-'))
})

afterEach(() => {
  for (const k of ENV_KEYS) {
    if (saved[k] === undefined) { delete process.env[k] } else { process.env[k] = saved[k] }
  }
  fs.rmSync(tmpDir, { recursive: true, force: true })
})

describe('web-session secret survives a restart', () => {
  it('verifies a token across a reload when T_SESSION_JWT_SECRET is set', () => {
    process.env.T_SESSION_JWT_SECRET = 'a-configured-secret-that-is-long-enough-to-be-real'
    const token = loadFresh().createLoginJWT(claims)
    // The restart.
    expect(loadFresh().verifyJWT(token)).toBe(true)
  })

  it('verifies a token across a reload using the persisted file when no env var is set', () => {
    process.env.T_SESSION_JWT_SECRET_FILE = path.join(tmpDir, '.session-jwt-secret')
    const token = loadFresh().createLoginJWT(claims)
    expect(loadFresh().verifyJWT(token)).toBe(true)
  })

  it('persists the generated secret to the file so the NEXT process reuses it', () => {
    const file = path.join(tmpDir, '.session-jwt-secret')
    process.env.T_SESSION_JWT_SECRET_FILE = file
    loadFresh().createLoginJWT(claims)
    expect(fs.existsSync(file)).toBe(true)
    expect(fs.readFileSync(file, 'utf8').trim().length).toBeGreaterThan(0)
  })

  // THE ADMIT CASE'S MIRROR: a fix that made verifyJWT always true would pass every test above.
  // A token signed with a different secret must still be refused.
  it('still refuses a token signed with a different secret', () => {
    process.env.T_SESSION_JWT_SECRET = 'secret-one-which-is-plenty-long-for-this-test'
    const token = loadFresh().createLoginJWT(claims)
    process.env.T_SESSION_JWT_SECRET = 'secret-two-which-is-also-plenty-long-for-this'
    expect(loadFresh().verifyJWT(token)).toBe(false)
  })

  it('still refuses a garbage token', () => {
    process.env.T_SESSION_JWT_SECRET = 'a-configured-secret-that-is-long-enough-to-be-real'
    expect(loadFresh().verifyJWT('not.a.jwt')).toBe(false)
  })

  // decodeJWT shares the secret, so it must survive the same restart -- is-authenticated.js calls
  // verifyJWT and then decodeJWT, and a mismatch between them would admit a session with no user.
  it('decodes the payload across a reload too', () => {
    process.env.T_SESSION_JWT_SECRET_FILE = path.join(tmpDir, '.session-jwt-secret')
    const token = loadFresh().createLoginJWT(claims)
    expect(loadFresh().decodeJWT(token).username).toBe('operator')
  })
})
