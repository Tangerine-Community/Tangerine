/**
 * Two tiny process-local caches for the sync proxy's hot path: the CouchDB credential and the readiness bookkeeping.
 * The sync details (pull scope) are deliberately never cached, so a scope change takes effect on the next request.
 * A locked user keeps the credential for up to the TTL (lock refuses the next sync); keep the TTL short.
 */

// key -> { expires, value } for settled values, and key -> Promise for in-flight lookups.
let values = new Map()
let inFlight = new Map()
// key -> timestamp of the last time the guarded action ran.
let lastDone = new Map()

// Sweep only once a map crosses this size, so the common path stays a single Map lookup.
const SWEEP_THRESHOLD = 512

function sweep (map, isDead) {
  if (map.size <= SWEEP_THRESHOLD) { return }
  for (const [key, entry] of map) {
    if (isDead(entry)) { map.delete(key) }
  }
}

/** Entry counts. For tests, and for anything that wants to assert these stay bounded. */
function hotPathCacheSize () {
  return { values: values.size, inFlight: inFlight.size, lastDone: lastDone.size }
}

/** Drop everything. Tests only — nothing in the server needs to invalidate these. */
function resetHotPathCache () {
  values = new Map()
  inFlight = new Map()
  lastDone = new Map()
}

/**
 * Produce a value at most once per `ttlMs` per key; concurrent callers on a cold key share one lookup.
 * A rejection is never cached (one CouchDB blip must not become a TTL-long outage).
 */
function memo (key, ttlMs, produce, now = Date.now) {
  const hit = values.get(key)
  if (hit && hit.expires > now()) { return Promise.resolve(hit.value) }
  const pending = inFlight.get(key)
  if (pending) { return pending }
  const promise = Promise.resolve()
    .then(produce)
    .then(value => {
      // Published only if still the current lookup: one `forget` superseded must not overwrite a fresher value.
      if (inFlight.get(key) === promise) {
        sweep(values, entry => entry.expires <= now())
        values.set(key, { expires: now() + ttlMs, value })
        inFlight.delete(key)
      }
      return value
    })
    .catch(error => {
      if (inFlight.get(key) === promise) { inFlight.delete(key) }
      throw error
    })
  inFlight.set(key, promise)
  return promise
}

/**
 * Drop a memoized value and any in-flight lookup (which still settles for its awaiters but is no longer published).
 */
function forget (key) {
  values.delete(key)
  inFlight.delete(key)
}

/**
 * "Has this already been done inside the window?" — and mark it done if not.
 * Marks on the first call, before the caller acts, so concurrent requests do not both act.
 */
function doneRecently (key, windowMs, now = Date.now) {
  const at = now()
  const last = lastDone.get(key)
  if (last && (at - last.at) < last.windowMs) { return true }
  // Each mark carries its own window: judging marks by the current caller's window would evict live ones.
  sweep(lastDone, mark => (at - mark.at) >= mark.windowMs)
  lastDone.set(key, { at, windowMs })
  return false
}

/** Drop a `doneRecently` mark. The next caller inside the window acts again. */
function forgetDone (key) {
  lastDone.delete(key)
}

module.exports = { memo, forget, doneRecently, forgetDone, resetHotPathCache, hotPathCacheSize, SWEEP_THRESHOLD }
