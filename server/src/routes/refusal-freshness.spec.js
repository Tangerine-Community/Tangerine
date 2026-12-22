/**
 * A cached stale refusal must not keep the login screen asking for a code: `shouldAskForCode` re-attempts the
 * credential before reading the stored refusal, and `isRefusalFresh` ages stale refusals out. The pure function is in
 * `shared/sync/refusal-door.js`; client behaviours are pinned by reading source (karma cannot reach the service: import cycle).
 */
const fs = require('fs')
const path = require('path')
const { isRefusalFresh, REFUSAL_MAX_AGE_MS, refusalDoorFor } = require('../../../shared/sync/refusal-door.js')

const NOW = 1756300000000

describe('a stored refusal has an age', () => {
  it('believes one from this sitting', () => {
    expect(isRefusalFresh({ at: NOW - 60 * 1000, error: 'registration_code_required' }, NOW)).toBe(true)
  })

  it('does not believe one older than the bound', () => {
    expect(isRefusalFresh({ at: NOW - REFUSAL_MAX_AGE_MS - 1 }, NOW)).toBe(false)
  })

  it('does not believe one exactly at the bound, so the edge is not a maybe', () => {
    expect(isRefusalFresh({ at: NOW - REFUSAL_MAX_AGE_MS }, NOW)).toBe(false)
  })

  it.each([
    ['nothing stored', null],
    ['undefined', undefined],
    ['a record with no timestamp', { error: 'sign_in_required' }],
    ['a zero timestamp', { at: 0, error: 'sign_in_required' }],
    ['a non-numeric timestamp', { at: '1756300000000' }]
  ])('does not believe %s', (_label, refusal) => {
    expect(isRefusalFresh(refusal, NOW)).toBe(false)
  })

  it('does not believe a timestamp in the future, which is a clock that moved', () => {
    // Tablets get re-dated by hand and by the network. Treating a future stamp as fresh would make
    // that refusal immortal, which is the one outcome worse than dropping it early.
    expect(isRefusalFresh({ at: NOW + 60 * 1000 }, NOW)).toBe(false)
  })

  it('is a bound in hours, not days — a refusal must not outlive the visit that caused it', () => {
    expect(REFUSAL_MAX_AGE_MS).toBeGreaterThanOrEqual(10 * 60 * 1000)
    expect(REFUSAL_MAX_AGE_MS).toBeLessThanOrEqual(6 * 60 * 60 * 1000)
  })

  it('leaves the door table alone: freshness is a separate question from which door', () => {
    // Both halves have to hold for a prompt to appear, and neither may quietly absorb the other.
    expect(refusalDoorFor('registration_code_required')).toBe('code')
    expect(refusalDoorFor('sign_in_required')).toBe('sign-in')
  })
})

describe('the client decides the prompt on what the server says now', () => {
  const read = (p) => fs.readFileSync(path.join(__dirname, '..', '..', '..', 'client', 'src', 'app', p), 'utf8')

  it('the service ignores a stale refusal when it names the door', () => {
    const source = read(path.join('sync', 'improved-credential.service.ts'))
    expect(source).toMatch(/isRefusalFresh/)
    const body = source.slice(source.indexOf('async refusalDoor'))
    const guard = body.indexOf('isRefusalFresh')
    const answer = body.indexOf('return refusalDoorFor')
    expect(guard).toBeGreaterThan(-1)
    // The guard must come BEFORE the answer, or it is decoration.
    expect(guard).toBeLessThan(answer)
  })

  it('the login screen re-attempts a credential BEFORE it reads the refusal', () => {
    // This is the half that actually fixed the live case. If these two ever swap order the screen is
    // back to reporting a door that may already be gone, and nothing else in the suite would notice.
    const source = read(path.join('core', 'auth', 'login', 'login.component.ts'))
    const start = source.indexOf('async shouldAskForCode')
    expect(start).toBeGreaterThan(-1)
    const body = source.slice(start, start + 1600)
    const reattempt = body.indexOf('ensureCredential')
    const readDoor = body.indexOf('refusalDoor')
    expect(reattempt).toBeGreaterThan(-1)
    expect(readDoor).toBeGreaterThan(-1)
    expect(reattempt).toBeLessThan(readDoor)
  })
})
