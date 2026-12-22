const { memo, forget, doneRecently, resetHotPathCache, hotPathCacheSize } = require('./hot-path-cache.js')

describe('memo', () => {
  beforeEach(() => resetHotPathCache())

  it('produces once and reuses inside the window', async () => {
    let calls = 0
    const produce = async () => { calls++; return 'value' }
    let now = 1000
    expect(await memo('k', 100, produce, () => now)).toBe('value')
    now = 1050
    expect(await memo('k', 100, produce, () => now)).toBe('value')
    expect(calls).toBe(1)
  })

  it('produces again once the window has passed', async () => {
    let calls = 0
    const produce = async () => { calls++; return calls }
    let now = 1000
    await memo('k', 100, produce, () => now)
    now = 1200
    expect(await memo('k', 100, produce, () => now)).toBe(2)
  })

  it('keeps keys apart', async () => {
    const produce = (v) => async () => v
    expect(await memo('a', 100, produce('A'), () => 0)).toBe('A')
    expect(await memo('b', 100, produce('B'), () => 0)).toBe('B')
  })

  it('does not cache a rejection — a failed lookup must be retried, not remembered', async () => {
    let calls = 0
    const produce = async () => { calls++; if (calls === 1) throw new Error('couch down'); return 'ok' }
    await expect(memo('k', 100, produce, () => 0)).rejects.toThrow('couch down')
    expect(await memo('k', 100, produce, () => 0)).toBe('ok')
  })

  it('collapses concurrent callers onto one lookup', async () => {
    // A replication fires many requests at once. Without this, the "cache" would still do N reads on
    // a cold key, which is exactly the case that matters.
    let calls = 0
    const produce = () => { calls++; return new Promise(resolve => setTimeout(() => resolve('v'), 5)) }
    const results = await Promise.all([memo('k', 100, produce, () => 0), memo('k', 100, produce, () => 0), memo('k', 100, produce, () => 0)])
    expect(results).toEqual(['v', 'v', 'v'])
    expect(calls).toBe(1)
  })
})

describe('forget', () => {
  beforeEach(() => resetHotPathCache())

  it('ADMIT: the next memo call produces a fresh value', async () => {
    await memo('k', 1000, async () => 'old')
    forget('k')
    expect(await memo('k', 1000, async () => 'new')).toBe('new')
  })

  it('does not hand back a lookup that was already in flight', async () => {
    let release
    const stale = memo('k', 1000, () => new Promise(resolve => { release = resolve }))
    forget('k')
    const fresh = memo('k', 1000, async () => 'new')
    await Promise.resolve() // memo starts the lookup on the next tick; release is set only then
    release('old')
    await stale
    expect(await fresh).toBe('new')
  })

  it('an in-flight lookup that settles after forget does not overwrite the fresh value', async () => {
    let release
    const stale = memo('k', 1000, () => new Promise(resolve => { release = resolve }))
    forget('k')
    await memo('k', 1000, async () => 'new')
    release('old')
    await stale
    expect(await memo('k', 1000, async () => 'unused')).toBe('new')
  })
})

describe('doneRecently', () => {
  beforeEach(() => resetHotPathCache())

  it('is false the first time and true inside the window', () => {
    let now = 1000
    expect(doneRecently('d', 100, () => now)).toBe(false)
    expect(doneRecently('d', 100, () => now)).toBe(true)
    now = 1050
    expect(doneRecently('d', 100, () => now)).toBe(true)
  })

  it('is false again once the window has passed', () => {
    let now = 1000
    doneRecently('d', 100, () => now)
    now = 1200
    expect(doneRecently('d', 100, () => now)).toBe(false)
  })

  it('marks on the FIRST call, so two concurrent requests do not both act', () => {
    const now = () => 1000
    expect(doneRecently('d', 100, now)).toBe(false)
    expect(doneRecently('d', 100, now)).toBe(true)
  })
})

describe('the caches do not grow without bound', () => {
  /**
   * Keys are per user and per device, and this server runs for weeks. Nothing ever removed an expired
   * entry, so the maps only grew: a long-lived process accumulated one entry per user who ever synced,
   * forever. Small per entry, unbounded in aggregate, and invisible until it is not.
   */
  it('drops expired entries instead of keeping them for the life of the process', async () => {
    let clock = 1000
    const now = () => clock
    for (let i = 0; i < 600; i++) {
      await memo(`k${i}`, 10, () => i, now)
      clock += 100 // every entry is expired by the time the next one is written
    }
    expect(hotPathCacheSize().values).toBeLessThan(600)
  })

  it('keeps entries that are still live', async () => {
    let clock = 1000
    const now = () => clock
    for (let i = 0; i < 50; i++) { await memo(`live${i}`, 1000000, () => i, now) }
    expect(hotPathCacheSize().values).toBeGreaterThanOrEqual(50)
  })

  it('drops stale throttle marks too', () => {
    let clock = 1000
    const now = () => clock
    for (let i = 0; i < 600; i++) {
      doneRecently(`d${i}`, 10, now)
      clock += 100
    }
    expect(hotPathCacheSize().lastDone).toBeLessThan(600)
  })

  it('a swept-out throttle mark does not let the guarded action run twice inside its window', () => {
    // Sweeping is an optimisation; forgetting a mark that is still INSIDE its window would turn the
    // once-an-hour stamp back into once-a-request.
    const now = () => 5000
    expect(doneRecently('same-key', 100000, now)).toBe(false)
    for (let i = 0; i < 600; i++) { doneRecently(`filler${i}`, 1, () => 5000 + i) }
    expect(doneRecently('same-key', 100000, now)).toBe(true)
  })
})
