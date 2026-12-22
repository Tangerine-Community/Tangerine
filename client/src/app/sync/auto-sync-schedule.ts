import { ACCOUNT_CODES, errorCode } from './sync-error-class';

const MIN = 60 * 1000;

export type AutoSyncOutcome = 'ok' | 'busy' | 'auth' | 'other';

const BUSY_STATUSES = [429, 502, 503, 504];
const AUTH_STATUSES = [401, 423];

/**
 * Sorts the result of a sync, or the error it threw, into what decides the next delay.
 * @param resultOrError a ReplicationStatus, `true`, or a thrown (HTTP) error
 * @returns 'busy' for an overloaded server, 'auth' for an account or device refusal, 'ok' or 'other'
 */
export function autoSyncOutcome(resultOrError: any): AutoSyncOutcome {
  if (resultOrError === undefined || resultOrError === null || resultOrError === true) { return 'ok'; }
  if (typeof resultOrError !== 'object') { return 'other'; }
  if (resultOrError.name === 'TimeoutError') { return 'busy'; }
  const status = typeof resultOrError.status === 'number' ? resultOrError.status : resultOrError.httpStatus;
  if (BUSY_STATUSES.includes(status)) { return 'busy'; }
  if (AUTH_STATUSES.includes(status)) { return 'auth'; }
  const code = errorCode(resultOrError);
  if (status === 403 && ACCOUNT_CODES.includes(code)) { return 'auth'; }
  if (typeof status === 'number' || resultOrError.pushError || resultOrError.pullError) { return 'other'; }
  return 'ok';
}

/**
 * Milliseconds until the next automatic sync.
 * @param outcome the outcome of the previous sync
 * @param random a source of numbers in [0, 1)
 * @returns 15–29 min normally, 10–20 min when busy, 2 h after an account or device refusal
 */
export function nextAutoSyncDelayMs(outcome: AutoSyncOutcome, random: () => number = Math.random): number {
  if (outcome === 'busy') { return (10 + random() * 10) * MIN; }
  if (outcome === 'auth') { return 120 * MIN; }
  return (20 + (random() * 10 - 5) + random() * 4) * MIN;
}

/**
 * Milliseconds until the sync that coming back online starts.
 * @param waitingLeftMs time left on the waiting sync, or null when none waits
 * @param random a source of numbers in [0, 1)
 * @returns the longer of the time left and a random 0–4 min
 */
export function onlineDelayMs(waitingLeftMs: number | null, random: () => number = Math.random): number {
  return Math.max(waitingLeftMs || 0, random() * 4 * MIN);
}

/**
 * True when an automatic sync would have nothing to do and must not call the server.
 * @param trusted whether the user's device is confirmed for download
 * @param pending documents waiting to upload, or null when the count could not be read
 */
export function shouldSkipAutoSync(trusted: boolean, pending: number | null): boolean {
  return !trusted && pending === 0;
}
