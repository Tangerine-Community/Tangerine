// One sync at a time per user, from the client source.
const { SyncLock } = require('../../client/src/app/sync/sync-lock')

function deferred () {
  let resolve, reject
  const promise = new Promise((res, rej) => { resolve = res; reject = rej })
  return { promise, resolve, reject }
}

test('shares a running sync for the same user and args', async () => {
  const lock = new SyncLock()
  const d = deferred()
  const fn = jest.fn(() => d.promise)
  const a = lock.run('ann', '[]', fn)
  const b = lock.run('ann', '[]', fn)
  d.resolve('done')
  expect(await a).toBe('done')
  expect(await b).toBe('done')
  expect(fn).toHaveBeenCalledTimes(1)
})

test('different args wait for the running sync, then run their own', async () => {
  const lock = new SyncLock()
  const first = deferred()
  const order = []
  const a = lock.run('ann', '[]', () => { order.push('a start'); return first.promise.then(v => { order.push('a end'); return v }) })
  const b = lock.run('ann', '["pull"]', async () => { order.push('b start'); return 'b' })
  await Promise.resolve()
  expect(order).toEqual(['a start'])
  first.resolve('a')
  expect(await a).toBe('a')
  expect(await b).toBe('b')
  expect(order).toEqual(['a start', 'a end', 'b start'])
})

test('another user is not given the first user\'s result', async () => {
  const lock = new SyncLock()
  const d = deferred()
  const a = lock.run('ann', '[]', () => d.promise)
  const b = lock.run('bob', '[]', async () => 'bob result')
  expect(await b).toBe('bob result')
  d.resolve('ann result')
  expect(await a).toBe('ann result')
})

test('a failed sync releases the lock', async () => {
  const lock = new SyncLock()
  await expect(lock.run('ann', '[]', () => Promise.reject(new Error('offline')))).rejects.toThrow('offline')
  const fn = jest.fn(async () => 'again')
  expect(await lock.run('ann', '[]', fn)).toBe('again')
  expect(fn).toHaveBeenCalledTimes(1)
})

test('a waiting sync still runs when the one before it failed', async () => {
  const lock = new SyncLock()
  const first = deferred()
  const a = lock.run('ann', '[]', () => first.promise)
  const b = lock.run('ann', '["pull"]', async () => 'b')
  first.reject(new Error('offline'))
  await expect(a).rejects.toThrow('offline')
  expect(await b).toBe('b')
})
