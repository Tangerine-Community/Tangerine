/**
 * Vault-key escrow for non-destructive recovery: the lockbox is encrypted with one random vault
 * key, wrapped by password, security answer (offline) and server recovery (T_RECOVERY_ESCROW).
 * Additive and standalone: it does not yet replace LockBoxService.
 */
import { Injectable } from '@angular/core'
import * as CryptoJS from 'crypto-js'

export enum WrapKind {
  Password = 'password',
  SecurityAnswer = 'securityAnswer',
  ServerRecovery = 'serverRecovery'
}

/** A vault key encrypted under one particular secret. */
export interface KeyWrap {
  kind: WrapKind
  /** AES ciphertext of the vault key. */
  ciphertext: string
  /**
   * For ServerRecovery: identifier of the server recovery key used, so the server can
   * unwrap during a backend-approved reset. Undefined for local wraps.
   */
  serverKeyId?: string
}

/** The escrow envelope stored per user (alongside, or inside, the lockbox record). */
export interface VaultEscrow {
  userId: string
  wraps: KeyWrap[]
}

@Injectable({
  providedIn: 'root'
})
export class VaultRecoveryService {

  /** Generate a fresh 256-bit vault key as a hex string. */
  generateVaultKey(): string {
    return CryptoJS.lib.WordArray.random(32).toString(CryptoJS.enc.Hex)
  }

  /**
   * Normalize a security answer so the derived key is deterministic regardless of how the
   * user typed it (case / surrounding whitespace / internal double-spaces). Paired with the
   * select-of-5 question keys from the language file — see DESIGN.md §7.
   */
  normalizeAnswer(answer: string): string {
    return (answer || '').trim().toLowerCase().replace(/\s+/g, ' ')
  }

  private wrap(vaultKey: string, secret: string): string {
    return CryptoJS.AES.encrypt(vaultKey, secret).toString()
  }

  private unwrap(ciphertext: string, secret: string): string {
    const bytes = CryptoJS.AES.decrypt(ciphertext, secret)
    const key = bytes.toString(CryptoJS.enc.Utf8)
    if (!key) {
      throw new Error('vault-recovery: wrong secret — could not unwrap vault key')
    }
    return key
  }

  /**
   * Create the full escrow envelope at the trust event.
   * @param securityAnswer the user's written answer to a chosen question key.
   * @param serverRecovery optional { key, keyId }. Omit when T_RECOVERY_ESCROW is false —
   *   the envelope then carries only the password + security-answer wraps.
   */
  createEscrow(
    userId: string,
    vaultKey: string,
    password: string,
    securityAnswer: string,
    serverRecovery?: { key: string; keyId: string }
  ): VaultEscrow {
    const wraps: KeyWrap[] = [
      { kind: WrapKind.Password, ciphertext: this.wrap(vaultKey, password) },
      {
        kind: WrapKind.SecurityAnswer,
        ciphertext: this.wrap(vaultKey, this.normalizeAnswer(securityAnswer))
      }
    ]
    if (serverRecovery) {
      wraps.push({
        kind: WrapKind.ServerRecovery,
        ciphertext: this.wrap(vaultKey, serverRecovery.key),
        serverKeyId: serverRecovery.keyId
      })
    }
    return { userId, wraps }
  }

  private findWrap(escrow: VaultEscrow, kind: WrapKind): KeyWrap | undefined {
    return escrow.wraps.find(w => w.kind === kind)
  }

  /** Normal login: recover the vault key with the daily password. */
  unwrapWithPassword(escrow: VaultEscrow, password: string): string {
    const w = this.findWrap(escrow, WrapKind.Password)
    if (!w) { throw new Error('vault-recovery: no password wrap present') }
    return this.unwrap(w.ciphertext, password)
  }

  /** Offline recovery: recover the vault key with the (normalized) security answer. */
  unwrapWithSecurityAnswer(escrow: VaultEscrow, securityAnswer: string): string {
    const w = this.findWrap(escrow, WrapKind.SecurityAnswer)
    if (!w) { throw new Error('vault-recovery: no security-answer wrap present') }
    return this.unwrap(w.ciphertext, this.normalizeAnswer(securityAnswer))
  }

  /** Online recovery: recover the vault key with the server-held recovery key. */
  unwrapWithServerRecovery(escrow: VaultEscrow, serverRecoveryKey: string): string {
    const w = this.findWrap(escrow, WrapKind.ServerRecovery)
    if (!w) { throw new Error('vault-recovery: no server-recovery wrap present') }
    return this.unwrap(w.ciphertext, serverRecoveryKey)
  }

  /**
   * Non-destructive password reset: given the recovered vault key (via any unwrap above),
   * re-wrap it under the new password. Other wraps are preserved untouched. The vault key —
   * and therefore the lockbox contents — is unchanged.
   */
  rewrapPassword(escrow: VaultEscrow, vaultKey: string, newPassword: string): VaultEscrow {
    return {
      ...escrow,
      wraps: [
        { kind: WrapKind.Password, ciphertext: this.wrap(vaultKey, newPassword) },
        ...escrow.wraps.filter(w => w.kind !== WrapKind.Password)
      ]
    }
  }
}
