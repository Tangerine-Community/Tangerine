/**
 * Which URL a device replicates against and how it authenticates: legacy groups use `/db/<groupId>` with the
 * CouchDB credential in `syncSessionUrl`; improved groups use `/api/<groupId>/sync/db` with a per-user Bearer token.
 * Free functions so the decision is testable without the sync engine.
 */
import { SyncCompatibilityMode } from '../shared/_classes/app-config.class'

/**
 * Both conditions must hold: improved mode (the server has the route) and an access token; without a token
 * the credentialed `syncSessionUrl` remains the fallback.
 */
export function shouldUseSyncProxy (
  syncCompatibilityMode: string,
  syncDetails: { improvedAccessToken?: string, groupId?: string, serverUrl?: string }
): boolean {
  return syncCompatibilityMode === SyncCompatibilityMode.Improved &&
    !!(syncDetails && syncDetails.improvedAccessToken && syncDetails.groupId && syncDetails.serverUrl)
}

export function syncProxyUrl (serverUrl: string, groupId: string): string {
  return `${String(serverUrl || '').replace(/\/+$/, '')}/api/${groupId}/sync/db`
}

/**
 * Wrap PouchDB's fetch so every replication request carries the Bearer credential. PouchDB hands the
 * override a `Headers` instance, but a plain object turns up in tests and in some adapters, so accept
 * either. The header is set (not appended) so a retry cannot stack two credentials.
 */
export function bearerFetch (accessToken: string, baseFetch: (url: any, opts?: any) => any) {
  return (url: any, opts: any = {}) => {
    const headers = opts.headers && typeof opts.headers.set === 'function'
      ? opts.headers
      : new Headers(opts.headers || {})
    headers.set('Authorization', `Bearer ${accessToken}`)
    return baseFetch(url, { ...opts, headers })
  }
}

/**
 * PouchDB options for the proxy. `skip_setup` matters: without it PouchDB probes the database root
 * and may try to CREATE it, and the proxy allow-lists `GET /` only — a PUT there is refused, which
 * would surface as a sync failure rather than as the "database already exists" it really is.
 */
export function syncProxyPouchOptions (accessToken: string, baseFetch: (url: any, opts?: any) => any) {
  return {
    skip_setup: true,
    fetch: bearerFetch(accessToken, baseFetch)
  }
}
