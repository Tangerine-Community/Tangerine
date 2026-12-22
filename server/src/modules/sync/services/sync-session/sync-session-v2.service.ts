import { HttpException, HttpStatus, Injectable } from '@nestjs/common';
import { HttpService } from '@nestjs/axios';
import { firstValueFrom } from 'rxjs';
import { SyncSession } from '../../classes/sync-session.class';
import { TangerineConfigService } from '../../../../shared/services/tangerine-config/tangerine-config.service';
import {v4 as UUID} from 'uuid'
import { GroupService } from '../../../../shared/services/group/group.service';
import { ClientUserService } from '../../../../shared/services/client-user/client-user.service';
import { DbService } from '../../../../shared/services/db/db.service';
import { LocationConfig } from 'src/shared/classes/group-device.class';
import { GroupDeviceService } from 'src/shared/services/group-device/group-device.service';
const log = require('tangy-log').log
// The `/db` credential mint is the choke point for the legacy transport, so it stamps the device.
// See `security/sync-transport-readiness.js` — readiness compares this stamp against the proxy's.
const { markDbSyncSeen, shouldStampDbSession } = require('../../../../security/sync-transport-readiness.js')
const { syncUserRoles } = require('../../../../security/provenance.js')
const { isExpiredSessionUser } = require('../../../../security/session-expiry.js')
const { pullAxesFromSync, emptyPullScope } = require('../../../../../../shared/sync/resolve-pull-scope.js')
const { resolveUserSync } = require('../../../../routes/device-credential-issue.js')
const { isNotFound } = require('../../../../util/couch-docs.js')

/**
 * What went wrong in a `bulkDocs`, in words. PouchDB reports `error: true` per doc, or rejects with an array of rows (no `.message`),
 * so neither survives a template literal. Distinct reasons are collapsed with a count so one bad batch cannot fill the log.
 */
function describeBulkDocsFailure (e:any):string {
  const rows = Array.isArray(e) ? e : (e && Array.isArray(e.results) ? e.results : null)
  if (rows) {
    const counts = new Map<string, number>()
    for (const r of rows) {
      if (!r || !r.error) { continue }
      const reason = [r.name, r.reason || r.message].filter(Boolean).join(': ')
        || (r.status ? `status ${r.status}` : 'unknown')
      counts.set(reason, (counts.get(reason) || 0) + 1)
    }
    if (counts.size) {
      return [...counts.entries()].map(([reason, n]) => `${n}x ${reason}`).join(', ')
    }
  }
  if (e instanceof Error) { return e.message }
  if (e && (e.message || e.reason)) { return [e.name, e.reason || e.message].filter(Boolean).join(': ') }
  try { return JSON.stringify(e) } catch (_) { return String(e) }
}

interface HttpError {
  ok: boolean
  reason: string
}

export class SyncSessionInfo {
  // OPTIONAL, and absent on the improved path — see `start()` (finding 73). A CouchDB credential
  // authorises reading the group database in FULL, so it is issued only to the legacy device path,
  // which has no other transport.
  syncSessionUrl?:string
  deviceSyncLocations:Array<LocationConfig>
  // Extra pull axes from the user profile, optional and set only on the improved (userProfileId) path.
  // `createdByUserId` is the profile _id (the `createdBy` stamp); `collectedAtLocations` are the scopes flagged "collected here".
  syncCreatedByMe?:boolean
  createdByUserId?:string
  collectedAtLocations?:Array<LocationConfig>
  // Set when a trust-confirmed user has an empty pull scope: the client pulls own records only and must not emit the broad per-form clause.
  pullOwnRecordsOnly?:boolean
  // The user's per-teacher rebuild counter (access-user-ids/access-revision.js). Improved path only.
  accessRevision?:number|null
}

@Injectable()
export class SyncSessionv2Service {

  constructor(
    private readonly http:HttpService,
    private readonly dbService:DbService,
    private readonly configService:TangerineConfigService,
    private readonly groupConfig:GroupService,
    private readonly groupDeviceService:GroupDeviceService,
    private readonly clientUserService:ClientUserService
  ) { }
  
  /**
   * Start a sync session: legacy path (no `userProfileId`) scopes by the device's `syncLocations`,
   * improved path scopes by the user profile's `syncScope`.
   */
  async start(groupId:string, deviceId:string, userProfileId?:string):Promise<SyncSessionInfo> {
    try {
      if (userProfileId) {
        // Improved path: resolve every pull axis from the user profile in one read and mint nothing; a CouchDB credential
        // cannot be narrowed to a scope, and the proxy replicates via `/api/<groupId>/sync/db` with a server-held account.
        return <SyncSessionInfo>{ ...(await this.resolveProfileScope(groupId, userProfileId)) }
      }
      // Legacy (no-Bearer) device path: mint nothing, since a CouchDB member credential reads the whole group.
      // Legacy devices push via `POST /api/<groupId>/upload` and never download via `/db`; closing `/db` is a per-group decision.
      log.info(`Started legacy upload-only sync session in group ${groupId} for device ${deviceId}`)
      return <SyncSessionInfo>{
        deviceSyncLocations: (await this.groupDeviceService.read(groupId, deviceId)).syncLocations
      }
    } catch(e) {
      throw e
    }
  }

  /**
   * Resolve all pull axes from a user profile in one read: `deviceSyncLocations` (pull-capable scopes, `[]` pulls nothing),
   * `collectedAtLocations`, `syncCreatedByMe` (default ON) and `createdByUserId` (the `createdBy` stamp).
   */
  private async resolveProfileScope(groupId:string, userProfileId:string):Promise<{
    deviceSyncLocations:Array<LocationConfig>,
    collectedAtLocations:Array<LocationConfig>,
    syncCreatedByMe:boolean,
    createdByUserId:string,
    pullOwnRecordsOnly:boolean
  }> {
    try {
      // Scope resolution lives in `shared/sync/resolve-pull-scope.js`, shared with `routes/group-sync-pull.js` so both enforce the same axes.
      // Scope is authoritative in the server-only `user-trust:<id>` store (falling back to the profile scope until seeded);
      // an empty scope on this trust-gated path means upload-only plus own records, carried by `pullOwnRecordsOnly`.
      // The same answer the issue path, admin screen and pull proxy get (one resolver).
      const scope = pullAxesFromSync(userProfileId, await resolveUserSync(groupId, userProfileId))
      // Repair this user's provenance before the axes are handed out: both pull branches key on `createdBy`, which docs
      // that reached the server another way lack. Done here (not only in the sweep) so it self-heals; the profile is known to exist.
      await this.backfillCreatedByForUser(groupId, userProfileId)
      return scope
    } catch (e) {
      // Only a MISSING profile fails closed to own records. Any other failure is an outage: a session
      // answered from it hands the device a scope it did not earn, so the session fails (503, retry).
      if (isNotFound(e)) {
        log.warn(`No profile ${userProfileId} in ${groupId}; own records only`)
        return emptyPullScope(userProfileId)
      }
      log.error(`Could not resolve syncScope for profile ${userProfileId} in ${groupId}: ${e.message || e}`)
      throw new HttpException({ error: 'sync_scope_unavailable' }, HttpStatus.SERVICE_UNAVAILABLE)
    }
  }

  /**
   * Stamp `createdBy` on this user's own unstamped records (attributed by their `userProfileId` input via an indexed range read).
   * Never overwrites an existing `createdBy`, skips the profile doc and leaves `location`/`collectedAt` alone.
   * Best-effort and bounded per pass: it never throws or fails a sync, logs at ERROR, and a backlog clears over consecutive syncs.
   */
  private async backfillCreatedByForUser(groupId:string, userProfileId:string):Promise<void> {
    const MAX_PER_PASS = 500
    try {
      const db = this.dbService.instantiate(groupId)
      const stampable = (await this.readUnstampedRecords(db, groupId, userProfileId, MAX_PER_PASS))
        .filter(doc => doc
          && doc.collection === 'TangyFormResponse'
          && !(doc.form && doc.form.id === 'user-profile')
          && !doc.createdBy)
        .slice(0, MAX_PER_PASS)
      if (stampable.length === 0) { return }
      const results:any = await db.bulkDocs(stampable.map(doc => ({ ...doc, createdBy: userProfileId })))
      // Report per-doc failures rather than a total: a conflict here means the doc changed between
      // the view read and the write, which the next sync's pass retries.
      const failed = (results || []).filter(r => r && r.error)
      log.info(`Improved SP1: stamped createdBy on ${stampable.length - failed.length} record(s) for ${userProfileId} in ${groupId}`
        + (failed.length ? `; ${failed.length} deferred to the next sync (${describeBulkDocsFailure(failed)})` : ''))
    } catch (e) {
      log.error(`Improved SP1: could not backfill createdBy for ${userProfileId} in ${groupId}: ${describeBulkDocsFailure(e)}`)
    }
  }

  /**
   * The unstamped records this pass may stamp, at most `limit`, read from `unstampedResponsesByUserProfileId` (cost scales with work remaining).
   * `limit` belongs to this view only: on `responsesByUserProfileId` it would read stamped records first and never converge.
   * A group whose design doc predates the view falls back to the old read with a warning.
   */
  private async readUnstampedRecords(db:any, groupId:string, userProfileId:string, limit:number):Promise<Array<any>> {
    try {
      const res:any = await db.query('unstampedResponsesByUserProfileId', {
        key: userProfileId, include_docs: true, limit
      })
      return (res.rows || []).map(row => row.doc)
    } catch (e) {
      log.warn(`Improved SP1: no unstampedResponsesByUserProfileId view for ${groupId} (${e && e.message})`
        + ` — reading every record of ${userProfileId} the slow way. Run \`push-all-groups-views\` to install it,`
        + ` then \`index-all-groups-views\` to warm it. ⚠️ push-all-groups-views enumerates`
        + ` /tangerine/client/content/groups, so a group database with no content directory is skipped`
        + ` silently — if this warning persists for ${groupId}, that is why.`)
      const res:any = await db.query('responsesByUserProfileId', {
        key: userProfileId, reduce: false, include_docs: true
      })
      return (res.rows || []).map(row => row.doc)
    }
  }

  async expireSyncSessions() {
    // Expire all sync sessions after 24 hours. This means if a sync session takes longer than
    // 24 hours then it will be interrupted.
    const expireLimit = 24*60*60*1000
    const _usersDb = this.dbService.instantiate(`_users`)
    // Dating is delegated so this and `expireAdminCouchdbSessions` cannot drift apart, and so that a
    // name whose timestamp cannot be parsed EXPIRES rather than being retained forever -- the old
    // `split('-')[6]` reading produced NaN on any other name shape, and `NaN > limit` is false.
    const now = Date.now()
    const expiredSyncSessions = (await _usersDb.allDocs({ include_docs: true }))
      .rows
      .map(row => row.doc)
      .filter(userDoc => userDoc._id.includes('org.couchdb.user:syncUser'))
      .filter(userDoc => isExpiredSessionUser(userDoc._id, userDoc.name, now, expireLimit))
    for (const expiredSyncSession of expiredSyncSessions) {
      await _usersDb.remove(expiredSyncSession)
    }
  }


  /**
   * Records `/db` transport use when a session URL is handed out (readiness needs the most recent transport, not "ever on the proxy").
   * Best-effort, never awaited into the response; guarded by `shouldStampDbSession` so an improved caller is not marked reverted.
   */
  private stampDbSession (groupId:string, deviceId:string) {
    if (!deviceId) { return }
    const devicesDb = this.dbService.instantiate(`${groupId}-devices`)
    markDbSyncSeen({
      getDevice: () => devicesDb.get(deviceId).catch(() => null),
      putDevice: (doc) => devicesDb.put(doc)
    }).catch(() => {})
  }
}
