/**
 * Client per-user credential transport for improved sync: obtains, stores and serves the
 * access/refresh tokens and the download-confirmed flag from `credential/issue`.
 * Unconfirmed users re-issue on each sync; trusted users reuse an unexpired token. Never throws.
 */
import { Injectable } from '@angular/core'
import { HttpClient, HttpHeaders } from '@angular/common/http'
import { v4 as uuidv4 } from 'uuid'
import { AppConfigService } from '../shared/_services/app-config.service'
import { UserService } from '../shared/_services/user.service'
import { VariableService } from '../shared/_services/variable.service'
import { LockBoxService } from '../shared/_services/lock-box.service'
import { sealPassword, openSealedPassword, SEAL_ITERATIONS } from './sealed-password'
// FINDING 53 - the refusal table lives in shared/sync so the server's own jest suite can test
// it against the handler that emits the strings, exactly as the pull selector does.
import { refusalDoorFor, isRefusalStatus, isRefusalFresh } from '../../../../shared/sync/refusal-door'

interface StoredCredential {
  accessToken: string
  refreshToken: string
  trustState: string
  accessExpiresAt: string
  userProfileId: string
  // The admin scope the server DELIVERS at issue (source of truth = the server-only store, never the
  // client-writable profile). The push path reads THIS, so an admin scope edit reaches the device on
  // its next issue with no chance of a client profile push shadowing it.
  syncScope?: Array<any>
  syncCreatedByMe?: boolean
}

@Injectable({
  providedIn: 'root'
})
export class ImprovedCredentialService {

  constructor(
    private http: HttpClient,
    private appConfigService: AppConfigService,
    private userService: UserService,
    private variableService: VariableService,
    private lockBoxService: LockBoxService
  ) {}

  /**
   * Every variable this tablet keeps under a username; a rename must move all of them (including the
   * refresh token). Add any new username-keyed variable here.
   */
  private usernameKeys(username: string): string[] {
    return [
      this.credKey(username), this.confirmKey(username), this.centralAccountKey(username),
      this.refusalKey(username), this.pendingClaimKey(username), this.forcedChangeKey(username),
      this.pendingServerPasswordKey(username),
      `sync-push-refused-ids:${username}`, `improved-pull-scope-hash-${username}`,
      ...['sync-pull-last_seq', 'sync-push-last_seq', 'previousDeviceSyncLocations', 'previousCollectedAtLocations',
        'previousAccessRevision', 'sync-pull-retry-ids'].map(base => `${base}--${username}`)
    ]
  }

  /**
   * The ONE way to rename a user on this tablet: the account, every username-keyed variable, and the
   * escrow lockbox. Throws if the account rename fails, before anything else has moved.
   * ponytail: the user-scoped Teach pointers (`<user>::class-currentClassId`, ...) are not moved; the
   * screens fall back to their default, which costs one class re-pick.
   */
  async renameLocalUser(from: string, to: string): Promise<void> {
    await this.userService.renameUsername(from, to)
    const oldKeys = this.usernameKeys(from)
    const newKeys = this.usernameKeys(to)
    for (let i = 0; i < oldKeys.length; i++) {
      const value = await this.variableService.get(oldKeys[i])
      if (value === undefined || value === null) { continue }
      await this.variableService.set(newKeys[i], value)
      await this.variableService.set(oldKeys[i], null)
    }
    await this.lockBoxService.renameLockBox(from, to)
  }

  /**
   * Rename to a collision alias and remember the name she first typed (`root`), so a later clash
   * offers `root_NN` again instead of stacking suffixes (`zzc121_47_23`).
   */
  async renameToAlias(from: string, to: string, root: string): Promise<void> {
    await this.renameLocalUser(from, to)
    await this.variableService.set(this.aliasRootKey(to), root)
  }

  /** The name a collision alias was made from; a name that never was one is its own root. */
  async aliasRoot(username: string): Promise<string> {
    return (await this.variableService.get(this.aliasRootKey(username))) || username
  }

  private aliasRootKey(username: string) { return `username-alias-root--${username}` }

  private credKey(username: string) { return `improved-credential-${username}` }
  private confirmKey(username: string) { return `improved-download-confirmed-${username}` }

  /**
   * Whether the server last reported this user's device as trusted for download. Reads the device only.
   * @param username the user to check
   */
  async isDownloadConfirmed(username: string): Promise<boolean> {
    return (await this.variableService.get(this.confirmKey(username))) === true
  }
  // Once-provisioned marker so ensureCentralAccount does not re-POST on every login.
  // Keep the `v2` key: it retires stale v1 markers that were set under a username no account carried.
  private centralAccountKey(username: string) { return `improved-central-account-v2-${username}` }
  /**
   * The last reason the server refused to issue this user a credential.
   * Persisted per user, not in memory: the screen that offers the recovery door mounts long after the attempt.
   */
  private refusalKey(username: string) { return `improved-credential-refusal-${username}` }

  // Pending claim: held and replayed on every issue until the server answers.
  // A 403 is an answer (discard it); a dropped request or 429 lockout is not (keep it).
  private pendingClaimKey(username: string) { return `improved-pending-claim-${username}` }

  // - A FAILED READ THROWS. "No pending claim" would mint a fresh idempotency key (stranding a code the
  // server already spent under the stored one) or send an issue without the claim (the original defect).
  // Both callers catch and report offline, so the claim is retried on a later sync.
  private async getPendingClaim(username: string): Promise<{ qrToken?: string, claimCode?: string, idempotencyKey?: string } | null> {
    return await this.variableService.get(this.pendingClaimKey(username)) || null
  }

  // Idempotency key: one random key per claim, re-sent on every retry so a lost reply is recoverable.
  // getRandomValues, not randomUUID: older WebViews.
  private newIdempotencyKey(): string {
    const bytes = new Uint8Array(16)
    crypto.getRandomValues(bytes)
    return Array.from(bytes, b => b.toString(16).padStart(2, '0')).join('')
  }

  // A failed HOLD throws: the POST must not go out with a key that is stored nowhere.
  private async setPendingClaim(username: string, claim: { qrToken?: string, claimCode?: string, idempotencyKey?: string }) {
    await this.variableService.set(this.pendingClaimKey(username), claim)
  }

  // Clearing stays best-effort: a claim left behind is replayed with its own key, which the server
  // answers idempotently, so it must not turn a granted credential into a failure.
  private async clearPendingClaim(username: string) {
    try { await this.variableService.set(this.pendingClaimKey(username), null) } catch (e) { /* replay is idempotent */ }
  }

  /**
   * Silently provision the hashed `{group}-accounts` record whenever we hold the plaintext password.
   * Idempotent and best-effort; never throws. `adopt` means the profile already owns an account under
   * another username and carries the name the caller must rename the local user to.
   */
  async ensureCentralAccount(username: string, password: string): Promise<{ status: 'ok' | 'adopt' | 'collision' | 'skipped' | 'offline' | 'weak' | 'error', username?: string, claimed?: boolean }> {
    try {
      if (!username || !password) { return { status: 'skipped' } }
      const appConfig = await this.appConfigService.getAppConfig()
      if (appConfig.syncCompatibilityMode !== 'improved') { return { status: 'skipped' } }
      // The marker is a cache, not evidence: confirm the account still exists before trusting it.
      // Unreachable is not absence: offline keeps the marker.
      if ((await this.variableService.get(this.centralAccountKey(username))) === true) {
        const known = await this.getAccountStatus(username)
        if (!known || known.exists) { return { status: 'ok' } }
        await this.variableService.set(this.centralAccountKey(username), false)
      }
      const res: any = await this.postIssue(username, { accountPassword: password })
      if (!res) { return { status: 'offline' } }
      const provision = res.accountProvision || {}
      // Username COLLISION: the central account with this username is owned by a DIFFERENT profile
      // (two devices registered the same username offline). Do NOT mark provisioned — the caller
      // resolves it (sign in to merge, or rename) and we retry under the resolved alias.
      if (provision.ok === false && provision.reason === 'username_taken') {
        // ...unless THIS profile already owns an account of its own. Then the answer is not "pick a
        // free alias" but "you already are someone here" — adopt that name and the collision is moot.
        if (provision.profileUsername) { return { status: 'adopt', username: provision.profileUsername } }
        // Finding 121 (b): `claimed` = the server spent a personal code on this profile, so the clash
        // is with somebody else and "was that you?" is the wrong question.
        return { status: 'collision', claimed: provision.claimed === true }
      }
      // The account we matched is under another name. The caller renames locally; the marker is set
      // against the name that actually exists server-side, never the one we asked under.
      if (res.ok && provision.adopted === true && provision.username && provision.username !== username) {
        await this.variableService.set(this.centralAccountKey(provision.username), true)
        return { status: 'adopt', username: provision.username }
      }
      // Mark provisioned only when the server says it created or matched an account; `res.ok` alone
      // only means a credential was issued. A rejected or offline attempt leaves the marker unset.
      if (res.ok && provision.ok === true) { await this.variableService.set(this.centralAccountKey(username), true); return { status: 'ok' } }
      if (provision.ok === false && provision.reason === 'password_policy') { return { status: 'weak' } }
      return { status: 'error' }
    } catch (e) {
      console.log('ImprovedCredentialService.ensureCentralAccount failed: ' + e)
      return { status: 'error' }
    }
  }

  /**
   * Adopt the central account's username: rename the local user and record the marker under it.
   * Returns the name now in force. Never throws; a failed rename leaves the device unchanged.
   */
  async adoptCentralUsername(localUsername: string, serverUsername: string): Promise<string> {
    try {
      if (!serverUsername || serverUsername === localUsername) { return localUsername }
      await this.renameLocalUser(localUsername, serverUsername)
      await this.variableService.set(this.centralAccountKey(serverUsername), true)
      return serverUsername
    } catch (e) {
      console.log('ImprovedCredentialService.adoptCentralUsername failed: ' + e)
      return localUsername
    }
  }

  /**
   * D71 — shared POST to `credential/issue` for the consent (enable / opt-out) re-issues. Reuses the
   * exact issue path (upload-token header, deviceId, inventory); stores the returned credential like
   * `issue()` does and captures any offer verdict. Returns the raw response (or null when offline).
   */
  private async postIssue(username: string, extra: { accountPassword?: string, accountOptOut?: boolean }): Promise<any | null> {
    const appConfig = await this.appConfigService.getAppConfig()
    const profile: any = await this.userService.getUserProfile(username)
    if (!profile || !profile._id) { return null }
    const deviceId = await this.getDeviceId()
    const inventory = await this.collectInventory()
    // Same endpoint, same gate: carry the renewal proof or an already-trusted user is refused here.
    const prior = await this.getStored(username)
    const res: any = await this.withinTimeout(this.http.post(
      `${appConfig.serverUrl}app/${appConfig.groupId}/device/${deviceId}/credential/issue`,
      { username, userProfileId: profile._id, inventory, refreshToken: prior ? prior.refreshToken : undefined, ...extra },
      { headers: new HttpHeaders({ 'Authorization': appConfig.uploadToken }) }
    ).toPromise())
    if (res && res.ok && res.accessToken) {
      const cred: StoredCredential = {
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        trustState: res.trustState || 'unconfirmed',
        accessExpiresAt: res.accessExpiresAt,
        userProfileId: profile._id,
        syncScope: Array.isArray(res.syncScope) ? res.syncScope : [],
        syncCreatedByMe: res.syncCreatedByMe !== false
      }
      await this.variableService.set(this.credKey(username), cred)
      await this.variableService.set(this.confirmKey(username), cred.trustState === 'trusted')
    }
    return res
  }

  /** ONE stable device UUID per install (D50: kept, inventory only). Created on first use. */
  async getDeviceId(): Promise<string> {
    let deviceId = await this.variableService.get('improved-device-id')
    if (!deviceId) {
      deviceId = uuidv4()
      await this.variableService.set('improved-device-id', deviceId)
    }
    return deviceId
  }

  /** Best-effort inventory for the device listing (android/app/browser/webview). Never throws. */
  private async collectInventory(): Promise<any> {
    const inventory: any = {}
    try {
      // The release writes its build id into this asset (release-pwa.sh), and the device list joins it
      // to the group's releases to show a version tag. app-config.json never carries it.
      const buildId = await this.http.get('./assets/tangerine-build-id', { responseType: 'text' }).toPromise()
      inventory.appVersion = buildId ? String(buildId).replace(/\n$/, '') : null
    } catch (e) { inventory.appVersion = null }
    try {
      const ua = navigator && navigator.userAgent ? navigator.userAgent : ''
      inventory.userAgent = ua
      const chrome = ua.match(/Chrome\/([0-9.]+)/)
      inventory.browserVersion = chrome ? chrome[1] : null
      // On Android WebView the Chrome token IS the WebView version; "wv" marks a WebView UA.
      inventory.webviewVersion = ua.indexOf('; wv)') > -1 && chrome ? chrome[1] : (inventory.webviewVersion || null)
      const android = ua.match(/Android\s([0-9.]+)/)
      inventory.androidVersion = android ? android[1] : null
    } catch (e) { /* ignore */ }
    try {
      // cordova-plugin-device, when present, is authoritative for the OS version.
      const dev = window['device']
      if (dev && dev.version) { inventory.androidVersion = dev.version }
    } catch (e) { /* ignore */ }
    return inventory
  }

  private async getStored(username: string): Promise<StoredCredential | null> {
    try { return await this.variableService.get(this.credKey(username)) || null } catch (e) { return null }
  }

  private isAccessFresh(cred: StoredCredential): boolean {
    if (!cred || !cred.accessToken || !cred.accessExpiresAt) { return false }
    // 5-minute skew so we refresh before it actually lapses mid-sync.
    return new Date(cred.accessExpiresAt).getTime() - Date.now() > 5 * 60 * 1000
  }

  /**
   * Ensure a usable credential for `username`, and sync the confirmed flag from server trust.
   * Returns the access token when the user is TRUSTED (⇒ two-way download), else null (⇒ the
   * caller stays on the upload-only path). Never throws.
   */
  async ensureCredential(username: string): Promise<string | null> {
    try {
      const stored = await this.getStored(username)
      // Already trusted with a fresh token — reuse, no minting.
      if (stored && stored.trustState === 'trusted' && this.isAccessFresh(stored)) {
        await this.variableService.set(this.confirmKey(username), true)
        return stored.accessToken
      }
      // Otherwise (first time, expired, or still unconfirmed) issue afresh: this also re-checks
      // whether an admin has since confirmed the user, and refreshes the device inventory.
      const issued = await this.issue(username)
      if (!issued) {
        // Could not reach the issuer — leave any prior confirmed flag untouched, return a fresh
        // token only if we still hold a trusted one.
        return stored && stored.trustState === 'trusted' && this.isAccessFresh(stored) ? stored.accessToken : null
      }
      const confirmed = issued.trustState === 'trusted'
      await this.variableService.set(this.confirmKey(username), confirmed)
      return confirmed ? issued.accessToken : null
    } catch (e) {
      console.log('ImprovedCredentialService.ensureCredential failed: ' + e)
      return null
    }
  }

  /** The stored access token for the sync engine to present as Bearer. */
  async getAccessToken(username: string): Promise<string | null> {
    const stored = await this.getStored(username)
    return stored && stored.trustState === 'trusted' ? stored.accessToken : null
  }

  /**
   * The user's fresh access token for an upload, whatever her trust; re-issues a lapsed one. Never throws.
   * @param username the uploading user; the signed-in user when omitted
   * @returns the access token, or null when none can be had
   */
  async getUploadCredential(username?: string): Promise<string | null> {
    try {
      const user = username || this.userService.getCurrentUser()
      if (!user) { return null }
      let stored = await this.getStored(user)
      if (!this.isAccessFresh(stored)) {
        await this.ensureCredential(user)
        stored = await this.getStored(user)
      }
      return this.isAccessFresh(stored) ? stored.accessToken : null
    } catch (e) {
      return null
    }
  }

  /**
   * Headers for `/upload` and the media upload: the upload token, plus `x-device-credential` in an improved-sync group.
   * @param appConfig the app config
   * @param username the uploading user; the signed-in user when omitted
   */
  async uploadHeaders(appConfig: any, username?: string): Promise<HttpHeaders> {
    let headers = new HttpHeaders({ 'Authorization': appConfig.uploadToken })
    if (appConfig.syncCompatibilityMode === 'improved') {
      const token = await this.getUploadCredential(username)
      if (token) { headers = headers.set('x-device-credential', token) }
    }
    return headers
  }

  /**
   * The admin sync scope the server delivered at the last issue (never from the client-writable
   * profile). Returns null when no credential has been issued yet. Never throws.
   */
  async getDeliveredScope(username: string): Promise<{ syncScope: Array<any>, syncCreatedByMe: boolean } | null> {
    // Not getStored(): it answers a failed read as "nothing stored", and the scope resolver would then
    // sync with the wrong scope. A failed read throws.
    const stored = await this.variableService.get(this.credKey(username))
    if (!stored || !Array.isArray(stored.syncScope)) { return null }
    return { syncScope: stored.syncScope, syncCreatedByMe: stored.syncCreatedByMe !== false }
  }

  /**
   * Discard the stored credential so the next issue mints a fresh one; called when the server
   * rejects the cached token (HTTP 401). Never throws.
   */
  async invalidate(username: string): Promise<void> {
    try { await this.variableService.set(this.credKey(username), null) } catch (e) { /* ignore */ }
  }

  /**
   * Force a re-issue and return the fresh access token when trusted (else null). Used by the sync
   * engine to recover from a 401 in one retry: drop the rejected credential, mint a new one against
   * the CURRENT server secret. Never throws.
   */
  async reissueAccessToken(username: string): Promise<string | null> {
    await this.invalidate(username)
    return await this.ensureCredential(username)
  }

  /**
   * Sign in on this device against the server-only `{group}-accounts` store; stores the credential
   * and returns the bound `userProfileId` + `profile` to adopt (never mint a duplicate).
   * `mustChangePassword` (409) and `invalid` (401) are surfaced. Never throws.
   */
  async accountLogin(username: string, password: string): Promise<{ ok: boolean, userProfileId?: string, profile?: any, trustState?: string, mustChangePassword?: boolean, invalid?: boolean, locked?: boolean }> {
    try {
      const appConfig = await this.appConfigService.getAppConfig()
      const deviceId = await this.getDeviceId()
      const res: any = await this.withinTimeout(this.http.post(
        `${appConfig.serverUrl}app/${appConfig.groupId}/device/${deviceId}/account/login`,
        { username, password },
        { headers: new HttpHeaders({ 'Authorization': appConfig.uploadToken }) }
      ).toPromise())
      if (!res || !res.ok || !res.accessToken) { return { ok: false } }
      const cred: StoredCredential = {
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        trustState: res.trustState || 'unconfirmed',
        accessExpiresAt: res.accessExpiresAt,
        userProfileId: res.userProfileId,
        syncScope: Array.isArray(res.syncScope) ? res.syncScope : [],
        syncCreatedByMe: res.syncCreatedByMe !== false
      }
      await this.variableService.set(this.credKey(username), cred)
      await this.variableService.set(this.confirmKey(username), cred.trustState === 'trusted')
      return { ok: true, userProfileId: res.userProfileId, profile: res.profile, trustState: res.trustState }
    } catch (e) {
      if (e && e.status === 409) { return { ok: false, mustChangePassword: true } }
      if (e && e.status === 401) { return { ok: false, invalid: true } }
      if (e && e.status === 423 && e.error && e.error.error === 'user_locked') { return { ok: false, locked: true } }
      console.log('ImprovedCredentialService.accountLogin failed: ' + e)
      return { ok: false }
    }
  }

  /**
   * Rotate an admin-set temp password and complete the login in one call (the `accountLogin` 409 case).
   * Failure reasons: `invalid` (401), `weak` (400), `unchanged` (400). Never throws.
   */
  async changeAccountPassword(username: string, currentPassword: string, newPassword: string): Promise<{ ok: boolean, userProfileId?: string, profile?: any, trustState?: string, invalid?: boolean, weak?: boolean, unchanged?: boolean }> {
    try {
      const appConfig = await this.appConfigService.getAppConfig()
      const deviceId = await this.getDeviceId()
      const res: any = await this.withinTimeout(this.http.post(
        `${appConfig.serverUrl}app/${appConfig.groupId}/device/${deviceId}/account/change-password`,
        { username, currentPassword, newPassword },
        { headers: new HttpHeaders({ 'Authorization': appConfig.uploadToken }) }
      ).toPromise())
      if (!res || !res.ok || !res.accessToken) { return { ok: false } }
      const cred: StoredCredential = {
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        trustState: res.trustState || 'unconfirmed',
        accessExpiresAt: res.accessExpiresAt,
        userProfileId: res.userProfileId,
        syncScope: Array.isArray(res.syncScope) ? res.syncScope : [],
        syncCreatedByMe: res.syncCreatedByMe !== false
      }
      await this.variableService.set(this.credKey(username), cred)
      await this.variableService.set(this.confirmKey(username), cred.trustState === 'trusted')
      return { ok: true, userProfileId: res.userProfileId, profile: res.profile, trustState: res.trustState }
    } catch (e) {
      if (e && e.status === 401) { return { ok: false, invalid: true } }
      if (e && e.status === 400) {
        const reason = e.error && e.error.error
        if (reason === 'password_unchanged') { return { ok: false, unchanged: true } }
        return { ok: false, weak: true }
      }
      console.log('ImprovedCredentialService.changeAccountPassword failed: ' + e)
      return { ok: false }
    }
  }

  // Persisted force-password-change marker; survives logout and applies to offline logins.
  // Cleared only after a successful password change or sign-in on this device.
  private forcedChangeKey(username: string) { return `improved-forced-password-change-${username}` }

  async isForcedPasswordChange(username: string): Promise<boolean> {
    try { return (await this.variableService.get(this.forcedChangeKey(username))) === true } catch (e) { return false }
  }
  async setForcedPasswordChange(username: string): Promise<void> {
    try { await this.variableService.set(this.forcedChangeKey(username), true) } catch (e) { /* best-effort */ }
  }
  async clearForcedPasswordChange(username: string): Promise<void> {
    try { await this.variableService.set(this.forcedChangeKey(username), false) } catch (e) { /* best-effort */ }
  }

  private sealIterations = SEAL_ITERATIONS
  private serverTimeoutMs = 10000

  /**
   * Waits for a server call for at most `serverTimeoutMs`, then fails it as unreachable (status 0).
   * @param work the pending server call
   * @returns the server's answer
   */
  private withinTimeout<T>(work: Promise<T>): Promise<T> {
    let timer
    const gaveUp = new Promise<T>((_, reject) => { timer = setTimeout(() => reject({ status: 0, timeout: true }), this.serverTimeoutMs) })
    return Promise.race([work, gaveUp]).then(
      res => { clearTimeout(timer); return res },
      e => { clearTimeout(timer); throw e })
  }
  private pendingServerPasswordKey(username: string) { return `improved-pending-server-password-${username}` }

  /**
   * The server password kept on this tablet after an offline change, opened with her local password.
   * @returns the kept password, or null when none is kept or it does not open
   */
  async pendingServerPassword(username: string, localPassword: string): Promise<string | null> {
    try {
      const sealed = await this.variableService.get(this.pendingServerPasswordKey(username))
      return sealed ? await openSealedPassword(sealed, localPassword) : null
    } catch (e) { return null }
  }

  private async clearPendingServerPassword(username: string): Promise<void> {
    try { await this.variableService.set(this.pendingServerPasswordKey(username), null) } catch (e) { /* best-effort */ }
  }

  /**
   * One bounded `change-password` call. Drops the kept password when the server took the new one
   * (`rotated`) or refused the old one with 401 (`reset`); otherwise `kept`. Never throws.
   */
  private async changeServerPassword(username: string, serverPassword: string, newPassword: string): Promise<'rotated' | 'reset' | 'kept'> {
    const res: any = await this.withinTimeout(this.changeAccountPassword(username, serverPassword, newPassword))
      .catch(() => ({ ok: false }))
    if (res && res.ok) { await this.clearPendingServerPassword(username); return 'rotated' }
    if (res && res.invalid) { await this.clearPendingServerPassword(username); return 'reset' }
    return 'kept'
  }

  /**
   * After a local password change: move the server account to the new password. When the server cannot
   * be reached, keep the server password sealed under the new one for the next login.
   * @param serverPassword the password the server account has now
   */
  async rotateServerPassword(username: string, serverPassword: string, newPassword: string): Promise<'rotated' | 'reset' | 'kept'> {
    const result = await this.changeServerPassword(username, serverPassword, newPassword)
    if (result === 'kept') {
      const sealed = await sealPassword(serverPassword, newPassword, this.sealIterations)
      try { await this.variableService.set(this.pendingServerPasswordKey(username), sealed) } catch (e) { /* best-effort */ }
    }
    return result
  }

  /**
   * At login: if a server password is kept, move the server account to the password she signed in with.
   * @returns `none` when nothing is kept, or when it does not open (which drops it)
   */
  async syncServerPassword(username: string, password: string): Promise<'none' | 'rotated' | 'reset' | 'kept'> {
    let sealed
    try { sealed = await this.variableService.get(this.pendingServerPasswordKey(username)) } catch (e) { return 'none' }
    if (!sealed) { return 'none' }
    const serverPassword = await openSealedPassword(sealed, password)
    if (!serverPassword) { await this.clearPendingServerPassword(username); return 'none' }
    return this.changeServerPassword(username, serverPassword, password)
  }

  /**
   * Poll the server for the central account's status without sending the password or receiving the
   * hash, to detect an admin password reset. Returns null when offline or no account. Never throws.
   */
  async getAccountStatus(username: string): Promise<{ exists: boolean, active?: boolean, mustChangePassword?: boolean, updatedAt?: number } | null> {
    try {
      const appConfig = await this.appConfigService.getAppConfig()
      if (appConfig.syncCompatibilityMode !== 'improved') { return null }
      const deviceId = await this.getDeviceId()
      const res: any = await this.withinTimeout(this.http.get(
        `${appConfig.serverUrl}app/${appConfig.groupId}/device/${deviceId}/account/status?username=${encodeURIComponent(username)}`,
        { headers: new HttpHeaders({ 'Authorization': appConfig.uploadToken }) }
      ).toPromise())
      if (!res || !res.ok || !res.exists) { return res && res.ok ? { exists: false } : null }
      return { exists: true, active: res.active !== false, mustChangePassword: res.mustChangePassword === true, updatedAt: res.updatedAt || 0 }
    } catch (e) {
      // Offline / unreachable — do not enforce (the periodic check retries later).
      return null
    }
  }

  /**
   * D66 prerequisite — is a username free to REGISTER a new account in this group? Server-authoritative
   * (reads `{group}-accounts`). Returns `available`/`hasAccount`, or null when the server is unreachable
   * (⇒ the wizard doesn't block; register-time settles it). Never throws.
   */
  async usernameAvailable(username: string, userProfileId = ''): Promise<{ available: boolean, hasAccount: boolean } | null> {
    try {
      const appConfig = await this.appConfigService.getAppConfig()
      const res: any = await this.withinTimeout(this.http.get(
        `${appConfig.serverUrl}app/${appConfig.groupId}/account/username-available?username=${encodeURIComponent(username)}` +
          (userProfileId ? `&userProfileId=${encodeURIComponent(userProfileId)}` : ''),
        { headers: new HttpHeaders({ 'Authorization': appConfig.uploadToken }) }
      ).toPromise())
      if (!res || !res.ok) { return null }
      return { available: res.available !== false, hasAccount: res.hasAccount === true }
    } catch (e) {
      return null
    }
  }

  // ─── S3c: self-registration wizard support ────────────────────────────────────────────────

  /**
   * Reads the public subset of the group's improved-sync config (never the entry code).
   * Returns null when unreachable; the wizard then uses the baked app-config.json. Never throws.
   */
  /**
   * The password rule the server enforces for this group; offline, the group's rule from app-config.
   * @returns policy (regex source, '' for none) and recipe (the text shown to the user)
   */
  async getPasswordRule(): Promise<{ policy: string, recipe: string }> {
    const live = await this.getRegistrationConfig()
    if (live && live.passwordPolicy) { return { policy: live.passwordPolicy, recipe: live.passwordRecipe || '' } }
    const appConfig: any = await this.appConfigService.getAppConfig()
    return { policy: appConfig.passwordPolicy || '', recipe: appConfig.passwordRecipe || '' }
  }

  async getRegistrationConfig(): Promise<{ registrationMode: string, defaultTrust: string, defaultDirection: string, reusableEntryCode: boolean, codeRequired: boolean, passwordPolicy?: string, passwordRecipe?: string } | null> {
    try {
      const appConfig = await this.appConfigService.getAppConfig()
      const res: any = await this.withinTimeout(this.http.get(
        `${appConfig.serverUrl}app/${appConfig.groupId}/registration/config`,
        { headers: new HttpHeaders({ 'Authorization': appConfig.uploadToken }) }
      ).toPromise())
      if (!res || !res.ok) { return null }
      return {
        registrationMode: res.registrationMode,
        defaultTrust: res.defaultTrust,
        defaultDirection: res.defaultDirection,
        reusableEntryCode: res.reusableEntryCode,
        codeRequired: !!res.codeRequired,
        passwordPolicy: res.passwordPolicy,
        passwordRecipe: res.passwordRecipe
      }
    } catch (e) {
      return null
    }
  }

  /**
   * Validates an entry code via the server precheck endpoint without creating anything.
   * Returns the verdict, or 'offline' when unreachable. Never throws.
   */
  async precheckEntryCode(entryCode: string): Promise<'accepted' | 'invalid' | 'code_required' | 'pending' | 'offline'> {
    try {
      const appConfig = await this.appConfigService.getAppConfig()
      const res: any = await this.withinTimeout(this.http.post(
        `${appConfig.serverUrl}app/${appConfig.groupId}/registration/code-precheck`,
        { entryCode },
        { headers: new HttpHeaders({ 'Authorization': appConfig.uploadToken }) }
      ).toPromise())
      return res && res.ok && res.result ? res.result : 'offline'
    } catch (e) {
      return 'offline'
    }
  }

  /**
   * POST `credential/issue` with the entry code; returns trusted / unconfirmed (issued),
   * rejected (403 registration_code_required) or offline (other failure). Never throws.
   */
  async registerWithEntryCode(username: string, entryCode: string, syncScope?: Array<any>, syncCreatedByMe?: boolean, account?: { password?: string, optOut?: boolean }): Promise<'trusted' | 'unconfirmed' | 'rejected' | 'offline'> {
    try {
      const appConfig = await this.appConfigService.getAppConfig()
      const profile: any = await this.userService.getUserProfile(username)
      if (!profile || !profile._id) { return 'offline' }
      const deviceId = await this.getDeviceId()
      const inventory = await this.collectInventory()
      // D71 Path A: the wizard's cross-device-login checkbox. Checked ⇒ send the password once over
      // HTTPS so the server hashes it into `{group}-accounts`; unchecked ⇒ send accountOptOut so the
      // server records a marker and never prompts a migration popup. Absent ⇒ unchanged behavior.
      const accountFields = account && account.password ? { accountPassword: account.password }
        : account && account.optOut ? { accountOptOut: true } : {}
      const res: any = await this.withinTimeout(this.http.post(
        `${appConfig.serverUrl}app/${appConfig.groupId}/device/${deviceId}/credential/issue`,
        // syncScope = the wizard's self-selected scope; the server seeds the server-only store with it
        // (only when nothing is on record yet), so this first-run scope survives without ever making
        // the client-writable profile the authority.
        { username, userProfileId: profile._id, entryCode, syncScope: Array.isArray(syncScope) ? syncScope : undefined, syncCreatedByMe, inventory, ...accountFields },
        { headers: new HttpHeaders({ 'Authorization': appConfig.uploadToken }) }
      ).toPromise())
      if (!res || !res.ok || !res.accessToken) { return 'offline' }
      const cred: StoredCredential = {
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        trustState: res.trustState || 'unconfirmed',
        accessExpiresAt: res.accessExpiresAt,
        userProfileId: profile._id,
        syncScope: Array.isArray(res.syncScope) ? res.syncScope : [],
        syncCreatedByMe: res.syncCreatedByMe !== false
      }
      await this.variableService.set(this.credKey(username), cred)
      const confirmed = cred.trustState === 'trusted'
      await this.variableService.set(this.confirmKey(username), confirmed)
      return confirmed ? 'trusted' : 'unconfirmed'
    } catch (e) {
      if (e && e.status === 403) { return 'rejected' }
      console.log('ImprovedCredentialService.registerWithEntryCode failed: ' + e)
      return 'offline'
    }
  }

  // ─── S3d: QR / claim entry doors ────────────────────────────────────────────────────────────

  /**
   * Resolve a personal QR token or claim-by-field code to a pre-created profile; creates nothing.
   * Returns the server payload or null when offline. Never throws.
   */
  async claimResolve(body: { qrToken?: string, claimCode?: string }): Promise<any | null> {
    try {
      const appConfig = await this.appConfigService.getAppConfig()
      const res: any = await this.withinTimeout(this.http.post(
        `${appConfig.serverUrl}app/${appConfig.groupId}/registration/claim`,
        body,
        { headers: new HttpHeaders({ 'Authorization': appConfig.uploadToken }) }
      ).toPromise())
      return res && res.ok ? res : null
    } catch (e) {
      return null
    }
  }

  /**
   * POST `credential/issue` with a personal token / claim code (consumed once). Assumes the local
   * profile was already adopted. Returns 'trusted', 'rejected' (403) or 'offline'. Never throws.
   */
  async registerWithClaim(username: string, claim: { qrToken?: string, claimCode?: string, secondDevice?: boolean }): Promise<'trusted' | 'rejected' | 'offline'> {
    try {
      const appConfig = await this.appConfigService.getAppConfig()
      const profile: any = await this.userService.getUserProfile(username)
      if (!profile || !profile._id) { return 'offline' }
      const deviceId = await this.getDeviceId()
      const inventory = await this.collectInventory()
      // Renewal proof: the server re-issues trust only to a device showing it holds this user's
      // credential, and the refresh token is that proof. Absent or lapsed, the user signs in once.
      const prior = await this.getStored(username)
      // Held BEFORE the POST, so a request that dies in flight still leaves the claim behind for
      // `issue()` to replay. Cleared below only once the server has actually answered.
      // The same claim tried again keeps its key; a different claim gets a new one.
      const held = await this.getPendingClaim(username)
      const sameClaim = held && held.qrToken === claim.qrToken && held.claimCode === claim.claimCode && held.idempotencyKey
      const idempotencyKey = sameClaim ? held.idempotencyKey : this.newIdempotencyKey()
      await this.setPendingClaim(username, { qrToken: claim.qrToken, claimCode: claim.claimCode, idempotencyKey })
      const res: any = await this.withinTimeout(this.http.post(
        `${appConfig.serverUrl}app/${appConfig.groupId}/device/${deviceId}/credential/issue`,
        { username, userProfileId: profile._id, claimToken: claim.qrToken, claimCode: claim.claimCode, idempotencyKey, secondDevice: claim.secondDevice === true, inventory },
        { headers: new HttpHeaders({ 'Authorization': appConfig.uploadToken }) }
      ).toPromise())
      if (!res || !res.ok || !res.accessToken) { return 'offline' }
      const cred: StoredCredential = {
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        trustState: res.trustState || 'unconfirmed',
        accessExpiresAt: res.accessExpiresAt,
        userProfileId: profile._id,
        syncScope: Array.isArray(res.syncScope) ? res.syncScope : [],
        syncCreatedByMe: res.syncCreatedByMe !== false
      }
      await this.variableService.set(this.credKey(username), cred)
      const confirmed = cred.trustState === 'trusted'
      await this.variableService.set(this.confirmKey(username), confirmed)
      if (confirmed) { await this.clearPendingClaim(username) }
      // A claim should always resolve to 'trusted'; a non-trusted result is an anomaly we surface as
      // offline so the wizard doesn't wrongly report activation.
      return confirmed ? 'trusted' : 'offline'
    } catch (e) {
      // The server read the claim and refused it. Keeping it would replay a refusal forever.
      if (e && e.status === 403) { await this.clearPendingClaim(username); return 'rejected' }
      console.log('ImprovedCredentialService.registerWithClaim failed: ' + e)
      return 'offline'
    }
  }

  /**
   * POST the trust event to `credential/issue`. Leaves the entry-door hint to the server default
   * (`unconfirmed`): a plain login must not self-assert trust.
   */
  private async issue(username: string): Promise<StoredCredential | null> {
    try {
      const appConfig = await this.appConfigService.getAppConfig()
      const profile: any = await this.userService.getUserProfile(username)
      if (!profile || !profile._id) { return null }
      const deviceId = await this.getDeviceId()
      const inventory = await this.collectInventory()
      // Renewal proof: the server re-issues trust only to a device showing it holds this user's
      // credential, and the refresh token is that proof. Absent or lapsed, the user signs in once.
      const prior = await this.getStored(username)
      // A claim whose registration POST never reached the server rides along here until it does.
      // Absent — the ordinary case — the body is exactly what it always was, and the server's claim
      // branch (`if (claimToken || claimCode)`) stays untouched.
      const pending = await this.getPendingClaim(username)
      const res: any = await this.withinTimeout(this.http.post(
        `${appConfig.serverUrl}app/${appConfig.groupId}/device/${deviceId}/credential/issue`,
        {
          username, userProfileId: profile._id, inventory,
          refreshToken: prior ? prior.refreshToken : undefined,
          ...(pending ? { claimToken: pending.qrToken, claimCode: pending.claimCode, idempotencyKey: pending.idempotencyKey } : {})
        },
        { headers: new HttpHeaders({ 'Authorization': appConfig.uploadToken }) }
      ).toPromise())
      if (!res || !res.ok || !res.accessToken) { return null }
      if (pending) { await this.clearPendingClaim(username) }
      const cred: StoredCredential = {
        accessToken: res.accessToken,
        refreshToken: res.refreshToken,
        trustState: res.trustState || 'unconfirmed',
        accessExpiresAt: res.accessExpiresAt,
        userProfileId: profile._id,
        syncScope: Array.isArray(res.syncScope) ? res.syncScope : [],
        syncCreatedByMe: res.syncCreatedByMe !== false
      }
      await this.variableService.set(this.credKey(username), cred)
      // FINDING 53 - an issue that succeeded retires whatever the last refusal was, so a screen
      // cannot keep offering a door that is no longer needed.
      await this.clearRefusal(username)
      return cred
    } catch (e) {
      // FINDING 53 - keep WHY, not just that it failed. The server's error string is what decides
      // which door to offer, and it is the only thing that distinguishes "you need a code" from
      // "you need to sign in" from "the network is down".
      await this.recordRefusal(username, e)
      // A 403 is the server having READ the claim and refused it (`claim_already_used` on a second
      // device, `invalid_claim`, `claim_ambiguous`). Replaying it would never produce a different
      // answer. A 429 lockout or a dropped request is not an answer, so the claim survives those.
      if (e && e.status === 403) { await this.clearPendingClaim(username) }
      console.log('ImprovedCredentialService.issue failed: ' + e)
      return null
    }
  }

  /**
   * Store the server's refusal (403 or 423 with a known error string) so a screen can offer the right door.
   * Anything else (timeout, 500, offline) is not a refusal and clears the stored one instead.
   */
  private async recordRefusal(username: string, e: any) {
    const status = e && e.status
    const error = (e && e.error && e.error.error) || null
    const isRefusal = isRefusalStatus(status, error)
    // FINDING 54 - a lockout answers 429 and carries how long is left; keep it so the screen can say
    // "try again in N minutes" instead of repeating "wrong code".
    const retryAfterSeconds = (e && e.error && e.error.retryAfterSeconds) || null
    const attemptsRemaining = (e && e.error && typeof e.error.attemptsRemaining === 'number')
      ? e.error.attemptsRemaining : null
    try {
      if (isRefusal) {
        await this.variableService.set(this.refusalKey(username), { error, status, at: Date.now(), retryAfterSeconds, attemptsRemaining })
      } else {
        await this.variableService.set(this.refusalKey(username), null)
      }
    } catch (err) { /* the refusal is a hint for the UI; never let storing it break a sync */ }
  }

  /**
   * FINDING 53 - the last refusal for this user, or null. `null` covers both "never refused" and
   * "the last attempt failed for a reason the teacher cannot act on".
   */
  async getRefusal(username: string): Promise<{ error: string, status: number, at: number, retryAfterSeconds?: number, attemptsRemaining?: number } | null> {
    try { return await this.variableService.get(this.refusalKey(username)) || null } catch (e) { return null }
  }

  /**
   * FINDING 53 - which door to offer, from the server's own error string. The table itself is in
   * `shared/sync/refusal-door.js`, where the server's jest suite tests it against the handler that
   * emits those strings; see that module for what each door means and why the set is closed.
   */
  async refusalDoor(username: string): Promise<'code' | 'sign-in' | 'locked' | 'wait' | null> {
    const refusal = await this.getRefusal(username)
    // A refusal past its age is no longer evidence; `isRefusalFresh` also covers a missing timestamp
    // and a moved clock.
    if (!isRefusalFresh(refusal, Date.now())) { return null }
    return refusalDoorFor(refusal.error)
  }

  /**
   * Whether the server says this user is locked, asked afresh: always POSTs an issue, because
   * `ensureCredential` skips the server while a trusted token is fresh. Offline is not locked.
   */
  async isUserLocked(username: string): Promise<boolean> {
    await this.issue(username)
    const refusal = await this.getRefusal(username)
    return isRefusalFresh(refusal, Date.now()) && refusal.error === 'user_locked'
  }

  /** FINDING 53 - clear the stored refusal once a door has been walked through. */
  async clearRefusal(username: string) {
    try { await this.variableService.set(this.refusalKey(username), null) } catch (e) { /* ignore */ }
  }
}
