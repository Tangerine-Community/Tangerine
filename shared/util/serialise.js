/**
 * Run tasks one at a time per key, with a deadline.
 *
 * `run(key, fn)` waits for the tasks already queued on `key`, then runs `fn` and answers with its
 * result. A failed task rejects only its own caller. The caller always gets an answer within
 * `timeoutMs`:
 *   - still waiting for its turn  -> 503 `BUSY`: nothing was changed, try again;
 *   - its own task still running  -> 504 `TIMEOUT`: it may still finish, check and try again.
 * A task whose caller gave up while waiting never runs. A task that runs long still finishes before
 * the next one on its key starts, so two tasks never overlap on one key.
 *
 * ponytail: in-process only. Several server processes would each have their own queue; that needs a
 * shared lock (or CouchDB's own 409 + retry) if the server is ever scaled out.
 */
function httpError (status, code, message) {
  return Object.assign(new Error(message), { status, code })
}

function createSerializer ({ timeoutMs = 30000 } = {}) {
  const tails = new Map()

  function run (key, fn) {
    let started = false
    let gaveUp = false
    const task = (tails.get(key) || Promise.resolve()).then(() => {
      if (gaveUp) return
      started = true
      return fn()
    })
    const tail = task.then(() => {}, () => {})
    tails.set(key, tail)
    tail.then(() => { if (tails.get(key) === tail) tails.delete(key) })

    let timer
    const deadline = new Promise((resolve, reject) => {
      timer = setTimeout(() => {
        gaveUp = true
        reject(started
          ? httpError(504, 'TIMEOUT', 'Saving is taking too long and may not have finished. Check, then try again.')
          : httpError(503, 'BUSY', 'Another change is still being saved. Nothing was changed; try again in a moment.'))
      }, timeoutMs)
    })
    return Promise.race([task, deadline]).finally(() => clearTimeout(timer))
  }

  run.pending = () => tails.size
  return run
}

module.exports = { createSerializer }
