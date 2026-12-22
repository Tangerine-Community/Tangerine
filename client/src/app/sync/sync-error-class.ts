import { isImmutableStampError } from './heal-provenance';

export type SyncErrorClass = 'refused' | 'busy' | 'stop';

export type SetAside = { id: string, reason: string, tries?: number, version?: string };

export const ACCOUNT_CODES = ['author_not_admitted', 'user_not_admitted', 'device_credential_required', 'credential_not_for_group', 'user_not_trusted'];

const MAX_TRIES = 3;

/** Variable key of one user's set-aside list. */
export const setAsideKey = (username: string) => `sync-push-refused-ids:${username}`;
const REFUSED_STATUSES = [400, 409, 413];
const BUSY_STATUSES = [429, 500, 502, 503, 504];
const CODE = /^[a-z_]+$/;

/**
 * The server's short error code of an HTTP error, read from `error.error` or `error.error.error`.
 * @param error a thrown HTTP error
 * @returns the code, or undefined
 */
export function errorCode(error: any): string | undefined {
  const value = error && error.error;
  const code = value && typeof value === 'object' ? value.error : value;
  return typeof code === 'string' && CODE.test(code) ? code : undefined;
}

/**
 * Sorts a sync error into what the push does next.
 * @param error a thrown HTTP error, or one per-document error (it has an `id`) from a bulk write
 * @returns 'refused' sets the record aside, 'busy' backs off, 'stop' ends the sync
 */
export function classifySyncError(error: any): SyncErrorClass {
  if (!error || typeof error !== 'object') { return 'stop'; }
  if (error.name === 'TimeoutError') { return 'busy'; }
  if (error.id) {
    const name = error.name || error.error;
    return name === 'forbidden' || name === 'unauthorized' ? 'refused' : 'stop';
  }
  if (typeof error.status === 'number') {
    if (REFUSED_STATUSES.includes(error.status)) { return 'refused'; }
    if (error.status === 403) { return ACCOUNT_CODES.includes(errorCode(error)) ? 'stop' : 'refused'; }
    if (BUSY_STATUSES.includes(error.status)) { return 'busy'; }
    return 'stop';
  }
  return 'stop';
}

/**
 * The code stored with a set-aside record. Never server free text.
 * @param error a thrown HTTP error or a per-document error
 */
export function refusalCode(error: any): string {
  const code = errorCode(error);
  if (code) { return code; }
  const name = error && (error.name || error.error);
  if (error && error.id && typeof name === 'string' && CODE.test(name)) { return name; }
  return String(error && error.status);
}

/**
 * Splits the per-document errors of a bulk write into refused records and the rest.
 * Immutable-stamp errors are skipped: the push heals those.
 * @param errors per-document errors
 * @returns refused records with their code, and the count of other errors
 */
export function refusedDocErrors(errors: any[]): { refused: { id: string, reason: string }[], other: number } {
  const refused = [];
  let other = 0;
  for (const error of Array.isArray(errors) ? errors : []) {
    if (isImmutableStampError(error)) { continue; }
    if (classifySyncError(error) === 'refused') {
      refused.push({ id: error.id, reason: refusalCode(error) });
    } else {
      other++;
    }
  }
  return { refused, other };
}

/**
 * The value that changes only when the user edits a record: `lastModified`, else `_rev`.
 * The upload stamp and its rollback write new revisions but keep `lastModified`.
 * @param doc a local record
 */
export function editVersion(doc: any): string | undefined {
  if (!doc) { return undefined; }
  return doc.lastModified ? String(doc.lastModified) : doc._rev;
}

/**
 * True when a set-aside record is sent again on this sync.
 * @param entry the set-aside entry
 * @param version the record's editVersion now
 */
export function dueForResend(entry: SetAside, version: string | undefined): boolean {
  return (entry.tries || 0) < MAX_TRIES || (!!version && version !== entry.version);
}

/**
 * The set-aside records to send again on this sync: listed before this sync started, and due.
 * A record refused earlier in this same sync waits for the next one.
 * @param list the set-aside list now
 * @param versions editVersion of each live record
 * @param listedBefore ids on the list when this sync started
 */
export function idsToResend(list: SetAside[], versions: Map<string, string>, listedBefore: Set<string>): string[] {
  return list.filter(entry => listedBefore.has(entry.id) && dueForResend(entry, versions.get(entry.id))).map(entry => entry.id);
}

/**
 * Adds refused records to the list, or counts one more try. A changed record counts from 1.
 * @param list the set-aside list
 * @param refused records refused on this sync
 * @returns the new list
 */
export function recordRefusals(list: SetAside[], refused: { id: string, reason: string, version?: string }[]): SetAside[] {
  const byId = new Map(list.map(entry => [entry.id, entry] as [string, SetAside]));
  for (const r of refused) {
    const old = byId.get(r.id);
    const same = old && (!r.version || !old.version || r.version === old.version);
    const tries = same ? (old.tries || 0) + 1 : 1;
    byId.set(r.id, { id: r.id, reason: r.reason, tries, version: r.version });
  }
  return Array.from(byId.values());
}

/**
 * @param list the set-aside list
 * @param ids ids the server accepted
 * @returns the list without those ids
 */
export function dropIds(list: SetAside[], ids: string[]): SetAside[] {
  const drop = new Set(ids);
  return list.filter(entry => !drop.has(entry.id));
}

/**
 * @param list the set-aside list
 * @param liveIds ids of records that still exist locally
 * @returns the list without records deleted locally
 */
export function pruneSetAside(list: SetAside[], liveIds: Set<string>): SetAside[] {
  return list.filter(entry => liveIds.has(entry.id));
}

/**
 * @param list the set-aside list
 * @returns the list with every try count at 0
 */
export function resetTries(list: SetAside[]): SetAside[] {
  return list.map(entry => ({ ...entry, tries: 0 }));
}
