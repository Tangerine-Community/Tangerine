/**
 * Debounced, group-keyed reconcile trigger for the improved (SP1 two-way) sync path.
 *
 * A sync-session START re-arms a trailing per-group timer (start fires before the push lands), so bursts collapse to one run.
 * Core knows nothing about roster: the roster module injects its orchestrator via `registerReconciler`, else `onSyncSession` is a no-op.
 */

const log = require('tangy-log').log

const DEFAULT_DELAY_MS = 20000
const COALESCE_DELAY_MS = 2000
// A failed run (thrown, or any step reporting `{failed}`) is re-armed, bounded: a group nobody syncs
// again would otherwise keep its stale lists until the next session, with only a log line to show.
const RETRY_DELAY_MS = 60000
const MAX_RETRIES = 3

let reconciler = null              // (groupId) => Promise<summary>, injected by the roster module
const timers = new Map()           // groupId -> pending trailing timer
const running = new Set()          // groupId -> a reconcile is in flight (do not overlap)
const retries = new Map()          // groupId -> consecutive failed runs re-armed so far

/** Roster (or a test) injects the orchestrator. Last writer wins; a null clears it. */
function registerReconciler (fn) {
  reconciler = (typeof fn === 'function') ? fn : null
}

/**
 * A device started a sync session for a group. (Re)arm the trailing reconcile timer.
 *
 * @param {string} groupId
 * @param {object} [opts]
 * @param {number} [opts.delayMs]
 */
function onSyncSession (groupId, { delayMs = DEFAULT_DELAY_MS } = {}) {
  if (!groupId || !reconciler) return
  const existing = timers.get(groupId)
  if (existing) clearTimeout(existing)
  const timer = setTimeout(() => {
    timers.delete(groupId)
    runNow(groupId).catch(() => {})
  }, delayMs)
  // Never hold the process open for a reconcile timer.
  if (timer.unref) timer.unref()
  timers.set(groupId, timer)
}

/** Run the reconcile for a group now, guarding against overlap. */
async function runNow (groupId) {
  if (!reconciler || !groupId) return
  if (running.has(groupId)) {
    // A run is in flight; a fresh push arrived. Re-arm a short trailing pass so its docs are not missed.
    onSyncSession(groupId, { delayMs: COALESCE_DELAY_MS })
    return
  }
  running.add(groupId)
  let failed = false
  try {
    const summary = await reconciler(groupId)
    const failedSteps = Object.keys(summary || {}).filter(k => summary[k] && summary[k].failed)
    failed = failedSteps.length > 0
    if (failed) log.error(`reconcile-on-sync: ${groupId} step(s) failed (${failedSteps.join(', ')}): ${JSON.stringify(summary)}`)
    else log.info(`reconcile-on-sync: ${groupId} ${JSON.stringify(summary)}`)
  } catch (error) {
    failed = true
    log.error(`reconcile-on-sync: ${groupId} failed: ${error.message}`)
  } finally {
    running.delete(groupId)
  }
  if (!failed) { retries.delete(groupId); return }
  const attempt = (retries.get(groupId) || 0) + 1
  if (attempt > MAX_RETRIES) {
    retries.delete(groupId)
    log.error(`reconcile-on-sync: ${groupId} still failing after ${MAX_RETRIES} retries; waiting for the next sync session`)
    return
  }
  retries.set(groupId, attempt)
  onSyncSession(groupId, { delayMs: RETRY_DELAY_MS })
}

module.exports = { onSyncSession, registerReconciler, runNow, RETRY_DELAY_MS, MAX_RETRIES }
