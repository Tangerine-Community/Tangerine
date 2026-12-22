/**
 * The wizard's client-side decisions about registering without a code (registration-gate.ts): the tablet
 * must not offer or act on a door the server will not open.
 * A typed code is checked online, never later: offline, only "I don't have a code" registers. ts-jest imports the client TS directly.
 */
const { noCodeOffered, noCodeOn, codeStepAction, registerDecision } = require('../../../client/src/app/core/auth/self-registration/registration-gate.ts')

describe('noCodeOn', () => {

  it('is on only when the switch is on and offered', () => {
    expect(noCodeOn(true, true)).toBe(true)
  })

  it('is off when the switch is on but no longer offered', () => {
    expect(noCodeOn(true, false)).toBe(false)
  })

  it('is off when the switch is off', () => {
    expect(noCodeOn(false, true)).toBe(false)
  })
})

describe('noCodeOffered', () => {

  it('is not offered before the group settings are known, whatever the default says', () => {
    expect(noCodeOffered(false, false, false, false)).toBe(false)
  })

  it('is offered once the settings say no code is required', () => {
    expect(noCodeOffered(true, false, false, false)).toBe(true)
  })

  it('is not offered when the group requires a code', () => {
    expect(noCodeOffered(true, true, false, false)).toBe(false)
  })

  it('is not offered in claim mode or on the second-device offer', () => {
    expect(noCodeOffered(true, false, true, false)).toBe(false)
    expect(noCodeOffered(true, false, false, true)).toBe(false)
  })
})

describe('codeStepAction: what Next does on the code step', () => {
  const base = { codeRequired: false, claimMode: false, precheck: 'idle', codeTyped: false, claimError: false, noCode: false }
  const rows = [
    // [label, overrides, action]
    ['a resolved claim (personal QR or claim-by-field) goes on', { claimMode: true, precheck: 'accepted', codeTyped: true }, 'next'],
    ['a code the server accepted goes on, open group', { precheck: 'accepted', codeTyped: true }, 'next'],
    ['a code the server accepted goes on, closed group', { codeRequired: true, precheck: 'accepted', codeTyped: true }, 'next'],
    ['a typed code checked while offline asks to check again, open group', { precheck: 'offline', codeTyped: true }, 'check_again'],
    ['a typed code checked while offline asks to check again, closed group', { codeRequired: true, precheck: 'offline', codeTyped: true }, 'check_again'],
    ['a typed code not yet checked asks to check', { precheck: 'idle', codeTyped: true }, 'check_again'],
    ['a code being checked waits', { precheck: 'checking', codeTyped: true }, 'blocked'],
    ['a code the server refused stops', { precheck: 'invalid', codeTyped: true }, 'blocked'],
    ['a claim error stops', { precheck: 'idle', codeTyped: true, claimError: true }, 'blocked'],
    ['a typed value that is no group code stops', { precheck: 'pending', codeTyped: true }, 'blocked'],
    ['an empty box on a closed group stops, online or offline', { codeRequired: true, precheck: 'offline' }, 'blocked'],
    ['an empty box on an open group stops until I don\'t have a code is chosen', { precheck: 'idle' }, 'blocked'],
    ['an empty box on an open group stops offline too', { precheck: 'offline' }, 'blocked'],
    ['I don\'t have a code on an open group goes on code-less', { precheck: 'idle', noCode: true }, 'next'],
    ['I don\'t have a code on an open group goes on code-less offline', { precheck: 'offline', noCode: true }, 'next'],
    ['I don\'t have a code on a closed group stops', { codeRequired: true, precheck: 'idle', noCode: true }, 'blocked']
  ]
  rows.forEach(([label, overrides, action]) => {
    it(`${label}: ${action}`, () => {
      expect(codeStepAction({ ...base, ...overrides })).toBe(action)
    })
  })
})

describe('registerDecision: the server\'s live answer at Register', () => {
  const rows = [
    ['a closed group with nothing presented is refused', 'code_required', false, false, 'refused'],
    ['a code the server no longer accepts is refused', 'invalid', true, false, 'refused'],
    ['a typed code offline needs a connection, open group', 'offline', true, false, 'needs_connection'],
    ['a typed code offline needs a connection, closed group', 'offline', true, true, 'needs_connection'],
    ['a closed group offline needs a connection even code-less', 'offline', false, true, 'needs_connection'],
    ['an open group code-less offline registers offline', 'offline', false, false, 'offline'],
    ['a valid code registers online', 'accepted', true, true, 'online'],
    ['an open group code-less online registers online', 'pending', false, false, 'online']
  ]
  rows.forEach(([label, precheck, codeTyped, codeRequired, decision]) => {
    it(`${label}: ${decision}`, () => {
      expect(registerDecision(precheck, codeTyped, codeRequired)).toBe(decision)
    })
  })
})

describe('the wizard opens on the code step for every group', () => {
  const fs = require('fs')
  const path = require('path')
  const component = fs.readFileSync(path.join(__dirname, '..', '..', '..', 'client', 'src', 'app', 'core', 'auth',
    'self-registration', 'self-registration.component.ts'), 'utf8')

  it('starts at step 1', () => {
    expect(component).toMatch(/^\s*step = 1\s*$/m)
  })

  it('has no path that skips the code step for an Open group', () => {
    expect(component).not.toContain('startStep')
  })
})
