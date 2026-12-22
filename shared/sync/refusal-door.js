/**
 * Which door to offer a device the server has refused a credential: a small closed set mapped from the server's error strings.
 * It lives in `shared/sync` so the table cannot drift from the strings (pure function; the server's jest suite tests it against the emitting handler).
 * 'code' (a registration code), 'sign-in' (central account or personal code), 'locked' (no door), 'wait' (too many attempts), null (nothing, incl. unknown strings).
 */

/** Every refusal string this table recognises, so a test can prove the server emits nothing else. */
const KNOWN_REFUSALS = [
  'registration_code_required',
  'invalid_claim',
  'claim_ambiguous',
  'sign_in_required',
  'claim_already_used',
  'claim_already_used_sign_in',
  'too_many_code_attempts',
  'user_locked',
  'user_blocked',
  'device_locked'
]

/**
 * @param {string} error the server's `error` field from a 403/423/429 refusal
 * @returns {'code'|'sign-in'|'locked'|'wait'|null}
 */
function refusalDoorFor (error) {
  switch (error) {
    case 'registration_code_required':
    case 'invalid_claim':
    // Her value was RIGHT and shared with someone else, so no amount of retyping it will ever
    // resolve. A PERSONAL code is the door: it resolves against a minted token rather than a profile
    // field, which is the one thing a duplicated phone number cannot make ambiguous.
    case 'claim_ambiguous':
      return 'code'
    case 'sign_in_required':
    case 'claim_already_used':
    case 'claim_already_used_sign_in':
      return 'sign-in'
    case 'too_many_code_attempts':
      return 'wait'
    case 'user_locked':
    case 'user_blocked':
    case 'device_locked':
      return 'locked'
    default:
      return null
  }
}

/**
 * Whether an HTTP failure is a refusal at all, as opposed to a timeout, a 500, or an offline device.
 * Anything that is not a refusal must clear the stored one, so a stale code prompt cannot outlive its cause.
 *
 * @param {number} status
 * @param {string} error
 */
function isRefusalStatus (status, error) {
  const refusableStatus = status === 403 || status === 423 || status === 429
  return !!(refusableStatus && typeof error === 'string' && error.length > 0)
}

/**
 * How long a stored refusal may still be believed (one hour): the backstop for paths that do not re-attempt an issue before prompting.
 * Letting a stale refusal lapse is the safe direction; the next issue attempt records it again if still true.
 */
const REFUSAL_MAX_AGE_MS = 60 * 60 * 1000

/**
 * @param {{ at?: number }} refusal a stored refusal record
 * @param {number} now
 * @returns {boolean} false for a missing record, a record with no timestamp, or one past its age
 */
function isRefusalFresh (refusal, now) {
  if (!refusal || typeof refusal.at !== 'number' || !(refusal.at > 0)) { return false }
  // A timestamp in the future is a clock that moved, not a fresh refusal. Tablets are re-dated by
  // hand and by the network; treating that as fresh forever is worse than dropping it.
  if (refusal.at > now) { return false }
  return (now - refusal.at) < REFUSAL_MAX_AGE_MS
}

module.exports = { refusalDoorFor, isRefusalStatus, isRefusalFresh, REFUSAL_MAX_AGE_MS, KNOWN_REFUSALS }
