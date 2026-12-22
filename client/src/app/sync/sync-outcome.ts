/**
 * Did that sync actually work? A refused or failed sync still resolves a truthy result
 * (`deviceLocked`, `pushError`/`pullError`), so `if (result)` is not enough to show success.
 * A free function so the rule is testable without the sync engine and is decided in one place.
 */

/** The `ReplicationStatus` fields that mean "this did not work", each with the text to show. */
export interface SyncOutcome {
  ok: boolean
  /** Present only when `ok` is false: what to tell the teacher, already translated by the producer. */
  message?: string
}

/**
 * `result` is what `SyncingService.sync()` resolved: `true` (legacy) or a `ReplicationStatus`.
 * A falsy result is not judged here; the caller keeps its "nothing happened" handling.
 */
export function syncOutcomeOf (result: any): SyncOutcome {
  if (!result) { return { ok: false } }
  if (result === true) { return { ok: true } }

  // A lock — device-wide, or the per-user 423 ('user_locked'/'user_blocked'), which sets the same flag.
  // Checked first because it is a refusal rather than a failure: retrying will not help, and the
  // message says why.
  if (result.deviceLocked) {
    return { ok: false, message: result.deviceLockMessage || undefined }
  }
  // An ordinary replication failure. Both halves count: a push that failed with a clean pull is not a
  // successful sync, and this is the path that shows the same green tick after a plain 401.
  const failure = result.pushError || result.pullError
  if (failure) { return { ok: false, message: String(failure) } }

  return { ok: true }
}
