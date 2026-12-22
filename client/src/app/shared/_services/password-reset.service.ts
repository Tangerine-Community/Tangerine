/**
 * Client password-reset flow: after an admin approves a reset, the device recovers its vault key
 * (server escrow, or security-answer wrap offline) and re-wraps it under the new password, so no
 * data is lost. Pairs with `server/src/routes/device-password-reset.js`.
 */
import { Injectable } from '@angular/core'
import { HttpClient } from '@angular/common/http'
import { VaultRecoveryService, VaultEscrow } from './vault-recovery.service'

export interface ResetState {
  approved: boolean
  userProfileId?: string
  serverRecovery?: { keyId: string } | null
}

@Injectable({
  providedIn: 'root'
})
export class PasswordResetService {

  constructor(
    private http: HttpClient,
    private vaultRecovery: VaultRecoveryService
  ) {}

  /**
   * Poll the server for an approved reset. Called on sync/login (the fallback path when a
   * push notification was not received). Fails soft: offline => { approved: false }.
   */
  async checkResetState(serverUrl: string, groupId: string, deviceId: string): Promise<ResetState> {
    try {
      const url = `${serverUrl}${groupId}/device/${deviceId}/reset-state`
      return await this.http.get<ResetState>(url).toPromise()
    } catch (e) {
      return { approved: false }
    }
  }

  /**
   * ONLINE reset: recover the vault key via the server-recovery wrap, then re-wrap under the
   * new password. Returns the updated escrow envelope to persist. Requires the server to
   * have released the recovery key material for this device/user.
   */
  resetWithServerRecovery(
    escrow: VaultEscrow,
    serverRecoveryKey: string,
    newPassword: string
  ): VaultEscrow {
    const vaultKey = this.vaultRecovery.unwrapWithServerRecovery(escrow, serverRecoveryKey)
    return this.vaultRecovery.rewrapPassword(escrow, vaultKey, newPassword)
  }

  /**
   * OFFLINE reset: recover the vault key via the security-answer wrap, then re-wrap under
   * the new password. No connectivity required.
   */
  resetWithSecurityAnswer(
    escrow: VaultEscrow,
    securityAnswer: string,
    newPassword: string
  ): VaultEscrow {
    const vaultKey = this.vaultRecovery.unwrapWithSecurityAnswer(escrow, securityAnswer)
    return this.vaultRecovery.rewrapPassword(escrow, vaultKey, newPassword)
  }

  /** Tell the server the device has completed its re-wrap so the flag is not re-served. */
  async acknowledgeReset(serverUrl: string, groupId: string, deviceId: string): Promise<void> {
    try {
      const url = `${serverUrl}${groupId}/device/${deviceId}/reset-acknowledge`
      await this.http.post(url, {}).toPromise()
    } catch (e) {
      // Best-effort; server also clears on next successful credential use.
    }
  }
}
