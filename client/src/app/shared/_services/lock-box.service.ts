import { LockBoxContents } from './../_classes/lock-box-contents.class';
import * as CryptoJS from 'crypto-js';
import { Injectable } from '@angular/core';
import { LockBox } from './../_classes/lock-box.class'
import { DB } from '../_factories/db.factory';
// Improved SP1 (feat/sp1-two-way-sync) — vault-key escrow backing (P3). See DESIGN.md §7.
import { VaultRecoveryService, VaultEscrow } from './vault-recovery.service';

@Injectable({
  providedIn: 'root'
})
export class LockBoxService {

  db = DB('tangerine-lock-boxes')
  _openLockBoxes = []

  constructor(
    private vaultRecovery: VaultRecoveryService
  ) { }

  async uninstall() {
    await this.db.destroy()
  }

  async fillLockBox(username:string, password:string, lockBoxContents:LockBoxContents ) {
    let lockBox = new LockBox()
    try {
      lockBox = await this.db.get(username)
    } catch (e) {
      //
    }
    lockBox.contents = lockBoxContents
    await this.db.put({
      ...lockBox,
      _id: username,
      contents: CryptoJS.AES.encrypt(JSON.stringify(lockBox.contents), password).toString()
    })
  }

  lockBoxIsOpen(username) {
    return this.getOpenLockBoxes().find(lockBox => lockBox._id === username)
      ? true
      : false
  }

  getOpenLockBox(username = ''):LockBox {
    // If no username specified, assume there is only one open lockbox and that's what we want.
    // The idea of multiple open lockboxes may go away... But may come in handy when updating lockboxes, we'll see.
    return username
      ? this.getOpenLockBoxes().find(lockBox => lockBox._id === username)
      : this.getOpenLockBoxes()[0]

  }

  closeLockBox(username) {
    this.setOpenLockBoxes(
      this.getOpenLockBoxes()
        .filter(lockBox => lockBox._id !== username)
    )
  }

  async openLockBox(username, password) {
    const lockBoxData = await this.db.get(username)
    const lockBoxContentsDescrypted = CryptoJS.AES.decrypt(lockBoxData.contents, password)
    const codepage = CryptoJS.enc.Utf8
    const lockBox = <LockBox>{
      ...lockBoxData,
      contents: JSON.parse(lockBoxContentsDescrypted.toString(codepage))
    }
    const openLockBoxes = this.getOpenLockBoxes()
    openLockBoxes.push(lockBox)
    this.setOpenLockBoxes(openLockBoxes)
  }

  getOpenLockBoxes():Array<LockBox> {
    return this._openLockBoxes
  }

  setOpenLockBoxes(openLockBoxes) {
    this._openLockBoxes = openLockBoxes
  }

  // Vault-key escrow variants: contents are encrypted with a random vault key wrapped by password,
  // security answer and server recovery, so a reset re-wraps the key. Docs carry an `escrow` field;
  // legacy lockboxes without it keep using the methods above.

  /** Finding 121: a lockbox's `_id` IS the username, so a rename moves it. Absent = nothing to move. */
  async renameLockBox(from: string, to: string) {
    let doc: any
    try { doc = await this.db.get(from) } catch (e) { return }
    const { _rev, ...rest } = doc
    await this.db.put({ ...rest, _id: to })
    await this.db.remove(doc)
  }

  /** True if the stored lockbox for this user is escrow-backed (vs. legacy password-encrypted). */
  async isEscrowLockBox(username: string): Promise<boolean> {
    try {
      const doc: any = await this.db.get(username)
      return !!doc.escrow
    } catch (e) {
      return false
    }
  }

  /**
   * Create/refresh an escrow-backed lockbox. On first creation a fresh vault key is minted and
   * wrapped (password + security answer + optional server recovery). On a contents update the
   * EXISTING vault key is recovered via the password and reused, so all wraps stay valid.
   */
  async fillLockBoxEscrow(
    username: string,
    password: string,
    lockBoxContents: LockBoxContents,
    securityAnswer: string,
    serverRecovery?: { key: string; keyId: string }
  ) {
    let existing: any
    try { existing = await this.db.get(username) } catch (e) { existing = null }

    let vaultKey: string
    let escrow: VaultEscrow
    if (existing && existing.escrow) {
      // Reuse the same vault key so we never lose the other wraps / contents.
      vaultKey = this.vaultRecovery.unwrapWithPassword(existing.escrow, password)
      escrow = existing.escrow
    } else {
      vaultKey = this.vaultRecovery.generateVaultKey()
      escrow = this.vaultRecovery.createEscrow(username, vaultKey, password, securityAnswer, serverRecovery)
    }

    await this.db.put({
      ...(existing || {}),
      _id: username,
      escrow,
      contents: CryptoJS.AES.encrypt(JSON.stringify(lockBoxContents), vaultKey).toString()
    })
  }

  /** Open an escrow-backed lockbox using the daily password (recovers the vault key first). */
  async openLockBoxEscrow(username: string, password: string) {
    const doc: any = await this.db.get(username)
    if (!doc.escrow) {
      throw new Error('lock-box: not an escrow lockbox — use openLockBox()')
    }
    const vaultKey = this.vaultRecovery.unwrapWithPassword(doc.escrow, password)
    const decrypted = CryptoJS.AES.decrypt(doc.contents, vaultKey).toString(CryptoJS.enc.Utf8)
    const lockBox = <LockBox>{ ...doc, contents: JSON.parse(decrypted) }
    const openLockBoxes = this.getOpenLockBoxes()
    openLockBoxes.push(lockBox)
    this.setOpenLockBoxes(openLockBoxes)
  }

  /**
   * Non-destructive password reset via the offline security answer: recover the vault key with
   * the answer, re-wrap it under the new password. Contents (encrypted under the unchanged
   * vault key) are preserved.
   */
  async resetLockBoxPasswordWithSecurityAnswer(username: string, securityAnswer: string, newPassword: string) {
    const doc: any = await this.db.get(username)
    const vaultKey = this.vaultRecovery.unwrapWithSecurityAnswer(doc.escrow, securityAnswer)
    doc.escrow = this.vaultRecovery.rewrapPassword(doc.escrow, vaultKey, newPassword)
    await this.db.put(doc)
  }

  /**
   * Non-destructive password reset via the server-recovery key (admin-approved): recover the
   * vault key with the server key, re-wrap under the new password. Contents preserved.
   */
  async resetLockBoxPasswordWithServerRecovery(username: string, serverRecoveryKey: string, newPassword: string) {
    const doc: any = await this.db.get(username)
    const vaultKey = this.vaultRecovery.unwrapWithServerRecovery(doc.escrow, serverRecoveryKey)
    doc.escrow = this.vaultRecovery.rewrapPassword(doc.escrow, vaultKey, newPassword)
    await this.db.put(doc)
  }

}
