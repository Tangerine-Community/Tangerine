// Auto-sync schedule rules from the client source: delays, outcome of a sync, and the idle skip.
const s = require('../../client/src/app/sync/auto-sync-schedule')
const MIN = 60 * 1000

test('normal delay is 15 to 29 minutes', () => {
  expect(s.nextAutoSyncDelayMs('ok', () => 0)).toBe(15 * MIN)
  expect(s.nextAutoSyncDelayMs('ok', () => 0.999999)).toBeGreaterThan(28.99 * MIN)
  expect(s.nextAutoSyncDelayMs('ok', () => 0.999999)).toBeLessThan(29 * MIN)
  expect(s.nextAutoSyncDelayMs('other', () => 0)).toBe(15 * MIN)
})

test('busy delay is 10 to 20 minutes', () => {
  expect(s.nextAutoSyncDelayMs('busy', () => 0)).toBe(10 * MIN)
  expect(s.nextAutoSyncDelayMs('busy', () => 0.999999)).toBeGreaterThan(19.99 * MIN)
  expect(s.nextAutoSyncDelayMs('busy', () => 0.999999)).toBeLessThan(20 * MIN)
})

test('auth stop waits 2 hours', () => {
  expect(s.nextAutoSyncDelayMs('auth', () => 0.5)).toBe(120 * MIN)
})

test('coming back online never shortens a wait', () => {
  expect(s.onlineDelayMs(12 * MIN, () => 0.999999)).toBe(12 * MIN)
  expect(s.onlineDelayMs(null, () => 0.5)).toBe(2 * MIN)
  expect(s.onlineDelayMs(30 * 1000, () => 0.5)).toBe(2 * MIN)
})

test('outcome of a sync', () => {
  for (const status of [429, 502, 503, 504]) expect(s.autoSyncOutcome({ status })).toBe('busy')
  expect(s.autoSyncOutcome({ name: 'TimeoutError' })).toBe('busy')
  expect(s.autoSyncOutcome({ httpStatus: 503 })).toBe('busy')
  for (const status of [401, 423]) expect(s.autoSyncOutcome({ status })).toBe('auth')
  expect(s.autoSyncOutcome({ status: 403, error: { error: 'author_not_admitted' } })).toBe('auth')
  expect(s.autoSyncOutcome({ status: 403, error: { error: 'refused_document' } })).toBe('other')
  expect(s.autoSyncOutcome({ status: 0 })).toBe('other')
  expect(s.autoSyncOutcome(true)).toBe('ok')
  expect(s.autoSyncOutcome(undefined)).toBe('ok')
  expect(s.autoSyncOutcome({ pulled: 3 })).toBe('ok')
  expect(s.autoSyncOutcome({ pushError: 'x' })).toBe('other')
})

test('skip only an untrusted device with nothing pending', () => {
  expect(s.shouldSkipAutoSync(false, 0)).toBe(true)
  expect(s.shouldSkipAutoSync(false, 2)).toBe(false)
  expect(s.shouldSkipAutoSync(false, null)).toBe(false)
  expect(s.shouldSkipAutoSync(true, 0)).toBe(false)
})
