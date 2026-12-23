import { Injectable } from '@angular/core';
import { Subject } from 'rxjs';
import { HttpClient } from '@angular/common/http';
import * as pako from 'pako';

import { AppConfigService } from '../../../shared/_services/app-config.service';
import { UserService } from '../../../shared/_services/user.service';
import { TangyFormsInfoService } from 'src/app/tangy-forms/tangy-forms-info-service';
import {VariableService} from "../../../shared/_services/variable.service";
import { SyncService } from '../../../sync/sync.service';
import { SyncCompatibilityMode } from '../../../shared/_classes/app-config.class';
import { SyncDirection } from '../../../sync/sync-direction.enum';
import { ImprovedCredentialService } from '../../../sync/improved-credential.service';
import { uploadWithStamp } from '../../../sync/upload-stamp';
import { _TRANSLATE } from '../../../shared/translation-marker';
import { ReplicationStatus } from '../../../sync/classes/replication-status.class';
import { SyncLock } from '../../../sync/sync-lock';
import { classifySyncError, refusalCode, dueForResend, recordRefusals, dropIds, pruneSetAside, resetTries, editVersion, setAsideKey, SetAside } from '../../../sync/sync-error-class';

const syncLock = new SyncLock();

/** Emits the result of every finished sync, from any caller. */
export const syncFinished$ = new Subject<any>();

/** 403 codes the server gives for one record; any other 403 code 3 times in a row stops the upload. */
const DOC_REFUSAL_CODES = ['refused_document', 'author_not_caller', 'created_by_not_caller', 'created_by_changed', 'unstamped_record_delete'];
const SAME_CODE_STOP = 3;

@Injectable()
export class SyncingService {
  window;
  constructor(
    private appConfigService: AppConfigService,
    private http: HttpClient,
    private tangyFormsInfoService: TangyFormsInfoService,
    private userService: UserService,
    private variableService:VariableService,
    private syncService: SyncService,
    private improvedCredentialService: ImprovedCredentialService
  ) {
    this.window = window;
  }

  async getLoggedInUser(): Promise<string> {
    return await this.variableService.get('currentUser');
  }

  /**
   * Syncs one user's records, one sync at a time per user (see SyncLock).
   * @param username the user whose database is synced
   * @param skipByFormId form ids left out of the upload
   * @param fullSync a full re-sync direction, from the Sync page
   */
  sync(username, skipByFormId?:Array<string>, fullSync?:SyncDirection) {
    const args = JSON.stringify([skipByFormId || [], fullSync || null]);
    return syncLock.run(username, args, () => this.runSync(username, skipByFormId, fullSync)
      .then(result => { syncFinished$.next(result); return result; }));
  }

  private async runSync(username, skipByFormId?:Array<string>, fullSync?:SyncDirection) {
    // Trust caps direction: unconfirmed (default) is upload-only via `/upload`, no pull session;
    // confirmed for download runs the couch two-way path (`syncImproved`) with the per-user Bearer.
    // The flag is set once the server reports the binding as `trusted`; absent means upload-only.
    const appConfig = await this.appConfigService.getAppConfig()
    if (appConfig.syncCompatibilityMode === SyncCompatibilityMode.Improved) {
      // Obtain / refresh the per-user credential and sync the confirmed flag from server trust.
      // A non-null token means the user's profile is TRUSTED ⇒ run two-way download. Unconfirmed
      // (or unreachable issuer) ⇒ null ⇒ fall through to the legacy upload-only path.
      const accessToken = await this.improvedCredentialService.ensureCredential(username)
      if (accessToken) {
        // Stamp the upload queue before the couch push and roll back if it fails (see
        // upload-stamp.ts). Never stamp pulled records: they arrive already stamped.
        const pendingDocIds = await this.getUploadQueue(username, skipByFormId)
        const DB = await this.userService.getUserDatabase(username)
        // fullSync='pull' (from the Sync page's "Re-download all records" action) forces the pull
        // cursor to 0 so the current user re-downloads their entire in-scope set — the recovery path
        // for a stale/partial local DB. Normal syncs leave it undefined (incremental).
        const replicationStatus = await uploadWithStamp(
          DB,
          pendingDocIds,
          () => this.syncService.syncImproved(username, false, fullSync),
          async status => (status && status.pushError) ? true : this.setAsideAmong(username, pendingDocIds)
        )
        const setAside = ((await this.variableService.get(setAsideKey(username))) || []).length
        if (replicationStatus && !replicationStatus.pushError && setAside) {
          replicationStatus.pushError = `${_TRANSLATE('Records refused by the server:')} ${setAside}`
        }
        // Two-way only: surface the download count to the sync screen. Legacy/upload-only paths
        // keep returning `true` (both callers treat the result as truthy), so this is inert there.
        return replicationStatus || true
      }
      // else: fall through to upload-only (legacy push).
    }
    const refusedCount = await this.push(username, skipByFormId)
    // Records the server refused did not upload: not a green tick (sync-outcome.ts reads pushError).
    if (refusedCount) { return <ReplicationStatus>{ pushError: `${_TRANSLATE('Records refused by the server:')} ${refusedCount}` } }
    return true
  }

  /**
   * Uploads the queue one record at a time and returns how many records stay set aside.
   * New records go first, then set-aside records that are due (see dueForResend). A refused record
   * is set aside with its code; a busy server or any other failure stops the upload until the next sync.
   */
  async push(username, skipByFormId:Array<string> = []): Promise<number> {
    const refusedKey = setAsideKey(username);
    const doc_ids: string[] = (await this.getUploadQueue(username, skipByFormId)) || [];
    const DB = await this.userService.getUserDatabase(username);
    const stored: SetAside[] = (await this.variableService.get(refusedKey)) || [];
    const ids = Array.from(new Set([...doc_ids, ...stored.map(entry => entry.id)]));
    const versions = new Map<string, string>();
    if (ids.length) {
      (await DB.allDocs({ keys: ids, include_docs: true })).rows
        .filter(row => row && row.doc)
        .forEach(row => versions.set(row.id, editVersion(row.doc)));
    }
    // Drops set-aside entries whose record is gone from the tablet.
    let list: SetAside[] = pruneSetAside(stored, new Set(versions.keys()));
    const listed = new Map(list.map(entry => [entry.id, entry] as [string, SetAside]));
    const ordered = [
      ...doc_ids.filter(id => !listed.has(id)),
      ...doc_ids.filter(id => listed.has(id) && dueForResend(listed.get(id), versions.get(id)))
    ];
    let streakCode = '';
    let streak = 0;
    try {
      const userProfile = await this.userService.getUserProfile(username);
      const appConfig = await this.appConfigService.getAppConfig()
      for (const doc_id of ordered) {
        try {
          // Stamped before the POST so the uploaded body carries it; rolled back if the POST fails.
          await uploadWithStamp(DB, [doc_id], async () => {
            const doc = await DB.get(doc_id);
            // Insert the userProfileId as an input.
            doc['items'][0]['inputs'].push({ name: 'userProfileId', value: userProfile._id });
            doc['items'][0]['inputs'].push({ name: 'tabletUserName', value: username });
            // Redact any fields marked as private.
            doc['items'].forEach(item => {
            item['inputs'].forEach(input => {
                if (input.private) {
                  input.value = '';
                }
              });
            });
            const body = pako.deflate(JSON.stringify({ doc }), { to: 'string' });
            await this.http.post(`${appConfig.serverUrl}api/${appConfig.groupId}/upload`, body, {
              headers: await this.improvedCredentialService.uploadHeaders(appConfig, username)
            }).toPromise();
          });
          list = dropIds(list, [doc_id]);
          streak = 0;
        } catch (error) {
          if (classifySyncError(error) !== 'refused') { throw error; }
          const reason = refusalCode(error);
          list = recordRefusals(list, [{ id: doc_id, reason, version: versions.get(doc_id) }]);
          if (error.status !== 403 || DOC_REFUSAL_CODES.includes(reason)) { streak = 0; continue; }
          streak = reason === streakCode ? streak + 1 : 1;
          streakCode = reason;
          if (streak >= SAME_CODE_STOP) { throw error; }
        }
      }
      return list.length;
    } finally {
      // Saved on the way out of a stopped upload too, so a refusal found before the stop is kept.
      await this.variableService.set(refusedKey, list);
    }
  }

  /**
   * @param username the user
   * @param ids record ids
   * @returns the ids among them that are set aside
   */
  private async setAsideAmong(username: string, ids: string[]): Promise<string[]> {
    const listed = new Set(((await this.variableService.get(setAsideKey(username))) || []).map((entry: SetAside) => entry.id));
    return (ids || []).filter(id => listed.has(id));
  }

  /**
   * Gives every set-aside record of this user 3 more tries. Called on a real login.
   * @param username the user who logged in
   */
  async resetSetAsideTries(username: string): Promise<void> {
    const list: SetAside[] = (await this.variableService.get(setAsideKey(username))) || [];
    if (list.length) { await this.variableService.set(setAsideKey(username), resetTries(list)); }
  }

  async getUploadQueue(username: string = '', skipByFormId: Array<string> = []) {
    const allFormIds = (await this.tangyFormsInfoService.getFormsInfo()).map(info => info.id)
    const appConfig = await this.appConfigService.getAppConfig()
    if (appConfig.teachProperties?.useAttendanceFeature) {
      allFormIds.push('attendance')
      allFormIds.push('scores')
      allFormIds.push('behavior')
    }
    const includeByFormId = allFormIds.filter(id => !skipByFormId.includes(id))
    const DB = await this.userService.getUserDatabase(username);
    let localNotUploadedDocIds = []
    if (appConfig.uploadUnlockedFormReponses) {
      const results = await DB.query('responsesUnLockedAndNotUploaded/responsesUnLockedAndNotUploaded', {keys: includeByFormId});
      localNotUploadedDocIds = [
        ...localNotUploadedDocIds,
        ...results.rows.map(row => row.id)
      ]
    }
    const results = await DB.query('tangy-form/responsesLockedAndNotUploaded', {keys: includeByFormId});
    localNotUploadedDocIds = [
      ...localNotUploadedDocIds,
      ...results.rows.map(row => row.id)
    ]
    // Roster-owned documents are never uploaded (read-only on device, and stamping them blocks the
    // push), so drop them from the queue or they count as pending forever. One bulk read, no view.
    if (localNotUploadedDocIds.length > 0) {
      const queued = await DB.allDocs({ keys: localNotUploadedDocIds, include_docs: true })
      localNotUploadedDocIds = queued.rows
        .filter(row => row && row.doc && row.doc.rosterOwned !== true)
        .map(row => row.id)
    }
    // Also mark the user profile for upload if it has been modified since last upload.
    const userProfile = await this.userService.getUserProfile(username || await this.getLoggedInUser())
    return userProfile.lastModified > userProfile.uploadDatetime
      ? [ ...localNotUploadedDocIds, userProfile._id ]
      : localNotUploadedDocIds
  }

  /**
   * The uploaded records of one user: finished ones, plus unfinished ones when the group uploads those.
   * @param username the user whose database is read
   * @returns one view row per record
   */
  async getDocsUploaded(username?: string) {
    const appConfig = await this.appConfigService.getAppConfig()
    const DB = await this.userService.getUserDatabase(username);
    const finished = await DB.query('tangy-form/responsesLockedAndUploaded');
    if (!appConfig.uploadUnlockedFormReponses) { return finished.rows; }
    const unfinished = await DB.query('tangy-form/responsesUnLockedAndUploaded');
    return [...finished.rows, ...unfinished.rows];
  }

  async getAllUsersDocs(username?: string) {
    const DB = await this.userService.getUserDatabase(username);
    try {
      const result = await DB.allDocs({
        include_docs: true,
        attachments: true
      });
      return result;
    } catch (err) {
      console.log(err);
    }
  }
}
