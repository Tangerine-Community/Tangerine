const { eachGroupRetryTimeouts } = require('./each-group-retry-timeouts.js')

// The error PouchDB gives for a CouchDB answer 500 {"error":"timeout"}.
const timeout = () => Object.assign(new Error('The request could not be processed in a reasonable amount of time.'), { name: 'timeout', status: 500 })

function setup (timeoutsByGroup) {
  let clock = 0
  const left = { ...timeoutsByGroup }
  const calls = []
  const failed = []
  const options = { sleep: async ms => { clock += ms }, now: () => clock, log: () => {} }
  const run = async id => { calls.push(id); if (left[id] > 0) { left[id]--; throw timeout() } }
  return { calls, failed, options, run, onError: async (id, error) => { failed.push([id, error.message]) } }
}

it('does every group first, then only the ones that timed out, until they are done', async () => {
  const t = setup({ b: 2 })
  await eachGroupRetryTimeouts(['a', 'b', 'c'], t.run, t.onError, t.options)
  expect(t.calls).toEqual(['a', 'b', 'c', 'b', 'b'])
  expect(t.failed).toEqual([])
})

it('reports a group that still times out after the time limit, once', async () => {
  const t = setup({ b: Infinity })
  await eachGroupRetryTimeouts(['a', 'b'], t.run, t.onError, { ...t.options, waitMs: 10, limitMs: 30 })
  expect(t.calls).toEqual(['a', 'b', 'b', 'b', 'b'])
  expect(t.failed).toEqual([['b', timeout().message]])
})

it('reports any other error at once, without a retry', async () => {
  const t = setup({})
  await eachGroupRetryTimeouts(['a', 'b'], async id => { t.calls.push(id); if (id === 'a') throw new Error('down') }, t.onError, t.options)
  expect(t.calls).toEqual(['a', 'b'])
  expect(t.failed).toEqual([['a', 'down']])
})
