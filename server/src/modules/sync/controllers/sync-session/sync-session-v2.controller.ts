import { GroupDeviceService } from './../../../../shared/services/group-device/group-device.service';
import { Controller, Get, Param, Post, Req, HttpException, HttpStatus } from '@nestjs/common';
import { Request } from 'express';
import { SyncSessionInfo, SyncSessionv2Service } from '../../services/sync-session/sync-session-v2.service';
import { DbService } from '../../../../shared/services/db/db.service';
const log = require('tangy-log').log
// Improved SP1 (feat/sp1-two-way-sync): device credential verifier. Plain JS module required
// from src/. Path: controllers/sync-session -> ../../../../device-credential = src/device-credential.
const { verifyDeviceAccessToken } = require('../../../../device-credential')
const { trustDocId, userTrustFromDoc, trustRefusal } = require('../../../../routes/device-credential-issue-doc-readers.js')
// Improved SP1 (feat/sp1-two-way-sync): nudge the server-authoritative reconciles for this group after a
// device syncs it. Debounced + idempotent + a no-op unless the roster module registered an orchestrator,
// so this is safe to call on every session start. NOT the legacy sync-protocol-2 path.
const { onSyncSession } = require('../../../../reconcile-on-sync')

@Controller('sync-session-v2')
export class SyncSessionv2Controller {

  constructor(
    private readonly syncSessionService:SyncSessionv2Service,
    private readonly groupDeviceService:GroupDeviceService,
    private readonly dbService:DbService
  ) { }


  @Get ('start/:groupId/:deviceId/:deviceToken')
  async start(@Param('groupId') groupId:string, @Param('deviceId') deviceId:string, @Param('deviceToken') deviceToken:string, @Req() req:Request):Promise<SyncSessionInfo> {
    // Improved-mode gate: runs BEFORE the legacy try/catch (which swallows errors) so an HttpException
    // reaches the client as a real status. A Bearer token makes the user the sync unit; none falls through to legacy.
    const improvedPayload = await this.enforceImprovedAccess(groupId, deviceId, req)
    if (improvedPayload) {
      // Improved per-user path: authenticated by the Bearer credential + profile trust above.
      const info = await this.syncSessionService.start(groupId, deviceId, improvedPayload.userProfileId)
      // A teacher who LOST a record has her counter moved by the access reconcilers
      // (access-user-ids/access-revision.js); the tablet re-onboards when it changed. Absent = 0.
      info.accessRevision = await this.accessRevisionOf(groupId, improvedPayload.userProfileId)
      onSyncSession(groupId)
      return info
    }

    try {
      if (await this.groupDeviceService.tokenDoesMatch(groupId, deviceId, deviceToken)) {
        const info = await this.syncSessionService.start(groupId, deviceId)
        onSyncSession(groupId)
        return info
      }
      // A refusal must carry a status: an empty 200 reads as a session with no URL, and the client
      // reports it as a connectivity error.
      console.log(`Permission Denied: Device ${deviceId} used incorrect token to start sync session.`)
      throw new HttpException({ error: 'invalid_device_token' }, HttpStatus.UNAUTHORIZED)
    } catch (err) {
      // Re-throw enforcement rejections (they are thrown before this try, but be defensive if a
      // future refactor moves them inside) so lock/credential failures are never swallowed.
      if (err instanceof HttpException) { throw err }
      log.error(`Error in sync-session/start with groupId: ${groupId} deviceId: ${deviceId}`)
      console.log(err)
      throw new HttpException({ error: 'sync_session_start_failed' }, HttpStatus.INTERNAL_SERVER_ERROR)
    }
  }

  /** The user's `accessRevision`, 0 when never bumped; null when the store cannot be read (tablet then keeps what it has). */
  private async accessRevisionOf(groupId:string, userProfileId:string):Promise<number|null> {
    try {
      const doc:any = await this.dbService.instantiate(`${groupId}-devices`).get(trustDocId(userProfileId))
      return Number(doc && doc.accessRevision) || 0
    } catch (e) {
      return (e && (e.status === 404 || e.statusCode === 404)) ? 0 : null
    }
  }

  /**
   * Improved-mode gate: returns the verified per-user token payload for a valid TRUSTED credential, `null`
   * with no Bearer token (legacy path), and throws on a lock or a malformed, invalid or non-trusted token.
   * The device doc is read only for the lock gate; it never authenticates.
   */
  private async enforceImprovedAccess(groupId:string, deviceId:string, req:Request):Promise<any> {
    // Device doc read is best-effort, for the lock gate only. Missing ⇒ no lock.
    let device:any = null
    try {
      device = await this.groupDeviceService.read(groupId, deviceId)
    } catch (e) { /* legacy/unknown device — no lock to enforce */ }

    // 1) Device lock gate (universal — inert unless an admin set locked=true).
    if (device && device.locked === true) {
      const lock = device.lock || {}
      const drainAllowed = lock.policy === 'drainThenLock' && lock.drained !== true
      const isFinalDrain = req.header('x-final-drain') === 'true'
      if (!(drainAllowed && isFinalDrain)) {
        throw new HttpException(
          { error: 'device_locked', message: lock.message || 'This device has been locked by an administrator.', drainAllowed },
          HttpStatus.LOCKED // 423
        )
      }
    }

    // 2) Per-user credential gate. No Bearer token ⇒ this is a legacy request; fall through.
    const auth = req.header('authorization') || ''
    const token = auth.startsWith('Bearer ') ? auth.slice('Bearer '.length).trim() : null
    if (!token) { return null }

    const payload:any = verifyDeviceAccessToken(token)
    if (!payload || !payload.userProfileId) {
      throw new HttpException({ error: 'invalid_credential' }, HttpStatus.UNAUTHORIZED)
    }

    // Reads trust only from the server-only trust store. No record means unconfirmed;
    // any other read failure refuses the request.
    let trustState:string|null = null
    try {
      trustState = userTrustFromDoc(await this.dbService.instantiate(`${groupId}-devices`).get(trustDocId(payload.userProfileId)))
    } catch (e) {
      if (!(e && (e.status === 404 || e.statusCode === 404))) {
        throw new HttpException({ error: 'trust_lookup_failed' }, HttpStatus.SERVICE_UNAVAILABLE)
      }
    }
    // The same refusal as the sync proxy gate: 423 with the wipe signal for locked or blocked, else 401.
    const refusal = trustRefusal(trustState)
    if (refusal) { throw new HttpException(refusal.body, refusal.status) }

    // A user-scoped device lock refuses only that user, even on the final-drain request step 1 lets through.
    const lock = (device && device.lock) || {}
    if (device && device.locked === true && lock.scope === 'user' && lock.userProfileId === payload.userProfileId) {
      throw new HttpException({ error: 'device_locked', message: lock.message || 'Your access on this device has been locked.' }, HttpStatus.LOCKED)
    }

    return payload
  }

}
