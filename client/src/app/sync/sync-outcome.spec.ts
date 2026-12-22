import { syncOutcomeOf } from './sync-outcome'

/**
 * Finding 78 — a sync the server refused was reported to the teacher as a success.
 *
 * Pure function, no TestBed: the rule is what is under test, not the component that renders it.
 */
describe('syncOutcomeOf — finding 78', () => {

  it('ADMIT CASE: a clean improved sync is a success, and so is the legacy `true`', () => {
    // The point of the whole thing. A rule that answered "not successful" to everything would pass
    // every refusal assertion below and tell every teacher her sync failed.
    expect(syncOutcomeOf({ pulled: 12, pushed: 3 })).toEqual({ ok: true })
    expect(syncOutcomeOf({ pulled: 0, pushed: 0 })).toEqual({ ok: true })
    expect(syncOutcomeOf(true)).toEqual({ ok: true })
  })

  it('REGRESSION: a blocked user\'s lockout result is NOT a success', () => {
    // Exactly what `handleUserLockout` resolves: truthy, 0 records, and a lock message. This is the
    // reproduction — 423 at the session start, 401 on the proxy, green tick on the screen.
    const outcome = syncOutcomeOf({
      pulled: 0, pushed: 0, deviceLocked: true, deviceLockMessage: 'Your account has been blocked by an administrator.'
    })
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toBe('Your account has been blocked by an administrator.')
  })

  it('REGRESSION: a device lock with no message is still a failure', () => {
    // The flag decides, not the text. A missing message must not read as "nothing wrong".
    expect(syncOutcomeOf({ deviceLocked: true }).ok).toBe(false)
  })

  it('REGRESSION: a push error is a failure even when the pull was clean', () => {
    const outcome = syncOutcomeOf({ pulled: 40, pushError: 'Push failed. error: 401' })
    expect(outcome.ok).toBe(false)
    expect(outcome.message).toContain('401')
  })

  it('REGRESSION: a pull error is a failure too', () => {
    expect(syncOutcomeOf({ pushed: 2, pullError: 'unauthorized' }).ok).toBe(false)
  })

  it('a falsy result is not a success and carries no message', () => {
    // Left to the caller's existing "nothing happened" handling — only the truthy case ever painted
    // a tick, and that is the case this exists for.
    expect(syncOutcomeOf(undefined)).toEqual({ ok: false })
    expect(syncOutcomeOf(null)).toEqual({ ok: false })
  })

  it('an empty-string error is not treated as an error', () => {
    // `pullError: ''` is the INITIALISED state of a replication status (sync-couchdb.service.ts:1131),
    // not a failure. Testing truthiness rather than presence is what keeps a fresh status successful.
    expect(syncOutcomeOf({ pushError: '', pullError: '', pulled: 5 })).toEqual({ ok: true })
  })
})
