const isCouchTimeout = (error) => !!error && error.name === 'timeout'

/**
 * Runs a step on every group, then again on the groups where CouchDB answered `timeout`, until none is left
 * or `limitMs` has passed since the first retry. CouchDB goes on building an index after it answers `timeout`.
 *
 * @param {string[]} groupIds
 * @param {function(string): Promise} run
 * @param {function(string, Error): Promise} onError    called once per group that failed for good
 * @param {object} [options]    `waitMs` before each retry round, `limitMs`, and `sleep`, `now`, `log` for the tests
 */
async function eachGroupRetryTimeouts (groupIds, run, onError, {
  waitMs = 10000,
  limitMs = 3 * 60 * 1000,
  sleep = ms => new Promise(resolve => setTimeout(resolve, ms)),
  now = Date.now,
  log = console.log
} = {}) {
  let pending = groupIds
  let deadline = Infinity
  while (pending.length) {
    const timedOut = []
    for (const id of pending) {
      try {
        await run(id)
      } catch (error) {
        if (isCouchTimeout(error) && now() < deadline) { timedOut.push(id) } else { await onError(id, error) }
      }
    }
    if (timedOut.length) {
      if (deadline === Infinity) { deadline = now() + limitMs }
      log(`${timedOut.length} group(s) timed out in CouchDB; trying them again in ${waitMs / 1000} s`)
      await sleep(waitMs)
    }
    pending = timedOut
  }
}

module.exports = { eachGroupRetryTimeouts }
