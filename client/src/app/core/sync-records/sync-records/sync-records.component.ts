import { syncOutcomeOf } from '../../../sync/sync-outcome';
import { Component, OnInit, OnDestroy, NgZone } from '@angular/core';

import { SyncingService } from '../_services/syncing.service';
import { UserService } from '../../../shared/_services/user.service';
import {AppConfigService} from '../../../shared/_services/app-config.service';
import { SyncCompatibilityMode } from '../../../shared/_classes/app-config.class';
import { SyncDirection } from '../../../sync/sync-direction.enum';
import {SyncMediaService} from "../../../sync/sync-media.service";
import {ImprovedCredentialService} from "../../../sync/improved-credential.service";
import {AutoSyncService} from "../../../shared/_services/auto-sync.service";
import {_TRANSLATE} from "../../../shared/translation-marker";
import { canRedownload } from '../can-redownload';
import { countDownloaded } from '../../../sync/downloaded-records';
import {Subscription} from "rxjs";
import {HttpEventType} from "@angular/common/http";

@Component({
  standalone: false,
  selector: 'app-sync-records',
  templateUrl: './sync-records.component.html',
  styleUrls: ['./sync-records.component.css']
})
export class SyncRecordsComponent implements OnInit, OnDestroy {
  isSyncSuccesful: boolean = undefined;
  // Finding 78 — why the last sync was not successful, when the result said so. Cleared at the
  // start of every run so a stale reason cannot outlive the failure it described.
  syncFailureMessage: string = null;
  syncStatus = '';
  allUsersSyncData;
  docsNotUploaded: number;
  docsUploaded: number;
  // Improved sync only: records on this device that arrived by a pull and are still here (a total,
  // not the last sync — see downloaded-records.ts). Hidden in legacy mode (see isTwoWay).
  isTwoWay = false;
  // This user downloads (see canRedownload), so the re-download action shows.
  isTwoWaySync = false;
  docsDownloaded = 0;
  syncPercentageComplete: number;
  syncProtocol = '';
  contentVersion = '';
  window: any;
  peerList = [];
  uploadProgress: any = {};
  progress: number;
  uploadSub: Subscription;
  statusMessage: string;
  syncComplete:boolean = false;
  showDirectoryDialog: boolean
  // Live connectivity + file/sync state for the redesigned status panel.
  isOffline = false;
  isSyncing = false;
  isCordovaApp = false;
  pendingFiles = 0;
  // Files the server refused in the last sync, with the reason; tapping the pending count lists them.
  failedFiles: Array<{fileName: string, error: string}> = [];
  showFailedFiles = false;
  // Automatic Sync toggles (device-local prefs). Form responses default ON, media OFF.
  autoSyncFormResults = false;
  autoSyncFiles = false;
  private onlineListener = () => { this.isOffline = false; };
  private offlineListener = () => { this.isOffline = true; };

  constructor(
    private syncingService: SyncingService,
    private userService: UserService,
    private appConfigService: AppConfigService,
    private syncMediaService: SyncMediaService,
    private improvedCredentialService: ImprovedCredentialService,
    private autoSyncService: AutoSyncService,
    private zone: NgZone
  ) {
    this.window = window;
  }

  async ngOnInit() {
    this.isCordovaApp = !!this.window['isCordovaApp'];
    this.isOffline = !navigator.onLine;
    this.window.addEventListener('online', this.onlineListener);
    this.window.addEventListener('offline', this.offlineListener);
    const appConfig = await this.appConfigService.getAppConfig();
    this.syncProtocol = appConfig.syncProtocol ? appConfig.syncProtocol : '1'
    this.isTwoWay = appConfig.syncCompatibilityMode === SyncCompatibilityMode.Improved
    // A two-way group downloads, and so does an upload-only user with "+ own records".
    const currentUser = this.userService.getCurrentUser();
    // Display-only (whether to offer re-download); an unreadable store must not break the page.
    const delivered = currentUser ? await this.improvedCredentialService.getDeliveredScope(currentUser).catch(() => null) : null;
    this.isTwoWaySync = canRedownload(this.isTwoWay, appConfig.syncLevel, delivered ? delivered.syncCreatedByMe : undefined)
    if (typeof this.syncProtocol !== 'undefined' && this.syncProtocol === '2') {
    } else {
      await this.getUploadProgress();
    }
    // Unreadable is shown as unknown (null), never as 0 files pending.
    this.pendingFiles = await this.syncMediaService.countPendingMediaFiles().then(n => Math.max(0, n), () => null);
    const autoSync = await this.autoSyncService.getSettings();
    this.autoSyncFormResults = autoSync.autoSyncFormResults;
    this.autoSyncFiles = autoSync.autoSyncFiles;
    if (this.window.location.href.split('/').indexOf('cordova-hot-code-push-plugin') !== -1) {
      this.contentVersion = this.window.location.href.split('/')[this.window.location.href.split('/').indexOf('cordova-hot-code-push-plugin') + 1];
    }
  }

  ngOnDestroy() {
    this.window.removeEventListener('online', this.onlineListener);
    this.window.removeEventListener('offline', this.offlineListener);
  }

  // Persist immediately so the device-local pref takes effect without a re-login.
  async toggleAutoSyncFormResults() {
    this.autoSyncFormResults = !this.autoSyncFormResults;
    await this.autoSyncService.setAutoSyncFormResults(this.autoSyncFormResults);
  }

  async toggleAutoSyncFiles() {
    const enabling = !this.autoSyncFiles;
    if (enabling) {
      const confirmed = confirm(_TRANSLATE('Warning: files are permanently removed from this device after they upload successfully. Enable automatic file sync?'));
      if (!confirmed) {
        return;
      }
    }
    this.autoSyncFiles = enabling;
    await this.autoSyncService.setAutoSyncFiles(this.autoSyncFiles);
  }

  /**
   * The users this page counts and syncs: only the current user in improved (per-user) mode,
   * everyone on legacy shared-device groups.
   */
  private async getScopedUsernames(): Promise<string[]> {
    if (this.isTwoWay) {
      const current = this.userService.getCurrentUser();
      return current ? [current] : [];
    }
    return await this.userService.getUsernames();
  }

  async getUploadProgress() {
    const usernames = await this.getScopedUsernames();
    this.allUsersSyncData = await Promise.all(usernames.map(async username => {
      return await this.calculateUsersUploadProgress(username);
    }));
    this.docsNotUploaded = this.allUsersSyncData.reduce((acc, val) => acc + val.docsNotUploaded, 0);
    this.docsUploaded = this.allUsersSyncData.reduce((acc, val) => acc + val.docsUploaded, 0);
    this.syncPercentageComplete =
      ((this.docsUploaded / (this.docsNotUploaded + this.docsUploaded)) * 100) || 0;
    if (this.isTwoWay) {
      const counts = await Promise.all(usernames.map(async username => {
        const userDb = await this.userService.getUserDatabase(username);
        return userDb ? countDownloaded(userDb.db).catch(() => 0) : 0;
      }));
      this.docsDownloaded = counts.reduce((acc, n) => acc + n, 0);
    }
  }
  async calculateUsersUploadProgress(username) {
    const uploadQueueResults = await this.syncingService.getUploadQueue(username);
    const docsNotUploaded = uploadQueueResults ? uploadQueueResults.length : 0;
    // const docsUploaded = await this.syncingService.getNumberOfFormsLockedAndUploaded(username);
    const docRowsUploaded = username ? await this.syncingService.getDocsUploaded(username) : await this.syncingService.getDocsUploaded();
    const docsUploaded = docRowsUploaded.length || 0;

    const syncPercentageComplete =
      ((docsUploaded / (docsNotUploaded + docsUploaded)) * 100) || 0;
    return {
      username,
      docsNotUploaded,
      docsUploaded,
      syncPercentageComplete,
      uploadQueueResults
    };
  }
  async getRemoteHost() {
    const appConfig = await this.appConfigService.getAppConfig();
    return appConfig.uploadUrl;
  }
  async sync() {
    return this.runSyncAll();
  }

  /**
   * "Re-download all records" (improved mode): forces a full pull for the current user.
   * Non-destructive, records merge by revision and unsynced edits still push first.
   */
  async reDownloadAll() {
    if (this.isSyncing) { return; }
    // Downloading requires an approved (trusted) device. An untrusted user's sync falls back to the
    // upload-only path and would otherwise report a misleading "Sync Successful" with 0 downloaded,
    // so we stop here with a plain explanation instead of pretending a re-download happened.
    const currentUser = this.userService.getCurrentUser();
    const token = currentUser ? await this.improvedCredentialService.ensureCredential(currentUser) : null;
    if (!token) {
      alert(_TRANSLATE("Your device isn't approved for two-way sync yet. Your records are still uploading; you'll be able to download once an admin approves you."));
      return;
    }
    const confirmed = confirm(_TRANSLATE('Re-download all your records from the server? This does not delete anything on this device.'));
    if (!confirmed) { return; }
    await this.runSyncAll(SyncDirection.pull);
  }

  private async runSyncAll(fullSync?: SyncDirection) {
    this.isSyncSuccesful = undefined;
    this.syncFailureMessage = null;
    this.isSyncing = true;
    this.syncComplete = false;
    this.failedFiles = [];
    this.showFailedFiles = false;
    const usernames = await this.getScopedUsernames();

    // Media sync runs Cordova file-plugin callbacks OUTSIDE Angular's zone, so progress
    // emissions (and the final state below) must be marshalled back in via zone.run or
    // the view never repaints — the banner would appear stuck on "Syncing…".
    this.syncMediaService.syncMessage$.subscribe({
      next: (progress) => {
        this.zone.run(() => {
          this.uploadProgress = progress;
          // Files-remaining events carry no upload %, so only move the bar when present.
          if (typeof progress.progress !== 'undefined' && progress.progress !== null) {
            this.progress = progress.progress;
          }
          if (progress.message) {
            this.statusMessage = progress.message;
          }
          // Live pending-file count as the queue drains; clamp so it never shows negative.
          if (typeof progress.filesRemaining === 'number') {
            this.pendingFiles = Math.max(0, progress.filesRemaining);
          }
          if (Array.isArray(progress.failed)) {
            this.failedFiles = progress.failed;
          }
        });
      }
    });
    try {
      for (const username of usernames) {
        try {
          const result = await this.syncingService.sync(username, undefined, fullSync);
          if (result) {
            // A refused or failed sync also returns a truthy result, so judge it by syncOutcomeOf.
            const outcome = syncOutcomeOf(result);
            this.isSyncSuccesful = outcome.ok;
            if (!outcome.ok && outcome.message) { this.syncFailureMessage = outcome.message; }
            await this.getUploadProgress();
          }
        } catch (error) {
          console.error(error);
          this.isSyncSuccesful = false;
          this.syncFailureMessage = (error && (error.message || error.error)) ? String(error.message || error.error) : null;
          await this.getUploadProgress();
        }
      }

      // Media sync runs on APK and PWA alike. Files still queued, or an unreadable queue,
      // must not paint "Sync Successful".
      let mediaOk = true
      try {
        await this.syncMediaService.sync()
        console.log('Media Sync Completed')
      } catch (e) {
        console.log(e)
        mediaOk = false
      }
      try {
        this.pendingFiles = Math.max(0, await this.syncMediaService.countPendingMediaFiles());
        if (this.pendingFiles > 0) { mediaOk = false }
      } catch (e) {
        console.log(e)
        this.pendingFiles = null
        mediaOk = false
      }
      if (!mediaOk && this.isSyncSuccesful !== false) {
        this.isSyncSuccesful = false
        this.syncFailureMessage = _TRANSLATE('ERROR: Upload failed')
      }
    } finally {
      // May resume outside Angular's zone (after the Cordova media sync), so force the
      // final banner state (success/error + done) to repaint.
      this.zone.run(() => {
        this.syncComplete = true;
        this.isSyncing = false;
      });
    }
  }
}


