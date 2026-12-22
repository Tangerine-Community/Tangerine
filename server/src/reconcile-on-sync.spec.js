// Silence the module's info/error logging in the run output, and record it. Declared BEFORE the
// require: this runner does not hoist `jest.mock` above it.
const mockLogged = { info: [], error: [] }
jest.mock('tangy-log', () => ({ log: { info: (m) => mockLogged.info.push(m), error: (m) => mockLogged.error.push(m) } }))
const { onSyncSession, registerReconciler, runNow } = require('./reconcile-on-sync')

afterEach(() => {
  jest.useRealTimers()
  registerReconciler(null) // clear injected reconciler between tests
})

describe('reconcile-on-sync', () => {
  it('is a no-op when no reconciler is registered', () => {
    jest.useFakeTimers()
    expect(() => onSyncSession('g1')).not.toThrow()
    jest.advanceTimersByTime(60000)
    // nothing to assert beyond "did not throw / did not call anything"
  })

  it('debounces a burst of session starts into ONE run per group', async () => {
    jest.useFakeTimers()
    const calls = []
    registerReconciler(async (g) => { calls.push(g); return { ok: true } })

    onSyncSession('g1', { delayMs: 100 })
    onSyncSession('g1', { delayMs: 100 })
    onSyncSession('g1', { delayMs: 100 }) // three starts, still within the window

    expect(calls).toEqual([])            // nothing yet — the timer keeps getting re-armed
    jest.advanceTimersByTime(100)
    await Promise.resolve()              // let the fired timer's async body run
    expect(calls).toEqual(['g1'])        // exactly one run
  })

  it('keeps groups independent — each fires its own run', async () => {
    jest.useFakeTimers()
    const calls = []
    registerReconciler(async (g) => { calls.push(g) })

    onSyncSession('g1', { delayMs: 100 })
    onSyncSession('g2', { delayMs: 100 })
    jest.advanceTimersByTime(100)
    await Promise.resolve()
    expect(calls.sort()).toEqual(['g1', 'g2'])
  })

  it('runNow does not overlap — a run in flight coalesces instead of running concurrently', async () => {
    jest.useFakeTimers()
    let active = 0
    let maxActive = 0
    let release
    registerReconciler(async () => {
      active++; maxActive = Math.max(maxActive, active)
      await new Promise(r => { release = r })   // hang until released
      active--
    })

    const first = runNow('g1')                  // enters, hangs
    await Promise.resolve()
    runNow('g1')                                // second call while first is in flight -> coalesced, re-armed
    expect(maxActive).toBe(1)                    // never two at once
    release()                                    // let the first finish
    await first
  })
})

describe('reconcile-on-sync failures are retried and logged at error level', () => {
  const { RETRY_DELAY_MS, MAX_RETRIES } = require('./reconcile-on-sync')
  const settle = async () => { for (let i = 0; i < 5; i++) await Promise.resolve() }
  beforeEach(() => { mockLogged.info.length = 0; mockLogged.error.length = 0 })

  it('ADMIT: a clean run logs at info and arms no retry', async () => {
    jest.useFakeTimers()
    const calls = []
    registerReconciler(async (g) => { calls.push(g); return { cores: { written: 1 } } })
    await runNow('g-ok')
    expect(mockLogged.error).toEqual([])
    jest.advanceTimersByTime(RETRY_DELAY_MS * 10)
    await settle()
    expect(calls).toEqual(['g-ok'])
  })

  it('a run that throws is logged at error and re-armed, at most MAX_RETRIES times', async () => {
    jest.useFakeTimers()
    let calls = 0
    registerReconciler(async () => { calls++; throw new Error('couch down') })
    await runNow('g-throw')
    expect(mockLogged.error.some(m => /couch down/.test(m))).toBe(true)
    for (let i = 0; i < MAX_RETRIES + 3; i++) {
      jest.advanceTimersByTime(RETRY_DELAY_MS)
      await settle()
    }
    expect(calls).toBe(1 + MAX_RETRIES)
  })

  it('a step reported {failed} is logged at error and retried; a later success stops the retries', async () => {
    jest.useFakeTimers()
    let calls = 0
    registerReconciler(async () => { calls++; return calls === 1 ? { revoked: { failed: '1 of 2 write(s) failed' }, cores: { written: 3 } } : { cores: { written: 0 } } })
    await runNow('g-step')
    expect(mockLogged.error.some(m => /revoked/.test(m))).toBe(true)
    for (let i = 0; i < MAX_RETRIES + 2; i++) {
      jest.advanceTimersByTime(RETRY_DELAY_MS)
      await settle()
    }
    expect(calls).toBe(2)
  })
})
