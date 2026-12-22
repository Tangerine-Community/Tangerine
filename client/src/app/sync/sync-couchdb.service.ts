import {getPullSelector, docMatchesFlatClause} from './pull-selector'
import {isPushableDoc, isPushableDocLegacy} from './push-doc-filter'
import { _TRANSLATE } from 'src/app/shared/translation-marker';
import { LocationConfig } from './../device/classes/device.class';
import {HttpClient, HttpResponse, HttpHeaders} from '@angular/common/http';
import { ReplicationStatus } from './classes/replication-status.class';
import { FormInfo } from 'src/app/tangy-forms/classes/form-info.class';
import { UserDatabase } from './../shared/_classes/user-database.class';
import { Injectable } from '@angular/core';
import PouchDB from 'pouchdb'
import {Subject} from 'rxjs';
import {VariableService} from '../shared/_services/variable.service';
import {AppConfigService} from '../shared/_services/app-config.service';
import { AppContext } from '../app-context.enum';
import {CaseDefinition} from "../case/classes/case-definition.class";
import {CaseDefinitionsService} from "../case/services/case-definitions.service";
import {CaseService} from "../case/services/case.service";
import {TangyFormService} from "../tangy-forms/tangy-form.service";
import { SyncDirection } from './sync-direction.enum';
import { UserService } from '../shared/_services/user.service';
import { DeviceService } from '../device/services/device.service';
import { ImprovedCredentialService } from './improved-credential.service';
import { SyncMediaService } from './sync-media.service';
// Improved SP1 (feat/sp1-two-way-sync) — direction-aware push. See DESIGN.md §3, §9 (P1).
import { SyncScope } from './sync-scope.types';
import { SyncCompatibilityMode, SyncLevel } from '../shared/_classes/app-config.class';
import { shouldUseSyncProxy, syncProxyUrl, syncProxyPouchOptions } from './sync-transport';
import { healImmutableStampErrors } from './heal-provenance';
import { refusedDocErrors, recordRefusals, idsToResend, dropIds, pruneSetAside, editVersion, setAsideKey, SetAside } from './sync-error-class';
// ADR-001 item 6 — the manifest replaces the from-zero selector scan on a FIRST pull.
import { pullInitialViaManifest, ManifestPullOutcome, docsFromAllDocsBody, docsFromBulkGetBody } from './manifest-initial-pull';
import { accessRevisionStep } from './access-revision';
import { recordDownloadedIds } from './downloaded-records';
import { sweepRosterConflicts } from './roster-conflict-sweep';

const sleep = (milliseconds) => new Promise((res) => setTimeout(() => res(true), milliseconds))
const retryDelay = 5*1000
// Push attempts per push loop before the sync gives up and reports the error.
const maxPushAttempts = 6
// Pull attempts before giving up on a record and going on; skipped records are fetched again next sync.
const MAX_PULL_ATTEMPTS = 5

export interface LocationQuery {
  level:string
  id:string
}

export class SyncCouchdbDetails {
  serverUrl:string
  groupId:string
  deviceId:string
  deviceToken:string
  usePouchDbLastSequenceTracking:boolean
  formInfos:Array<FormInfo> = []
  locationQueries:Array<LocationQuery> = []
  deviceSyncLocations:Array<LocationConfig>
  disableDeviceUserFilteringByAssignment:boolean
  // Direction-aware push scope. Optional: when absent the push uses the legacy `_design`-only filter.
  pushScope?:SyncScope
  // Mirror the pull selector's location-vs-global toggle; default true (filter by location).
  pushFilterByLocation?:boolean
  // The per-user access token, sent as `Authorization: Bearer` on sync-session start. Absent for device-token callers.
  improvedAccessToken?:string
  // Username, so the engine can re-issue the credential once on a 401 and retry.
  username?:string
  // Extra pull/push axes resolved server-side: own records (createdByUserId) and "collected here" locations.
  syncCreatedByMe?:boolean
  createdByUserId?:string
  collectedAtLocations?:Array<LocationConfig>
  // When true, the pull selector returns own records only and skips the broad per-form clause an empty scope would trigger.
  pullOwnRecordsOnly?:boolean
  // The user's rebuild counter from the server (access-revision.ts). Absent on the legacy path.
  accessRevision?:number|null
}

export class SyncSessionInfo {
  syncSessionUrl:string
  deviceSyncLocations:Array<LocationConfig>
  syncCreatedByMe?:boolean
  createdByUserId?:string
  collectedAtLocations?:Array<LocationConfig>
  pullOwnRecordsOnly?:boolean
  accessRevision?:number|null
}

function syncLocationsDontMatch(locationConfigA:LocationConfig, locationConfigB:LocationConfig) {
  // Compare the leaf (deepest) node of each config, the sync point the pull selector filters on.
  const lowestANode = locationConfigA.value[locationConfigA.value.length-1]
  const lowestBNode = locationConfigB.value[locationConfigB.value.length-1]
  return lowestANode.value !== lowestBNode.value
    ? true
    : false
}

// A pull replication's info (cumulative over the run) reports any document that did not save locally.
function pullWriteFailed(info: any): boolean {
  return !!info && (info.doc_write_failures > 0 || (Array.isArray(info.errors) && info.errors.length > 0))
}

function syncLocationConfigsDontMatch(a:Array<LocationConfig>, b:Array<LocationConfig>) {
  // Different count ⇒ the scope changed (a location was added or removed).
  if (a.length !== b.length) { return true }
  // Every entry on each side needs a matching entry (equal leaf node) on the other.
  for (let locationConfigA of a) {
    if (!b.some(locationConfigB => !syncLocationsDontMatch(locationConfigA, locationConfigB))) {
      return true
    }
  }
  for (let locationConfigB of b) {
    if (!a.some(locationConfigA => !syncLocationsDontMatch(locationConfigA, locationConfigB))) {
      return true
    }
  }
  return false
}

@Injectable({
  providedIn: 'root'
})
export class SyncCouchdbService {

  public readonly syncMessage$: Subject<any> = new Subject();
  public readonly onCancelled$: Subject<any> = new Subject();
  cancelling = false
  syncing = false 
  batchSize = 200
  // Keep the first pull's page small: a large one times out at the proxy before any cursor is banked.
  initialBatchSize = 200
  writeBatchSize = 50
  changesBatchSize = 25
  reducedBatchSize = 10
  reducedWriteBatchSize = 10
  reducedChangesBatchSize = 1
  pullSyncOptions;
  pushSyncOptions;
  fullSync: string;
  retryCount: number
  // Tests set 0; production leaves it unset and waits retryDelay.
  retryDelayMs?: number
  
  constructor(
    private http: HttpClient,
    private variableService: VariableService,
    private appConfigService: AppConfigService,
    private caseDefinitionsService: CaseDefinitionsService,
    private caseService: CaseService,
    private userService: UserService,
    private deviceService: DeviceService,
    private tangyFormService: TangyFormService,
    private improvedCredentialService: ImprovedCredentialService,
    private syncMediaService: SyncMediaService
  ) { }

  cancel() {
    this.cancelling = true
  }

  /**
   * GET the sync-session-v2 start; improved mode sends the per-user Bearer token, legacy uses the device token in the URL.
   * Shared so the caller can retry once on 401 and both lock drains present the same credential.
   */
  private async startSyncSession(syncDetails:SyncCouchdbDetails, extraHeaders:{ [name:string]:string } = {}):Promise<SyncSessionInfo> {
    const headers = { ...extraHeaders }
    if (syncDetails.improvedAccessToken) { headers['Authorization'] = `Bearer ${syncDetails.improvedAccessToken}` }
    const startOptions = Object.keys(headers).length ? { headers: new HttpHeaders(headers) } : {}
    return <SyncSessionInfo>await this.http.get(
      `${syncDetails.serverUrl}sync-session-v2/start/${syncDetails.groupId}/${syncDetails.deviceId}/${syncDetails.deviceToken}`,
      startOptions
    ).toPromise()
  }

  /**
   * Read one document through the sync proxy (not `remoteDb.get()`/`bulkGet()`, which the proxy refuses or splits).
   * Resolves null for anything not readable. Replication must always use the proxy for improved groups, never the credentialed URL.
   */
  private async readDocThroughProxy (id:string, syncDetails:SyncCouchdbDetails, appConfig):Promise<any> {
    if (!shouldUseSyncProxy(appConfig && appConfig.syncCompatibilityMode, syncDetails)) { return null }
    const url = `${syncProxyUrl(syncDetails.serverUrl, syncDetails.groupId)}/${encodeURIComponent(id)}`
    const response = await fetch(url, {
      headers: { 'Authorization': `Bearer ${syncDetails.improvedAccessToken}` }
    })
    if (!response.ok) { return null }
    const doc = await response.json()
    return doc && doc._id ? doc : null
  }

  /**
   * Run the manifest for this device and write what it names; policy lives in `manifest-initial-pull.ts`, this is transport.
   * Documents come through the same sync proxy as a scope-filtered `_all_docs`. Improved mode only; legacy keeps the changes feed.
   */
  private async pullViaManifest (userDb:UserDatabase, syncDetails:SyncCouchdbDetails, appConfig):Promise<ManifestPullOutcome> {
    if (!shouldUseSyncProxy(appConfig && appConfig.syncCompatibilityMode, syncDetails)) { return null }
    const base = syncProxyUrl(syncDetails.serverUrl, syncDetails.groupId)
    const manifestUrl = `${String(syncDetails.serverUrl || '').replace(/\/+$/, '')}/api/${syncDetails.groupId}/sync/manifest`
    const authHeader = { 'Authorization': `Bearer ${syncDetails.improvedAccessToken}` }

    const outcome = await pullInitialViaManifest({
      fetchManifestPage: async (cursor) => {
        const url = cursor ? `${manifestUrl}?cursor=${encodeURIComponent(cursor)}` : manifestUrl
        const response = await fetch(url, { headers: authHeader })
        // A refusal is not an exception here: the caller reads `manifest !== true` and falls back.
        if (!response.ok) { return { manifest: false, reason: `http-${response.status}` } }
        return await response.json()
      },
      fetchDocs: async (ids) => {
        const response = await fetch(`${base}/_all_docs`, {
          method: 'POST',
          headers: { ...authHeader, 'Content-Type': 'application/json' },
          body: JSON.stringify({ keys: ids, include_docs: true })
        })
        if (!response.ok) { throw new Error(`manifest doc fetch failed: ${response.status}`) }
        // `not_found` rows (filtered out, or deleted) are ordinary; any other short answer throws.
        return docsFromAllDocsBody(await response.json(), ids)
      },
      // Losing leaves of named docs via `_bulk_get` (the only route that asks for a named revision).
      // A failure must throw so the caller abandons the manifest instead of banking a checkpoint past them.
      fetchConflictRevs: async (pairs) => {
        const response = await fetch(`${base}/_bulk_get`, {
          method: 'POST',
          headers: { ...authHeader, 'Content-Type': 'application/json' },
          body: JSON.stringify({ docs: pairs })
        })
        if (!response.ok) { throw new Error(`conflict revision fetch failed: ${response.status}`) }
        // A `not_found` revision (out of scope) is a short answer; any other error throws.
        return docsFromBulkGetBody(await response.json(), pairs)
      },
      writeDocs: async (docs, options) => {
        const result = await userDb.db.bulkDocs(docs, options)
        const failed = new Set((result || []).filter((row: any) => row && row.error).map((row: any) => row.id))
        await this.recordDownloaded(userDb, docs.map((doc: any) => doc && doc._id).filter((id: string) => !failed.has(id)))
        return result
      }
    })

    if (outcome && !outcome.used) {
      console.log(`Manifest not used (${outcome.reason}); falling back to the changes feed.`)
    }
    return outcome
  }

  private remoteDbFor(syncDetails:SyncCouchdbDetails, syncSessionUrl:string, appConfig):any {
    if (!shouldUseSyncProxy(appConfig && appConfig.syncCompatibilityMode, syncDetails)) {
      // Without a session URL `new PouchDB(undefined)` would open a local db and report a clean sync that moved nothing; fail loudly.
      if (!syncSessionUrl) {
        throw new Error('No sync session URL and no proxy credential — cannot open a remote database.')
      }
      return new PouchDB(syncSessionUrl)
    }
    return new PouchDB(
      syncProxyUrl(syncDetails.serverUrl, syncDetails.groupId),
      syncProxyPouchOptions(syncDetails.improvedAccessToken, (url, opts) => (<any>PouchDB).fetch(url, opts))
    )
  }

  finishCancelling(replicationStatus:ReplicationStatus) {
    this.cancelling = false
    this.onCancelled$.next({
      ...replicationStatus,
      cancelled: true
    })
  }

  /**
   * Pull/push cursors and last-synced scope are per user in improved mode (each user has a separate local DB).
   * Legacy / SP2 keep the global keys.
   */
  private scopedVarKey(baseKey: string, syncDetails: SyncCouchdbDetails): string {
    return syncDetails && syncDetails.improvedAccessToken && syncDetails.username
      ? `${baseKey}--${syncDetails.username}`
      : baseKey
  }

  /**
   * Note that if you run this with no forms configured to CouchDB sync,
   * that will result in no filter query and everything will be synced. Use carefully.
   * @param userDb
   * @param syncDetails
   * @param caseDefinitions - null if not testing.
   */
  async sync(
    userDb:UserDatabase,
    syncDetails:SyncCouchdbDetails,
    caseDefinitions:CaseDefinition[] = null,
    isFirstSync = false,
    fullSync?:SyncDirection,
    reduceBatchSize = false
  ): Promise<ReplicationStatus> {
    // set fullSync
    this.fullSync = fullSync
    // Prepare config.
    const appConfig = await this.appConfigService.getAppConfig()
    this.batchSize =
      (isFirstSync || fullSync === SyncDirection.pull) ? this.initialBatchSize :
      reduceBatchSize ? this.reducedBatchSize : appConfig.batchSize || this.batchSize
    this.writeBatchSize = reduceBatchSize ? this.reducedBatchSize : appConfig.writeBatchSize || this.writeBatchSize
    this.changesBatchSize = reduceBatchSize ? this.reducedChangesBatchSize : appConfig.changesBatchSize || this.changesBatchSize

    let replicationStatus:ReplicationStatus
    syncDetails.usePouchDbLastSequenceTracking = appConfig.usePouchDbLastSequenceTracking || await this.variableService.get('usePouchDbLastSequenceTracking')
      ? true
      : false
    // Create sync session and instantiate remote database connection.
    let remoteDb
    try {
      let syncSessionInfo:SyncSessionInfo
      try {
        syncSessionInfo = await this.startSyncSession(syncDetails)
      } catch (e) {
        // A 401 on a cached Bearer token (rotated server secret): re-issue the credential once and retry.
        // Only in improved mode with a username; anything else re-throws below.
        if (e && e.status === 401 && syncDetails.improvedAccessToken && syncDetails.username) {
          const freshToken = await this.improvedCredentialService.reissueAccessToken(syncDetails.username)
          if (!freshToken) { throw e }
          syncDetails.improvedAccessToken = freshToken
          syncSessionInfo = await this.startSyncSession(syncDetails)
        } else {
          throw e
        }
      }
      syncDetails.deviceSyncLocations = syncSessionInfo.deviceSyncLocations
      // Improved SP1 (foundation step 4): carry the server-resolved own-record + collected-at axes
      // onto syncDetails so the pull selector and push filter can honour them. Absent ⇒ inert.
      syncDetails.syncCreatedByMe = syncSessionInfo.syncCreatedByMe
      syncDetails.createdByUserId = syncSessionInfo.createdByUserId
      syncDetails.collectedAtLocations = syncSessionInfo.collectedAtLocations
      syncDetails.pullOwnRecordsOnly = syncSessionInfo.pullOwnRecordsOnly
      syncDetails.accessRevision = syncSessionInfo.accessRevision
      remoteDb = this.remoteDbFor(syncDetails, syncSessionInfo.syncSessionUrl, appConfig)
    } catch (e) {
      // HTTP 423 at sync-session start means a locked device: allow one final push-only drain, then acknowledge it.
      if (e && e.status === 423) {
        // Two kinds of 423: a device-wide lock (whole tablet) vs a per-USER lockout (this account
        // only — 'user_locked'/'user_blocked'). The per-user path logs the user out (no drain) and on
        // 'blocked' wipes local data; the device stays usable for other users.
        const lockErr = (e && e.error) || {}
        replicationStatus = (lockErr.error === 'user_locked' || lockErr.error === 'user_blocked')
          ? await this.handleUserLockout(e, userDb, appConfig, syncDetails, replicationStatus)
          : await this.handleDeviceLocked(e, userDb, appConfig, syncDetails, replicationStatus)
        this.syncMessage$.next(replicationStatus)
        return replicationStatus
      }
      replicationStatus = {
        ...replicationStatus,
        httpStatus: e && e.status,
        pushError: `${_TRANSLATE('Please retry sync. Are you connected to the Internet?')}`
      }
      this.syncMessage$.next(replicationStatus)
      return replicationStatus
    }

    if (this.cancelling) {
      this.finishCancelling(replicationStatus)
      return replicationStatus
    }

    // Push.
    let pushReplicationStatus
    let hadPushSuccess = false
    this.retryCount = 1
    if (!isFirstSync) {
      let docs_written = 0
      const setAsideUser = this.setAsideUser(syncDetails)
      const listedBefore = new Set<string>(setAsideUser ? ((await this.variableService.get(setAsideKey(setAsideUser))) || []).map((entry: SetAside) => entry.id) : [])
      while (!hadPushSuccess && !this.cancelling && this.retryCount <= maxPushAttempts) {
        pushReplicationStatus = await this.push(userDb, remoteDb, appConfig, syncDetails);
        if (
          !pushReplicationStatus.pushError &&
          pushReplicationStatus.info.docs_written === 0 &&
          pushReplicationStatus.info.doc_write_failures === 0
        ) {
          hadPushSuccess = true
          pushReplicationStatus.hadPushSuccess = true
          await this.variableService.set(this.scopedVarKey('sync-push-last_seq', syncDetails), pushReplicationStatus.info.last_seq)
        } else if (pushReplicationStatus.pushError || pushReplicationStatus.info.doc_write_failures > 0) {
          docs_written += pushReplicationStatus.info.docs_written
          await sleep(retryDelay)
          ++this.retryCount
        } else {
          docs_written += pushReplicationStatus.info.docs_written
          ++this.retryCount
        }
      }
      if (!hadPushSuccess && !this.cancelling) {
        pushReplicationStatus.pushError =
          `${pushReplicationStatus.pushError || ''} ${_TRANSLATE('Sync gave up after')} ${maxPushAttempts} ${_TRANSLATE('attempts.')}`.trim()
      }
      pushReplicationStatus.info.docs_written = docs_written
      pushReplicationStatus.pushed = docs_written
      if (hadPushSuccess && !this.cancelling) {
        try {
          await this.resendSetAside(userDb, remoteDb, appConfig, syncDetails, listedBefore)
        } catch (e) {
          console.log('Resend of set-aside records failed (non-fatal): ' + e)
        }
      }
      replicationStatus = {...replicationStatus, ...pushReplicationStatus}
      this.syncMessage$.next(replicationStatus);
    }

    if (this.cancelling) {
      this.finishCancelling(replicationStatus)
      return replicationStatus
    }

    // Sync Locations Change Detection. 
    const previousDeviceSyncLocations = await this.variableService.get(this.scopedVarKey('previousDeviceSyncLocations', syncDetails))
    // "Collected here" is a pull axis compared on its own; never recorded rebuilds when ON, else a baseline is recorded below.
    const collectedKey = this.scopedVarKey('previousCollectedAtLocations', syncDetails)
    const previousCollectedAt = await this.variableService.get(collectedKey)
    const collectedAtNow = syncDetails.collectedAtLocations || []
    const collectedAtChanged = Array.isArray(previousCollectedAt)
      ? syncLocationConfigsDontMatch(collectedAtNow, previousCollectedAt)
      : collectedAtNow.length > 0
    // True in Improved mode when no scope is saved yet: the tablet keeps its records and downloads from zero.
    const scopeNeverSaved = appConfig.syncCompatibilityMode === SyncCompatibilityMode.Improved && !previousDeviceSyncLocations
    const syncLocationsDontMatchVar = !scopeNeverSaved && ((previousDeviceSyncLocations ? syncLocationConfigsDontMatch(syncDetails.deviceSyncLocations, previousDeviceSyncLocations) : true)
      || collectedAtChanged)
    let rebuiltThisSync = false
    let rebuildDeferred = false
    if (!isFirstSync && syncLocationsDontMatchVar) {
      this.fullSync = 'push'
      this.retryCount = 1
      while (!hadPushSuccess && !this.cancelling && this.retryCount <= maxPushAttempts) {
        pushReplicationStatus = await this.push(userDb, remoteDb, appConfig, syncDetails);
        if (!pushReplicationStatus.pushError) {
          hadPushSuccess = true
          pushReplicationStatus.hadPushSuccess = true
        } else {
          await sleep(retryDelay)
          ++this.retryCount
        }
      }
      replicationStatus = {...replicationStatus, ...pushReplicationStatus}
      this.syncMessage$.next(replicationStatus);
      
      // The shared-DB reinstall is SP2 only: Improved keeps the per-user handle (a no-arg getUserDatabase() would
      // re-point at the logged-in user mid-loop) and only resets the seqs.
      if (appConfig.syncCompatibilityMode !== SyncCompatibilityMode.Improved) {
        const device = await this.deviceService.getDevice()
        await this.userService.reinstallSharedUserDatabase(device)
        // Refresh db connection.
        userDb = await this.userService.getUserDatabase()
      } else if (syncDetails.improvedAccessToken && syncDetails.username) {
        // Scope changed: rebuild this user's records DB from a clean slate and let the pull repopulate it.
        // reOnboardUser only destroys after a clean push-all, else returns null and the current DB is kept.
        const freshDb = await this.reOnboardUser(userDb, remoteDb, syncDetails, appConfig, hadPushSuccess)
        if (freshDb) {
          userDb = freshDb
          rebuiltThisSync = true
        } else {
          rebuildDeferred = true
        }
      }
      // An aborted rebuild is not a handled scope change: do not record the new locations, so the next sync retries it.
      // The cursor still rewinds; a full re-pull into the kept DB is non-destructive.
      if (!rebuildDeferred) {
        await this.variableService.set(this.scopedVarKey('previousDeviceSyncLocations', syncDetails), syncDetails.deviceSyncLocations)
        await this.variableService.set(collectedKey, collectedAtNow)
      }
      await this.variableService.set(this.scopedVarKey('sync-pull-last_seq', syncDetails), 0)
   }
    if (isFirstSync || scopeNeverSaved) {
      await this.variableService.set(this.scopedVarKey('previousDeviceSyncLocations', syncDetails), syncDetails.deviceSyncLocations)
    }
    if (!isFirstSync && scopeNeverSaved) {
      await this.variableService.set(this.scopedVarKey('sync-pull-last_seq', syncDetails), 0)
    }
    if (isFirstSync || scopeNeverSaved || (!Array.isArray(previousCollectedAt) && !collectedAtChanged)) {
      await this.variableService.set(collectedKey, collectedAtNow)
    }

    // A changed `accessRevision` means records were dropped from this user's access: rebuild, but only after a clean upload.
    // Remember the counter only once the rebuild succeeded; `reOnboardUser` destroys nothing otherwise.
    const accessRevisionKey = this.scopedVarKey('previousAccessRevision', syncDetails)
    const accessStep = accessRevisionStep(await this.variableService.get(accessRevisionKey), syncDetails.accessRevision,
      { isFirstSync, rebuiltThisSync })
    if (accessStep === 'record') {
      await this.variableService.set(accessRevisionKey, syncDetails.accessRevision)
    } else if (accessStep === 'rebuild' && appConfig.syncCompatibilityMode === SyncCompatibilityMode.Improved
      && syncDetails.improvedAccessToken && syncDetails.username) {
      if (!hadPushSuccess) {
        console.log('accessRevision: the upload did not complete cleanly; rebuild deferred to the next sync (nothing removed).')
      } else {
        const freshDb = await this.reOnboardUser(userDb, remoteDb, syncDetails, appConfig, hadPushSuccess)
        if (freshDb) {
          userDb = freshDb
          await this.variableService.set(accessRevisionKey, syncDetails.accessRevision)
          await this.variableService.set(this.scopedVarKey('sync-pull-last_seq', syncDetails), 0)
        }
      }
    }

    // "My own records" turned on adds records behind the pull position: download from zero.
    const ownKey = this.scopedVarKey('previousSyncCreatedByMe', syncDetails)
    const ownBefore = await this.variableService.get(ownKey)
    const ownNow = syncDetails.syncCreatedByMe === true
    if (!isFirstSync && ownNow && ownBefore === false) {
      await this.variableService.set(this.scopedVarKey('sync-pull-last_seq', syncDetails), 0)
    }
    if (ownBefore !== ownNow) {
      await this.variableService.set(ownKey, ownNow)
    }

    // Tombstone purge-on-scope-change is disabled (tombstones shadow the server rev, so records never come back).
    // reOnboardUser() in the scope-change branch above replaces it; kept as dead code for reference.
    // eslint-disable-next-line no-constant-condition
    if (false && appConfig.syncCompatibilityMode === SyncCompatibilityMode.Improved) {
      try {
        replicationStatus = await this.purgeOnPullScopeChange(userDb, syncDetails, replicationStatus)
      } catch (e) {
        console.log('purgeOnPullScopeChange failed (non-fatal): ' + e)
      }
    }

    // Pull.
    let pullReplicationStatus
    let hadPullSuccess = false
    this.retryCount = 1
    // "Re-download all records" (fullSync === 'pull') rewinds the cursor to 0; without it the button is a no-op at the feed head.
    if (this.fullSync === 'pull') {
      await this.variableService.set(this.scopedVarKey('sync-pull-last_seq', syncDetails), 0)
    }
    let prePullLastSeq = await this.variableService.get(this.scopedVarKey('sync-pull-last_seq', syncDetails))

    // With no cursor yet, seed the first pull from the manifest instead of a full `since=0` scan.
    // An optimisation, never a gate: anything but a complete checkpointed run leaves the cursor untouched.
    if (!prePullLastSeq) {
      const manifestOutcome = await this.pullViaManifest(userDb, syncDetails, appConfig)
      if (manifestOutcome && manifestOutcome.used) {
        await this.variableService.set(this.scopedVarKey('sync-pull-last_seq', syncDetails), manifestOutcome.checkpointSeq)
        prePullLastSeq = manifestOutcome.checkpointSeq
      }
    }

    // Records a previous sync skipped (see below) are fetched again by id before the pull.
    await this.retrySkippedPullDocs(userDb, syncDetails)

    // After MAX_PULL_ATTEMPTS the sync goes on: a completed run moves the cursor and keeps the failed ids for next sync.
    // An aborted run keeps the cursor; the pull error is reported either way.
    while (!hadPullSuccess && !this.cancelling) {
      try {
        pullReplicationStatus = await this.pull(userDb, remoteDb, syncDetails, prePullLastSeq);
        if (!pullReplicationStatus.pullError) {
          await this.variableService.set(this.scopedVarKey('sync-pull-last_seq', syncDetails), pullReplicationStatus.info.last_seq)
          hadPullSuccess = true
          pullReplicationStatus.hadPullSuccess = true
        } else if (this.retryCount >= MAX_PULL_ATTEMPTS) {
          await this.skipFailedPullDocs(pullReplicationStatus, syncDetails)
          break
        } else {
          await sleep(this.retryDelayMs ?? retryDelay)
          ++this.retryCount
        }
      } catch (e) {
        // - Never move the push cursor to the local tip here: unpushed records below it would be skipped for good.
        console.error(e)
        if (this.retryCount >= MAX_PULL_ATTEMPTS) {
          // Giving up must still read as a failed pull, never as a clean sync.
          pullReplicationStatus = { ...(pullReplicationStatus || {}), pullError: `${(e && e.message) || e}`, hadPullSuccess: false }
          break
        }
        await sleep(this.retryDelayMs ?? retryDelay)
        ++this.retryCount
      }
    }
    replicationStatus = {...replicationStatus, ...pullReplicationStatus}
    this.syncMessage$.next(replicationStatus);

    // Pull form response ids assigned to the device; skipped in improved mode (the device token is a placeholder).
    const deviceDoc = syncDetails.improvedAccessToken
      ? null
      : await this.deviceService.getRemoteDeviceInfo(syncDetails.deviceId, syncDetails.deviceToken)
    const assignedFormResponseIds = deviceDoc?.assignedFormResponseIds ? deviceDoc.assignedFormResponseIds : []

    let pullIssueFormsReplicationStatus
    let hadPullIssueFormsSuccess = false
    let formResponseAttempts = 1
    while (!hadPullIssueFormsSuccess && !this.cancelling && formResponseAttempts <= MAX_PULL_ATTEMPTS) {
      try {
        pullIssueFormsReplicationStatus = await this.pullFormResponses(userDb, remoteDb, assignedFormResponseIds, syncDetails, prePullLastSeq);
        if (!pullIssueFormsReplicationStatus.pullError) {
          hadPullIssueFormsSuccess = true
          pullIssueFormsReplicationStatus.hadPullSuccess = true
        } else if (formResponseAttempts < MAX_PULL_ATTEMPTS) {
          await sleep(this.retryDelayMs ?? retryDelay)
        }
      } catch (e) {
        console.error(e)
        pullIssueFormsReplicationStatus = { ...(pullIssueFormsReplicationStatus || {}), pullError: `${(e && e.message) || e}`, hadPullSuccess: false }
        if (formResponseAttempts < MAX_PULL_ATTEMPTS) { await sleep(this.retryDelayMs ?? retryDelay) }
      }
      ++formResponseAttempts
    }
    replicationStatus = {...replicationStatus, ...pullIssueFormsReplicationStatus}
    // A clean form-responses pull must not paper over a main pull that gave up.
    if (pullReplicationStatus && pullReplicationStatus.pullError) {
      replicationStatus.pullError = pullReplicationStatus.pullError
      replicationStatus.hadPullSuccess = false
    }
    this.syncMessage$.next(replicationStatus);

    if (hadPullSuccess && syncDetails.improvedAccessToken && !this.cancelling) {
      await sweepRosterConflicts(userDb.db, remoteDb)
    }

    if (this.cancelling) {
      this.finishCancelling(replicationStatus)
    }

    // All done.
    return replicationStatus
  }

  _push (userDb, remoteDb, syncOptions) {
    return new Promise( (resolve, reject) => {
      let checkpointProgress = 0, diffingProgress = 0, startBatchProgress = 0, pendingBatchProgress = 0
      const direction = 'push'
      userDb.db['replicate'].to(remoteDb, syncOptions).on('complete', async (info) => {
        const status = <ReplicationStatus>{
          pushed: info.docs_written,
          info: info,
          direction: direction
        }
        if (info.errors && info.errors.length > 0) {
          // Name each failing document and its reason; a bare `join` of error objects prints "[object Object]".
          status.pushError = info.errors.map((error: any) => {
            if (!error || typeof error !== 'object') { return String(error) }
            const where = error.id || error.docId || ''
            const what = error.reason || error.message || error.name || error.error || JSON.stringify(error)
            return where ? `${where}: ${what}` : `${what}`
          }).join('; ')
          reject(status)
        } else {
          resolve(status)
        }
      }).on('change', async (info) => {
        const pushed = syncOptions.pushed + info.docs_written
        const progress = {
          'docs_read': info.docs_read,
          'docs_written': info.docs_written,
          'doc_write_failures': info.doc_write_failures,
          'pending': info.pending,
          'direction': direction,
          'last_seq': info.last_seq,
          'pushed': pushed
        };
        this.syncMessage$.next(progress);
      }).on('checkpoint', (info) => {
        if (info) {
          // console.log(direction + ': Checkpoint - Info: ' + JSON.stringify(info));
          let progress;
          if (info.checkpoint) {
            checkpointProgress = checkpointProgress + 1
            progress = {
              'message': checkpointProgress,
              'type': 'checkpoint',
              'direction': direction
            };
          } else if (info.diffing) {
            diffingProgress = diffingProgress + 1
            progress = {
              'message': diffingProgress,
              'type': 'diffing',
              'direction': direction
            };
          } else if (info.startNextBatch) {
            startBatchProgress = startBatchProgress + 1
            progress = {
              'message': startBatchProgress,
              'type': 'startNextBatch',
              'direction': direction
            };
          } else if (info.pendingBatch) {
            pendingBatchProgress = pendingBatchProgress + 1
            progress = {
              'message': pendingBatchProgress,
              'type': 'pendingBatch',
              'direction': direction
            };
          } else {
            progress = {
              'message': JSON.stringify(info),
              'type': 'other',
              'direction': direction
            };
          }
          this.syncMessage$.next(progress);
        } else {
          console.log(direction + ': Calculating Checkpoints.');
        }
      }).on('active', function (info) {
        if (info) {
          console.log('Push replication is active. Info: ' + JSON.stringify(info));
        } else {
          console.log('Push replication is active.');
        }
      }).on('error', function (error) {
        console.error(error)
        const result = (error && error.result) || {}
        const status = <ReplicationStatus>{
          pushError: "Push failed. error: " + error,
          aborted: true,
          info: {
            errors: result.errors || [],
            docs_written: result.docs_written || 0,
            doc_write_failures: result.doc_write_failures || 0
          }
        }
        reject(status);
      });
    })
  }
  
  /**
   * Build the push replication `filter(doc)`: legacy excludes `_design`; improved pushes everything except `_design` and `localPurge` tombstones.
   * Do not filter by push scope client-side: it can trap a record outside the user's scope on the device forever.
   */
  private buildPushFilter(appConfig, syncDetails: SyncCouchdbDetails): (doc: any) => boolean {
    const improved = appConfig && appConfig.syncCompatibilityMode === SyncCompatibilityMode.Improved
    // Predicates live in `push-doc-filter.ts`; improved also refuses tombstones and roster-owned docs (one failed doc fails the whole push).
    return improved ? isPushableDoc : isPushableDocLegacy
  }

  /**
   * The user whose set-aside list applies: per-user (improved) pushes only.
   * @param syncDetails the sync details of this sync
   */
  private setAsideUser(syncDetails: SyncCouchdbDetails): string | null {
    return syncDetails && syncDetails.improvedAccessToken && syncDetails.username ? syncDetails.username : null
  }

  /**
   * @param userDb the user's database
   * @param ids record ids
   * @returns editVersion of each record that exists and is not deleted
   */
  private async editVersions(userDb, ids: string[]): Promise<Map<string, string>> {
    const versions = new Map<string, string>()
    if (!ids.length) { return versions }
    const rows = (await userDb.db.allDocs({ keys: ids, include_docs: true })).rows
    rows.filter(row => row && row.doc).forEach(row => versions.set(row.id, editVersion(row.doc)))
    return versions
  }

  /**
   * Adds the records a push refused to the user's set-aside list.
   * @param userDb the user's database
   * @param username the user
   * @param errors per-document errors of the push
   * @returns how many records were set aside
   */
  private async setAsideRefused(userDb, username: string, errors: any[]): Promise<number> {
    const { refused } = refusedDocErrors(errors)
    if (!refused.length) { return 0 }
    const versions = await this.editVersions(userDb, refused.map(r => r.id))
    const key = setAsideKey(username)
    const list = recordRefusals((await this.variableService.get(key)) || [], refused.map(r => ({ ...r, version: versions.get(r.id) })))
    await this.variableService.set(key, list)
    return refused.length
  }

  /**
   * Sends the set-aside records that are due again, by id. Accepted records leave the list.
   * @param listedBefore ids on the list when this sync started
   * @returns ids still set aside
   */
  private async resendSetAside(userDb, remoteDb, appConfig, syncDetails: SyncCouchdbDetails, listedBefore: Set<string>): Promise<string[]> {
    const username = this.setAsideUser(syncDetails)
    if (!username) { return [] }
    const key = setAsideKey(username)
    const stored: SetAside[] = (await this.variableService.get(key)) || []
    if (!stored.length) { return [] }
    const versions = await this.editVersions(userDb, stored.map(entry => entry.id))
    let list = pruneSetAside(stored, new Set(versions.keys()))
    const due = idsToResend(list, versions, listedBefore)
    if (due.length) {
      let errors: any[] = []
      let aborted = false
      try {
        await this._push(userDb, remoteDb, {
          doc_ids: due, since: 0, checkpoint: false, batch_size: this.batchSize, batches_limit: 1,
          filter: this.buildPushFilter(appConfig, syncDetails)
        })
      } catch (status) {
        errors = (status && status.info && status.info.errors) || []
        aborted = !!(status && status.aborted) || !(status && status.info)
      }
      const { refused } = refusedDocErrors(errors)
      list = recordRefusals(list, refused.map(r => ({ ...r, version: versions.get(r.id) })))
      if (!aborted) {
        const failed = new Set(errors.map(e => e && (e.id || e.docId)))
        list = dropIds(list, due.filter(id => !failed.has(id)))
      }
    }
    await this.variableService.set(key, list)
    return list.map(entry => entry.id)
  }

  /**
   * Rebuild this user's local records DB from scratch so a fresh server pull is not shadowed by tombstones.
   * Destroys only after a clean push-all (`hadPushSuccess`) and zero pending media; the user stays logged in.
   *
   * @returns the fresh UserDatabase on success, or null to keep the current DB.
   */
  private async reOnboardUser(userDb: UserDatabase, remoteDb, syncDetails: SyncCouchdbDetails, appConfig, hadPushSuccess: boolean): Promise<UserDatabase | null> {
    const username = syncDetails.username
    if (!hadPushSuccess) {
      console.log('reOnboard: aborting — the scope-change push did not cleanly complete; keeping current DB (no data loss).')
      return null
    }
    // Hard gate: no pending media (media blobs are never in the records DB and would be lost).
    try {
      const pendingMedia = await this.syncMediaService.countPendingMediaFiles()
      if (pendingMedia && pendingMedia > 0) {
        console.log(`reOnboard: aborting — ${pendingMedia} media file(s) still pending upload; keeping current DB.`)
        return null
      }
    } catch (e) {
      console.log('reOnboard: aborting — could not verify pending media (' + e + '); keeping current DB.')
      return null
    }
    // Non-fatal log of how many local ids the scope-filtered server can confirm; never abort on it.
    try {
      const local = await userDb.db.allDocs({})
      const ids = local.rows.map(r => r.id).filter(id => typeof id === 'string' && id.substr(0, 7) !== '_design')
      if (ids.length) {
        const server = await remoteDb.allDocs({ keys: ids })
        const confirmed = server.rows.filter(r => r && r.value && !r.error && !r.value.deleted).length
        console.log(`reOnboard: per-id check — ${confirmed}/${ids.length} local records confirmed on server (any shortfall may be out of the new scope).`)
      }
    } catch (e) {
      console.log('reOnboard: per-id read-back skipped (' + e + ')')
    }
    // Resolve the profile id and storage id before destroying anything; the records DB is named by `account._id`, not the username alias.
    let userUUID
    let storageId
    try {
      const account = await this.userService.getUserAccount(username)
      userUUID = account.userUUID
      storageId = account._id
    } catch (e) {
      console.log('reOnboard: aborting — could not resolve user account (' + e + '); keeping current DB.')
      return null
    }
    // Keep the user's own profile doc across the wipe (login depends on it; the pull may not restore it).
    // Re-seed it with new_edits:false to keep the server's _rev; if it can't be read, abort rather than lock the user out.
    let profileDoc = null
    try {
      profileDoc = await userDb.db.get(userUUID)
    } catch (e) {
      console.log('reOnboard: aborting — could not read local user-profile ' + userUUID + ' (' + e + '); keeping current DB to avoid a login lockout.')
      return null
    }
    // Destroy ONLY the records DB, then rebuild via the canonical creation path.
    try {
      await userDb.destroy()
    } catch (e) {
      console.log('reOnboard: aborting — destroy failed (' + e + '); keeping current DB.')
      return null
    }
    const setAside = ((await this.variableService.get(setAsideKey(username))) || []).length
    if (setAside > 0) {
      console.log(`reOnboard: ${setAside} record(s) refused by the server were removed with the wipe.`)
    }
    await this.variableService.set(setAsideKey(username), [])
    const freshDb = await this.userService.createUserDatabase(storageId, userUUID)
    // Re-seed the preserved profile (same rev lineage → login preserved, pull reconciles cleanly).
    try {
      await freshDb.db.bulkDocs([profileDoc], { new_edits: false })
      console.log('reOnboard: re-seeded user-profile ' + userUUID + ' into the fresh DB (login preserved).')
    } catch (e) {
      console.log('reOnboard: WARNING — re-seeding the profile failed (' + e + '); the server pull should still restore it.')
    }
    // Rewind the per-user cursors so the fresh DB pulls the whole new scope from the feed head.
    await this.variableService.set(this.scopedVarKey('sync-pull-last_seq', syncDetails), 0)
    await this.variableService.set(this.scopedVarKey('sync-push-last_seq', syncDetails), 0)
    console.log('reOnboard: rebuilt fresh records DB for ' + username + '; full server pull follows.')
    return freshDb
  }

  /**
   * Dead code, never called, must not be revived: tombstones out-generate the server rev and drop records for good.
   * Scope changes go through `reOnboardUser()`; build nothing (tests, purgeNonce) on this function.
   */
  private async purgeOnPullScopeChange(userDb, syncDetails: SyncCouchdbDetails, replicationStatus: ReplicationStatus): Promise<ReplicationStatus> {
    // Known limit: the hash covers only server-resolved axes; assignment (`accessUserIds`) lives on each document, so it is not reclaimed here.
    const scopeHash = JSON.stringify({
      locations: syncDetails.deviceSyncLocations || [],
      createdByMe: syncDetails.syncCreatedByMe === true,
      createdByUserId: syncDetails.createdByUserId || null,
      collectedAt: syncDetails.collectedAtLocations || [],
      ownOnly: syncDetails.pullOwnRecordsOnly === true
    })
    const varName = `improved-pull-scope-hash-${syncDetails.username}`
    const previousHash = await this.variableService.get(varName)
    if (!previousHash) {
      // First improved sync with this feature: record the baseline, never purge blind.
      await this.variableService.set(varName, scopeHash)
      return replicationStatus
    }
    if (previousHash === scopeHash) {
      return replicationStatus
    }
    // Scope CHANGED. Evaluate the current pull selector locally.
    const pullSelector = this.getPullSelector(syncDetails)
    const clauses = pullSelector && Array.isArray(pullSelector['$or']) ? pullSelector['$or'] : []
    if (clauses.length === 0) {
      // Nothing pullable resolves (e.g. own-only with no identity) — refuse to purge on an empty
      // selector; record the hash so we don't re-enter every sync.
      await this.variableService.set(varName, scopeHash)
      return replicationStatus
    }
    // Only docs of pull-enabled forms are candidates (dead code, see the banner above).
    const pullFormIds = new Set(
      (syncDetails.formInfos || [])
        .filter(f => f && f.couchdbSyncSettings && f.couchdbSyncSettings.enabled && f.couchdbSyncSettings.pull)
        .map(f => f.id)
    )
    const allDocs = await userDb.db.allDocs({ include_docs: true })
    const tombstones = []
    for (const row of allDocs.rows) {
      const doc: any = row.doc
      if (!doc || typeof doc._id !== 'string' || doc._id.substr(0, 7) === '_design') { continue }
      if (doc._id === syncDetails.createdByUserId) { continue }            // own profile
      if (!doc.form || !pullFormIds.has(doc.form.id)) { continue }         // not a pull-scoped type
      if (doc.form.id === 'user-profile') { continue }                     // never purge profiles
      if (clauses.some(clause => this.docMatchesFlatClause(doc, clause))) { continue } // still in scope
      tombstones.push({ _id: doc._id, _rev: doc._rev, _deleted: true, localPurge: true })
    }
    let purged = 0
    for (const tombstone of tombstones) {
      try {
        await userDb.db.put(tombstone)
        purged++
      } catch (e) {
        console.log(`purge: failed to tombstone ${tombstone._id} (will retry next sync): ` + e)
      }
    }
    if (purged === tombstones.length) {
      // Full success (including the zero-candidates case) — advance the baseline.
      await this.variableService.set(varName, scopeHash)
    }
    if (purged > 0) {
      console.log(`Improved sync (D56): purged ${purged} out-of-scope local doc(s) after scope change.`)
      this.syncMessage$.next({ message: `${_TRANSLATE('Removed records no longer assigned to this account:')} ${purged}` })
    }
    replicationStatus.purged = purged
    return replicationStatus
  }

  /**
   * Handle a locked-device (423) response: if a final drain is allowed, re-open the session with `x-final-drain`,
   * run one push, then POST lock-drain-complete. Returns a ReplicationStatus flagged `deviceLocked`.
   */
  private async handleDeviceLocked(e, userDb, appConfig, syncDetails: SyncCouchdbDetails, replicationStatus: ReplicationStatus): Promise<ReplicationStatus> {
    const body = (e && e.error) || {}
    const message = body.message || _TRANSLATE('This device has been locked by an administrator.')
    let result: ReplicationStatus = { ...replicationStatus, deviceLocked: true, deviceLockMessage: message }
    if (!body.drainAllowed) {
      return result
    }
    try {
      // Re-open the session; the server only returns one to a locked device when this header is set.
      // It must carry the Bearer like any improved sync, or the server checks the legacy device token.
      const drainSession = await this.startSyncSession(syncDetails, { 'x-final-drain': 'true' })
      const remoteDb = this.remoteDbFor(syncDetails, drainSession.syncSessionUrl, appConfig)
      const drainStatus = await this.push(userDb, remoteDb, appConfig, syncDetails)
      result = { ...result, ...drainStatus, deviceLocked: true, deviceLockMessage: message }
      // Acknowledge the drain so the server finalizes the lock (idempotent, best-effort). The route is
      // behind has-device-token-or-has-upload-token; without the upload token it answers 401.
      await this.http.post(
        `${syncDetails.serverUrl}app/${syncDetails.groupId}/device/${syncDetails.deviceId}/lock-drain-complete`,
        {},
        { headers: new HttpHeaders({ 'Authorization': appConfig.uploadToken }) }
      ).toPromise()
    } catch (drainErr) {
      // Drain failed (offline / already sealed). Still report locked so the UI reacts.
      result.pushError = `${_TRANSLATE('Device is locked. A final sync could not complete.')}`
    }
    return result
  }

  /**
   * Per-user lockout (423 'user_locked' / 'user_blocked'); the device itself is not locked and there is no final drain.
   * Blocked wipes the local records DB unless media is pending (never tombstones); both log the user out.
   */
  private async handleUserLockout(e, userDb, appConfig, syncDetails: SyncCouchdbDetails, replicationStatus: ReplicationStatus): Promise<ReplicationStatus> {
    const body = (e && e.error) || {}
    const wipe = body.wipe === true
    const message = wipe
      ? _TRANSLATE('Your account has been blocked by an administrator.')
      : _TRANSLATE('Your account has been locked by an administrator.')
    let wiped = false
    if (wipe) {
      try {
        const pendingMedia = await this.syncMediaService.countPendingMediaFiles()
        if (!pendingMedia || pendingMedia === 0) {
          await userDb.destroy()
          wiped = true
          // Rewind the per-user cursors (they live in variableService, which destroy does not touch), or an unblocked user pulls nothing.
          await this.variableService.set(this.scopedVarKey('sync-pull-last_seq', syncDetails), 0)
          await this.variableService.set(this.scopedVarKey('sync-push-last_seq', syncDetails), 0)
        }
      } catch (destroyErr) {
        wiped = false // keep the data rather than risk a partial destroy
      }
    }
    // Finding 80: a blocked teacher must not sign in here again. Records wiped -> the account goes too;
    // records kept (media pending) -> the account stays but cannot be opened.
    if (wipe) {
      try { await this.userService.closeLocalAccount(syncDetails.username, { remove: wiped }) } catch (closeErr) { /* best-effort */ }
    } else {
      // Locked (owner 2026-11-19): records and account kept, but no offline sign-in until unlocked.
      try { await this.userService.lockLocalAccount(syncDetails.username) } catch (lockErr) { /* best-effort */ }
    }
    // Off this device regardless of the wipe outcome. logout() clears the session and (Cordova/SP2)
    // reloads to the login screen; another user can sign in immediately since the device is not locked.
    try { await this.userService.logout() } catch (logoutErr) { /* best-effort */ }
    return { ...replicationStatus, deviceLocked: true, deviceLockMessage: message }
  }

  async push(userDb, remoteDb, appConfig, syncDetails): Promise<ReplicationStatus> {
    // Get the sequences we'll be starting with.
    let push_last_seq = await this.variableService.get(this.scopedVarKey('sync-push-last_seq', syncDetails))

    if (typeof push_last_seq === 'undefined') {
      push_last_seq = 0;
    }
    if (this.fullSync && this.fullSync === 'push') {
      push_last_seq = 0;
    }

    let progress = {
      'direction': 'push',
      'message': 'About to push any new data to the server.'
    }
    
    this.syncMessage$.next(progress)

    let status = <ReplicationStatus>{
      pushed: 0,
      info: '',
      remaining: 0,
      direction: 'push'
    };
    
    let failureDetected = false
    let pushed = 0
    const setAsideUser = this.setAsideUser(syncDetails)
    const listed = new Set<string>(setAsideUser ? ((await this.variableService.get(setAsideKey(setAsideUser))) || []).map((entry: SetAside) => entry.id) : [])
    const baseFilter = this.buildPushFilter(appConfig, syncDetails)
    let syncOptions = {
      ...syncDetails.usePouchDbLastSequenceTracking ? { } : { "since": push_last_seq },
      "batch_size": this.batchSize,
      "batches_limit": 1,
      "changes_batch_size": this.changesBatchSize,
      "remaining": 100,
      "pushed": pushed,
      "checkpoint": 'source',
      "filter": listed.size ? (doc => baseFilter(doc) && !listed.has(doc._id)) : baseFilter
    }

    syncOptions = this.pushSyncOptions ? this.pushSyncOptions : syncOptions
    let error;
    try {
      status = <ReplicationStatus>await this._push(userDb, remoteDb, syncOptions);
      if (typeof status.pushed !== 'undefined') {
        pushed = pushed + status.pushed
        status.pushed = pushed
      } else {
        status.pushed = pushed
      }
      this.syncMessage$.next(status)
    } catch (statusWithError) {
      status = {
        ...status,
        ...statusWithError
      }
      if (statusWithError.pushError) {
        error = statusWithError.pushError
      }
      failureDetected = true
      // A refused provenance stamp is repairable, and only the server knows the right value. Adopt
      // it here so the retry that follows carries these documents instead of failing forever. Best
      // effort: a repair that cannot run must not change what the user is told about the push.
      try {
        const refused = (statusWithError.info && statusWithError.info.errors) || []
        console.log(`Sync repair: push refused ${refused.length} document(s): ` +
          refused.map((e:any) => `${e && e.id} => ${e && (e.reason || e.error)}`).join(' | '))
        const healed = await healImmutableStampErrors(
          (statusWithError.info && statusWithError.info.errors) || [],
          userDb.db,
          (id) => this.readDocThroughProxy(id, syncDetails, appConfig)
        )
        if (healed > 0) {
          error = `${error} ${_TRANSLATE('Repaired')} ${healed}.`
        }
      } catch (e) {
        console.log('Sync repair failed (non-fatal): ' + e)
      }
      // Sets the refused records aside.
      if (setAsideUser) {
        try {
          await this.setAsideRefused(userDb, setAsideUser, (statusWithError.info && statusWithError.info.errors) || [])
        } catch (e) {
          console.log('Setting refused records aside failed (non-fatal): ' + e)
        }
      }
    }
    
    status.initialPushLastSeq = push_last_seq
    status.currentPushLastSeq = status.info.last_seq

    if (failureDetected) {
      console.error(status)
      status.pushError = `${error.message || error}. ${window['t']('Trying again')}: ${window['t']('Retry ')}${this.retryCount}.`
    }
    this.syncMessage$.next(status)

    return status;
  }

  // Bookkeeping for the "Downloaded" total only: a failure here must never fail the sync.
  private async recordDownloaded(userDb, ids: string[]): Promise<void> {
    try {
      if (userDb && userDb.db) { await recordDownloadedIds(userDb.db, ids) }
    } catch (e) {
      console.warn('Could not record downloaded record ids', e)
    }
  }

  _pull(userDb, remoteDb, syncOptions):Promise<ReplicationStatus> {
    return new Promise( (resolve, reject) => {
      let checkpointProgress = 0, diffingProgress = 0, startBatchProgress = 0, pendingBatchProgress = 0
      let status = <ReplicationStatus>{
        pulled: 0,
        pullConflicts: [],
        info: '',
        direction: ''
      }
      const direction = 'pull'
      let recording: Promise<void> = Promise.resolve()
      try {
        userDb.db['replicate'].from(remoteDb, syncOptions).on('complete', async (info) => {
          // console.log("info.last_seq: " + info.last_seq)
          status = <ReplicationStatus>{
            pulled: info.docs_written,
            info: info,
            direction: direction
          }
          await recording
          // - PouchDB COMPLETES a replication whose per-document writes were denied, with the failures
          // in `info`. Resolving would let the caller bank `last_seq` past documents that never landed.
          if (pullWriteFailed(info)) {
            reject(Object.assign(new Error(`${info.doc_write_failures || info.errors.length} document(s) failed to save: ` +
              (info.errors || []).map((e: any) => `${e && e.id}: ${e && (e.reason || e.message || e.name || e.error)}`).join('; ')),
              { failedIds: (info.errors || []).map((e: any) => e && e.id).filter(Boolean), lastSeq: info.last_seq }))
            return
          }
          resolve(status)
        }).on('change', async (info) => {
          // The sync screen's "Downloaded" total: remember which records this pull wrote.
          const ids = (info.docs || []).map((doc: any) => doc && doc._id)
          recording = recording.then(() => this.recordDownloaded(userDb, ids))
          const pulled = syncOptions.pulled + info.docs_written
          const progress = {
            'docs_read': info.docs_read,
            'docs_written': info.docs_written,
            'doc_write_failures': info.doc_write_failures,
            'pending': info.pending,
            'direction': 'pull',
            'last_seq': info.last_seq,
            'pulled': pulled
          }
          // The cursor key comes in via syncOptions.lastSeqKey (same per-user key the caller reads).
          // `info` is cumulative: after a failed save the cursor stays at the last batch that landed whole.
          if (!pullWriteFailed(info)) {
            await this.variableService.set(syncOptions.lastSeqKey || 'sync-pull-last_seq', info.last_seq)
          }
          this.syncMessage$.next(progress)
        }).on('checkpoint', (info) => {
          if (info) {
            // console.log(direction + ': Checkpoint - Info: ' + JSON.stringify(info));
            let progress;
            if (info.checkpoint) {
              checkpointProgress = checkpointProgress + 1
              progress = {
                'message': checkpointProgress,
                'type': 'checkpoint',
                'direction': direction
              };
            } else if (info.diffing) {
              diffingProgress = diffingProgress + 1
              progress = {
                'message': diffingProgress,
                'type': 'diffing',
                'direction': direction
              };
            } else if (info.startNextBatch) {
              startBatchProgress = startBatchProgress + 1
              progress = {
                'message': startBatchProgress,
                'type': 'startNextBatch',
                'direction': direction
              };
            } else if (info.pendingBatch) {
              pendingBatchProgress = pendingBatchProgress + 1
              progress = {
                'message': pendingBatchProgress,
                'type': 'pendingBatch',
                'direction': direction
              };
            }
            this.syncMessage$.next(progress);
          } else {
            console.log(direction + ': Calculating Checkpoints.');
          }
        }).on('error', function (error) {
          reject(error)
        });
      } catch (e) {
        console.log("Error replicating: " + e)
        // Logged and dropped, this promise never settled and the sync hung on it.
        reject(e)
      }
    })
  }

  async pull(userDb, remoteDb, syncDetails, prePullLastSeq): Promise<ReplicationStatus> {
    let status = <ReplicationStatus>{
      pulled: 0,
      pullError: '',
      pullConflicts: [],
      info: '',
      remaining: 0,
      direction: 'pull' 
    };
    if (typeof prePullLastSeq === 'undefined') {
      prePullLastSeq = 0;
    }
    // Do not reset the cursor here: `sync()` already rewound it, and zeroing would discard the manifest checkpoint.
    const pullSelector = this.getPullSelector(syncDetails);
    let progress = {
      'direction': 'pull',
      'message': 'Received data from remote server.'
    }
    this.syncMessage$.next(progress)
    let failureDetected = false
    let error;
    let pulled = 0
    
    // batches_limit is 1 to reduce memory load on the tablet (max docs in memory = batch_size x batches_limit).
    let syncOptions = {
      ...syncDetails.usePouchDbLastSequenceTracking ? { } : { "since": prePullLastSeq },
      "batch_size": this.batchSize,
      "write_batch_size": this.writeBatchSize,
      "batches_limit": 1,
      "pulled": pulled,
      "selector": pullSelector,
      "checkpoint": 'target',
      "changes_batch_size": this.changesBatchSize,
      // Per-user cursor key so _pull's incremental 'change' handler writes the SAME key the caller
      // reads (improved mode namespaces by username; legacy/SP2 keep the global key).
      "lastSeqKey": this.scopedVarKey('sync-pull-last_seq', syncDetails)
    }

    syncOptions = this.pullSyncOptions ? this.pullSyncOptions : syncOptions

    try {
      status = <ReplicationStatus>await this._pull(userDb, remoteDb, syncOptions);
      if (typeof status.pulled !== 'undefined') {
        pulled = pulled + status.pulled
        status.pulled = pulled
      } else {
        status.pulled = pulled
      }
      this.syncMessage$.next(status)
    } catch (e) {
      console.log("Error: " + e)
      failureDetected = true
      error = e
    }
    
    status.initialPullLastSeq = prePullLastSeq
    status.currentPushLastSeq = status.info.last_seq
    status.batchSize = this.batchSize

    if (failureDetected) {
      status.pullError = `${error.message || error}. ${window['t']('Trying again')}: ${window['t']('Retry ')}${this.retryCount}.`
      // Only a run that COMPLETED has a last_seq past its failed records; an aborted one has none.
      if (error && error.failedIds && error.failedIds.length && error.lastSeq) {
        status.pullFailedIds = error.failedIds
        status.pullFailedLastSeq = error.lastSeq
      }
    } 
    
    this.syncMessage$.next(status)
    
    return status;
  }

  /**
   * After MAX_PULL_ATTEMPTS: move the cursor past records that failed to save locally and keep their
   * ids, so the pull goes on and the next sync fetches exactly those records again.
   */
  private async skipFailedPullDocs (status: any, syncDetails: SyncCouchdbDetails) {
    if (!status || !status.pullFailedLastSeq || !status.pullFailedIds || !status.pullFailedIds.length) { return }
    const key = this.scopedVarKey('sync-pull-retry-ids', syncDetails)
    const owed = (await this.variableService.get(key)) || []
    // Ids first: a cursor banked without them would lose the records for good.
    await this.variableService.set(key, Array.from(new Set([...owed, ...status.pullFailedIds])))
    await this.variableService.set(this.scopedVarKey('sync-pull-last_seq', syncDetails), status.pullFailedLastSeq)
    status.pullError = `${status.pullError} ${status.pullFailedIds.length} record(s) skipped; they are fetched again at the next sync.`
  }

  /**
   * Fetch the records a previous sync skipped and write them as replication would. One that lands, or
   * that the server no longer holds for this user (not_found), is forgotten; the rest stay owed. Never
   * fails the sync: a record that still cannot be fetched or written waits for the next one.
   */
  private async retrySkippedPullDocs (userDb: UserDatabase, syncDetails: SyncCouchdbDetails) {
    const key = this.scopedVarKey('sync-pull-retry-ids', syncDetails)
    const ids: string[] = (await this.variableService.get(key)) || []
    if (!ids.length) { return }
    try {
      const body = await this.fetchBulkGet(ids, syncDetails)
      const docs = []
      const gone = new Set<string>()
      for (const result of (body && body.results) || []) {
        for (const entry of result.docs || []) {
          if (entry.ok) { docs.push(entry.ok) } else if (entry.error && entry.error.error === 'not_found') { gone.add(result.id) }
        }
      }
      const errors = docs.length ? await userDb.db.bulkDocs(docs, { new_edits: false }) : []
      const failed = new Set((errors || []).filter((r: any) => r && r.error).map((r: any) => r.id))
      const landed = new Set(docs.map((d: any) => d._id).filter(id => !failed.has(id)))
      await this.variableService.set(key, ids.filter(id => !landed.has(id) && !gone.has(id)))
    } catch (e) {
      console.log('Retry of skipped records failed; they stay owed for the next sync: ' + e)
    }
  }

  // `_bulk_get` with no rev answers the winning revision with its history, which is what the
  // replicator writes; `remoteDb.bulkGet` would fall back to plain GETs the proxy refuses.
  private async fetchBulkGet (ids: string[], syncDetails: SyncCouchdbDetails): Promise<any> {
    const response = await fetch(`${syncProxyUrl(syncDetails.serverUrl, syncDetails.groupId)}/_bulk_get?revs=true`, {
      method: 'POST',
      headers: { 'Authorization': `Bearer ${syncDetails.improvedAccessToken}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ docs: ids.map(id => ({ id })) })
    })
    if (!response.ok) { throw new Error(`skipped-record fetch failed: ${response.status}`) }
    return response.json()
  }

  // Delegates. The selector and its local mirror are pure functions and live in `pull-selector.ts`
  // so they can be tested without standing up this service; see `pull-selector.spec.ts`.
  getPullSelector(syncDetails:SyncCouchdbDetails) {
    return getPullSelector(syncDetails, AppContext.Client)
  }

  private docMatchesFlatClause(doc: any, clause: any): boolean {
    return docMatchesFlatClause(doc, clause)
  }

  async pullFormResponses(userDb, remoteDb, docIds, syncDetails, prePullLastSeq): Promise<ReplicationStatus> {
    let status = <ReplicationStatus>{
      pulled: 0,
      pullError: '',
      pullConflicts: [],
      info: '',
      remaining: 0,
      direction: 'pull' 
    };
    if (typeof prePullLastSeq === 'undefined') {
      prePullLastSeq = await this.variableService.get(this.scopedVarKey('sync-pull-last_seq', syncDetails))
    }
    if (this.fullSync && this.fullSync === 'pull') {
      prePullLastSeq = await this.variableService.get(this.scopedVarKey('sync-pull-last_seq', syncDetails))
    }

    let progress = {
      'direction': 'pull',
      'message': 'Received data from remote server.'
    }
    this.syncMessage$.next(progress)
    let failureDetected = false
    let error;
    let pulled = 0

    // batches_limit is 1 to reduce memory load on the tablet (max docs in memory = batch_size x batches_limit).
    let syncOptions = {
      ...syncDetails.usePouchDbLastSequenceTracking ? { } : { "since": prePullLastSeq },
      "batch_size": this.batchSize,
      "write_batch_size": this.writeBatchSize,
      "batches_limit": 1,
      "pulled": pulled,
      "doc_ids": docIds,
      "checkpoint": 'target',
      "changes_batch_size": this.changesBatchSize,
      "lastSeqKey": this.scopedVarKey('sync-pull-last_seq', syncDetails)
    }
    syncOptions = this.pullSyncOptions ? this.pullSyncOptions : syncOptions

    try {
      status = <ReplicationStatus>await this._pull(userDb, remoteDb, syncOptions);
      if (typeof status.pulled !== 'undefined') {
        pulled = pulled + status.pulled
        status.pulled = pulled
      } else {
        status.pulled = pulled
      }
      this.syncMessage$.next(status)
    } catch (e) {
      console.log("Error: " + e)
      failureDetected = true
      error = e
    }
    
    status.initialPullLastSeq = prePullLastSeq
    status.currentPushLastSeq = status.info.last_seq
    status.batchSize = this.batchSize

    if (failureDetected) {
      status.pullError = `${error.message || error}. ${window['t']('Trying again')}: ${window['t']('Retry ')}${this.retryCount}.`
    } 
    
    this.syncMessage$.next(status)
    
    return status;
  }
}
