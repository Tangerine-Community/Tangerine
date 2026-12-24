import { SyncCouchdbService } from './sync/sync-couchdb.service';
import { LockBoxService } from './shared/_services/lock-box.service';
import { ClassFormService } from './class/_services/class-form.service';
import { DashboardService } from './class/_services/dashboard.service';
import { TeachApiService } from './class/_services/teach-api.service';
import { CoachApiService } from './shared/_services/coach-api.service';
import { SyncService } from './sync/sync.service';
import { SyncingService, syncFinished$ } from './core/sync-records/_services/syncing.service';
import { MigrationService } from './migration/migration.service';
import { SyncMediaService } from './sync/sync-media.service';
// Improved SP1 (D71 Path B): read the cross-device-login OFFER captured at credential issue/refresh.
import { ImprovedCredentialService } from './sync/improved-credential.service';
import { AutoSyncService } from './shared/_services/auto-sync.service';
import { FormTypesService } from './shared/_services/form-types.service';
import { LanguagesService } from './shared/_services/languages.service';
import { CasesService } from './case/services/cases.service';
import { CaseDefinitionsService } from './case/services/case-definitions.service';
import { TangyFormService } from './tangy-forms/tangy-form.service';
import { TangyFormsInfoService } from './tangy-forms/tangy-forms-info-service';
import { CaseService } from 'src/app/case/services/case.service';
import { VariableService } from './shared/_services/variable.service';
import { UpdateService, VAR_UPDATE_IS_RUNNING } from './shared/_services/update.service';
import { DeviceService } from './device/services/device.service';
import { Component, OnInit, QueryList, ViewChild, HostListener, NgZone } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { MatSidenav } from '@angular/material/sidenav';
import { Router, NavigationEnd, NavigationStart, NavigationCancel, NavigationError } from '@angular/router';
import { cleanHeaderText, headerTextFromEvent, HeaderText } from './shared/header-text';
import { UserService } from './shared/_services/user.service';
import PouchDB from 'pouchdb';
import { TranslateService } from '@ngx-translate/core';
import { _TRANSLATE } from './shared/translation-marker';
import { AppConfig, SyncCompatibilityMode } from './shared/_classes/app-config.class';
import { AppConfigService } from './shared/_services/app-config.service';
import { SearchService } from './shared/_services/search.service';
import { Get } from 'tangy-form/helpers.js'
import { FIRST_SYNC_STATUS } from './device/components/device-sync/device-sync.component';
import { ProcessMonitorService } from './shared/_services/process-monitor.service';
import { ProcessMonitorDialogComponent } from './shared/_components/process-monitor-dialog/process-monitor-dialog.component';
import { MatDialog } from '@angular/material/dialog';
import { ActivityService } from './shared/_services/activity.service';
import { reportsNavMode } from './shared/reports-nav-mode';
import { dateLocale } from './shared/date-locale';
import { Settings } from 'luxon';
import { autoSyncOutcome, AutoSyncOutcome, nextAutoSyncDelayMs, onlineDelayMs, shouldSkipAutoSync } from './sync/auto-sync-schedule';

const sleep = (milliseconds) => new Promise((res) => setTimeout(() => res(true), milliseconds))

@Component({
  standalone: false,
  selector: 'app-root',
  templateUrl: './app.component.html',
  styleUrls: ['./app.component.css']
})
export class AppComponent implements OnInit {

  appConfig:AppConfig
  // True whenever a newer release is available. Drives BOTH the persistent top-bar
  // indicator and the (snoozeable) update prompt — every update behaves this way.
  showUpdateAppLink;
  // Epoch ms until which the update prompt is snoozed (user pressed "Delay 30 mins").
  // The top-bar indicator stays visible even while snoozed.
  updateSnoozedUntil = 0;
  window:any;
  installed = false
  isLoggedIn = false
  isAdmin = false
  kioskModeEnabled = false
  // The open form went fullscreen and the user had not started kiosk mode.
  fullscreenFromForm = false
  freespaceCorrectionOccuring = false;
  updateIsRunning = false;
  languageCode:string
  languageDirection:string
  languagePath:string
  ready = false
  @ViewChild(MatSidenav, {static: true}) sidenav: QueryList<MatSidenav>;
  dialogRef:any

  numberOfClicks = 0 // Counting clicks to escape kiosk mode.
  exitClicks = 5 // If not defined in app-config.json, use this value

  showClassNavBar = false;  // Currently only true if this is a class project - appConfig.homeUrl === 'dashboard'
  // True for any class-enabled group (modules includes 'class'), regardless of homeUrl —
  // so custom-app teach groups also get the teach Reports menu (not the case-details link).
  isClassEnabled = false;

  // Bottom-nav Reports item (replaces Profile). For teach groups (showClassNavBar) it opens a
  // menu mirroring the class-header cog → Reports; the links need the last-selected class context,
  // read on menu-open from VariableService. For regular groups it links to the /case-details report.
  reportUseAttendanceFeature = false;
  reportClassId = '';
  reportCurriculumId = '';
  reportSubtaskId = '';

  username: string;
  // Replaces "Welcome <username>" while set: the app's own text wins over the location default.
  // Both clear at the start of every navigation, so a name never outlives its form, and come back
  // if that navigation is cancelled (Cancel on "exit the form?").
  header = new HeaderText();
  get headerText(): string {
    return this.header.text;
  }
  pendingSyncCount = 0;
  currentUrl = '';
  // Autonomous background sync (configured in Settings). Form responses default on, media off.
  autoSyncFormResults = false;
  autoSyncFiles = false;
  // Live connectivity flag; drives the "no connection" toolbar icon on landing pages.
  isOffline = false;
  // True while a background auto-sync is in flight (guards against overlap; spins the icon).
  autoSyncRunning = false;
  // The one waiting auto-sync timer, and when it fires (epoch ms); null when none waits.
  autoSyncTimer: any = null;
  autoSyncDueAt: number | null = null;
  // Routes where a bottom nav would cover the screen's own controls (form player
  // NEXT/BACK/SUBMIT, auth, update flow), so we hide it there.
  private bottomNavHiddenPrefixes = ['/tangy-forms', '/login', '/register', '/update'];

  constructor(
    private userService: UserService,
    private appConfigService: AppConfigService,
    private http: HttpClient,
    private router: Router,
    private updateService:UpdateService,
    private caseService:CaseService,
    private casesService:CasesService,
    private caseDefinitionsService:CaseDefinitionsService,
    private searchService:SearchService,
    private deviceService: DeviceService,
    private tangyFormsInfoService:TangyFormsInfoService,
    private tangyFormService:TangyFormService,
    private languagesService:LanguagesService,
    private formTypesService:FormTypesService,
    private syncingService:SyncingService,
    private migrationService: MigrationService,
    private improvedCredentialService:ImprovedCredentialService,
    private syncService:SyncService,
    private syncMediaService:SyncMediaService,
    private autoSyncService:AutoSyncService,
    private classFormService:ClassFormService,
    private lockBoxService:LockBoxService,
    private dashboardService:DashboardService,
    private teachApiService:TeachApiService,
    private coachApiService:CoachApiService,
    private variableService:VariableService,
    private syncCouchdbService:SyncCouchdbService,
    private processMonitorService:ProcessMonitorService,
    private activityService:ActivityService,
    public dialog: MatDialog,
    private translate: TranslateService,
    private zone: NgZone
  ) {
    this.window = window;
    this.window.PouchDB = PouchDB
    this.window.T = {
      form: {
        Get: Get
      },
      router,
      http,
      user: userService,
      lockBox: lockBoxService,
      syncing: syncingService,
      syncCouchdbService: syncCouchdbService, 
      sync: syncService,
      appConfig: appConfigService,
      update: updateService,
      search: searchService,
      device: deviceService,
      tangyFormsInfo: tangyFormsInfoService,
      tangyForms: tangyFormService,
      formTypes: formTypesService,
      case: caseService,
      cases: casesService,
      caseDefinition: caseDefinitionsService,
      languages: languagesService,
      variable: variableService,
      classForm: classFormService,
      classDashboard: dashboardService,
      teach: this.teachApiService,
      // The coach facade. Present on every device, and inert unless a group's content
      // actually calls it -- the module is gated by `coachProperties` in the group's
      // app-config, not by what hangs off T.
      coach: this.coachApiService,
      activityService: activityService,
      translate: window['t'],
      dateLocale: () => dateLocale(document.documentElement.lang),
      SetHeaderText: (text) => this.zone.run(() => this.header.app = cleanHeaderText(text))
    }
    // Capture phase: tangy-location's events do not bubble.
    const onLocation = event => {
      const text = headerTextFromEvent(event);
      if (text !== null) this.zone.run(() => this.header.location = text);
    };
    document.addEventListener('change', onLocation, true);
    document.addEventListener('location-list-loaded', onLocation, true);
  }

  @HostListener("click")
  clicked() {
    this.exitClicks = this.appConfig.exitClicks ? this.appConfig.exitClicks : this.exitClicks
    if (this.appConfig.kioskMode && this.kioskModeEnabled) {
      this.numberOfClicks++
      console.log("click! " + this.numberOfClicks)
      if (this.numberOfClicks === 1) {
        setTimeout( () => {
          console.log('Resetting this.numberOfClicks.');
          this.numberOfClicks = 0
        }, 2000);
      }
      if (this.numberOfClicks > (this.exitClicks - 1)) {
        this.numberOfClicks = 0
        this.window.document.body.dispatchEvent(new CustomEvent('exit-fullscreen', { bubbles: true }))
      }
    }
  }
  
  async ngOnInit() {
    this.processMonitorService.change.subscribe((isDone) => {
      if (this.processMonitorService.processes.length === 0) {
        this.dialog.closeAll()
      } else {
        this.dialog.closeAll()
        this.dialogRef = this.dialog.open(ProcessMonitorDialogComponent, {
          data: {
            messages: this.processMonitorService.processes.map(process => process.description).reverse()
          },
          disableClose: true
        })
      }
    })
    let appStartProcess = this.processMonitorService.start('init', "App starting...")
    // Zombie PWA escape: if our own release dir was deleted (network 404), redirect to the
    // group root so the updater forwards us to the live release. Returns early so boot stops.
    if (await this.escapeIfReleaseDeleted()) {
      return;
    }
    this.window.isPreviewContext = window.location.hostname === 'localhost'
      ? true
      : false
    this.installed = await this.variableService.get('installed') && await this.variableService.get('languageCode')
      ? true
      : false;
    // Detect if this is the first time the app has loaded.
    this.languageCode = await this.variableService.get('languageCode')
      ? await this.variableService.get('languageCode')
      : 'en';
    this.languageDirection = await this.variableService.get('languageDirection')
      ? await this.variableService.get('languageDirection')
      : 'ltr';

    this.freespaceCorrectionOccuring = false;

    // Clients upgraded from < 3.2.0 will have a languageCode of LEGACY and their translation file named without a languageCode.
    this.languagePath = this.languageCode === 'LEGACY' ? 'translation' : `translation.${this.languageCode}`
    // Set up ngx-translate.
    this.translate.setDefaultLang(this.languagePath);
    this.translate.use(this.languagePath);
    // Set required config for use of <t-lang> Web Component.
    this.window.document.documentElement.lang = this.languageCode;
    Settings.defaultLocale = dateLocale(this.languageCode);
    this.window.document.documentElement.dir = this.languageDirection;
    this.window.document.body.dispatchEvent(new CustomEvent('lang-change'));
    // Make database services available to eval'd code.
    this.window.userService = this.userService

    // A verified call from a newer Tangerine app: answer it and stop, without the normal start.
    const migrationSession = await this.migrationService.getSession();
    if (migrationSession && !this.installed) {
      await this.migrationService.cancel('not installed');
      return;
    }

    // Installation check.
    if (!this.installed) {
      await this.install();
    }
    if (!migrationSession) {
      await this.checkPermissions();
    }
    // Initialize services.
    await this.deviceService.initialize()
    await this.userService.initialize();
    await this.activityService.initialize()

    // Get globally exposed config.
    this.appConfig = await this.appConfigService.getAppConfig();
    this.window.appConfig = this.appConfig;
    if (migrationSession) {
      await this.migrationService.answer(migrationSession, this.appConfig);
      return;
    }
    this.window.device = await this.deviceService.getDevice();
    this.window.translation = await this.http.get(`./assets/${this.languagePath}.json`).toPromise();

    // Use experimental mode in Tangy Form that only captures the properties of inputs that have changed from their original state in the form.
    if (this.appConfig.saveLessFormData) {
      window['useShrinker'] = true
    }

    // Redirect code for upgrading from a version prior to v3.8.0 when VAR_UPDATE_IS_RUNNING variable was not set before upgrading.
    if (!await this.appConfigService.syncProtocol2Enabled() && await this.updateService.sp1_updateRequired()) {
      this.router.navigate(['/update']);
    }

    // Set up log in status.
    this.isLoggedIn = this.userService.isLoggedIn();
    this.username = this.isLoggedIn ? this.userService.getCurrentUser() : '';
    this.userService.userLoggedIn$.subscribe((isLoggedIn) => {
      const wasLoggedIn = this.isLoggedIn;
      this.isLoggedIn = true;
      // A rename fires this while logged in; only a real login syncs at once.
      if (!wasLoggedIn) {
        const user = this.userService.getCurrentUser();
        (user ? this.syncingService.resetSetAsideTries(user) : Promise.resolve())
          .catch(error => console.log('Resetting set-aside tries failed: ' + error))
          .then(() => this.runAutoSync());
      }
      this.username = this.userService.getCurrentUser();
      this.updatePendingSyncCount();
      if (window['username'] === 'admin') {
        this.isAdmin = true;
      }
      // D67a — right after a login, reconcile whether the admin reset this user's central password.
      this.checkForcedPasswordChange();
      // The eval log needs the user's database, which exists only now; idempotent
      // (see startEvalLog), so a no-op when already running.
      this.teachApiService.startEvalLog().catch(() => {});
    });
    this.userService.userLoggedOut$.subscribe((isLoggedIn) => {
      this.isLoggedIn = false;
      this.cancelAutoSync();
      this.isAdmin = false;
      this.username = '';
      // Release the previous user's change feed so the next login attaches to its own DB.
      this.teachApiService.stopEvalLog();
    });
    // Track route changes to decide where the bottom nav is shown and which item is active.
    this.currentUrl = this.router.url;
    this.updatePendingSyncCount();
    this.router.events.subscribe(event => {
      if (event instanceof NavigationStart) {
        this.header.navigationStarted();
      }
      if (event instanceof NavigationCancel || event instanceof NavigationError) {
        this.header.navigationCancelled();
      }
      if (event instanceof NavigationEnd) {
        this.header.navigationEnded();
        const wasInForm = this.currentUrl.startsWith('/tangy-forms');
        this.onRouteChanged(event.urlAfterRedirects);
        // D67a — the user just LEFT a form (i.e. saved/exited the current result). This is the safe
        // moment to surface a pending forced password change without interrupting data entry.
        if (wasInForm && !this.isInForm()) {
          this.checkForcedPasswordChange();
        }
        // Refresh the pending-sync badge when landing back on home/sync screens.
        if (this.currentUrl === '/' || this.currentUrl.startsWith('/forms-list') ||
            this.currentUrl.startsWith('/sync-records')) {
          this.updatePendingSyncCount();
          // Also re-check for a new release so the indicator surfaces promptly
          // (e.g. when the user leaves a form back to home).
          this.isAppUpdateAvailable();
          // Pick up any auto-sync toggle changes made on the Settings screen.
          this.loadAutoSyncSettings();
        }
      }
    });

    // Daily login: back from the background (the WebView fires visibilitychange on Cordova resume too).
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') {
        this.checkDailyLogin();
        if (this.autoSyncDueAt !== null && Date.now() >= this.autoSyncDueAt) { this.runAutoSync(); }
      }
    });

    // Keep GPS chip warm.
    if (!this.appConfig.disableGpsWarming) {
      setInterval(this.getGeolocationPosition, 5000);
    }
    if (this.appConfig.syncProtocol !== '2') {
      this.checkStorageUsage();
      setInterval(this.checkStorageUsage.bind(this), 60 * 1000);
    }
    if (this.appConfig.homeUrl === 'dashboard' || this.appConfig.homeUrl === 'attendance-dashboard') {
      this.showClassNavBar = true;
    }
    this.isClassEnabled = (((this.appConfig as any).modules) || []).includes('class');
    this.reportUseAttendanceFeature = this.appConfig.teachProperties?.useAttendanceFeature || false;
    // Detect new releases (PWA + APK): wire APK event detection, check on startup, then
    // poll so a release made while the app is open surfaces the indicator + update prompt.
    this.setUpApkUpdateDetection();
    this.isAppUpdateAvailable();
    setInterval(this.isAppUpdateAvailable.bind(this), 30 * 60 * 1000);

    // Autonomous background sync on a spread-out timer (see auto-sync-schedule.ts). Coming back
    // online syncs after a random 0–4 min, never sooner than the waiting sync.
    this.isOffline = !navigator.onLine;
    this.window.addEventListener('online', () => this.zone.run(() => {
      this.isOffline = false;
      if (this.isLoggedIn) {
        this.scheduleAutoSync(onlineDelayMs(this.autoSyncDueAt === null ? null : this.autoSyncDueAt - Date.now()));
      }
    }));
    this.window.addEventListener('offline', () => this.zone.run(() => { this.isOffline = true; }));
    // A sync from another caller (Sync page, login) that ends 'ok' restarts the normal delay.
    syncFinished$.subscribe(result => {
      if (this.isLoggedIn && !this.autoSyncRunning && autoSyncOutcome(result) === 'ok') {
        this.scheduleAutoSync(nextAutoSyncDelayMs('ok'));
      }
    });
    await this.loadAutoSyncSettings();
    if (this.isLoggedIn && this.autoSyncTimer === null) { this.scheduleAutoSync(nextAutoSyncDelayMs('ok')); }

    // D67a — poll for an admin-triggered central password reset, on the same 30-minute cadence.
    this.checkForcedPasswordChange();
    setInterval(this.checkForcedPasswordChange.bind(this), 30 * 60 * 1000);

    this.ready = true;

    // Signal to group custom-app content that window.T.teach is ready to use.
    this.teachApiService.announceReady();

    // Warn if device has not been properly synced on first try.
    if (await this.variableService.get('FIRST_SYNC_STATUS') === FIRST_SYNC_STATUS.IN_PROGRESS) {
      alert("Warning: This device has not successfully completed the first sync. Please connect to the Internet and log in as Device Admin to try again.")
    }
    // Navigate to update page if an update is running.
    if (await this.variableService.get(VAR_UPDATE_IS_RUNNING)) {
      this.router.navigate(['/update']);
    }
    this.processMonitorService.stop(appStartProcess.id)
    this.window.document.documentElement.addEventListener('enter-fullscreen', _ => this.onEnterFullscreen())
    this.window.document.documentElement.addEventListener('exit-fullscreen', _ => this.onExitFullscreen())
  }

  async install() {
    try {
      const config =<any> await this.http.get('./assets/app-config.json').toPromise()
      await this.updateService.install()
      await this.variableService.set('languageCode', config.languageCode ? config.languageCode : 'en')
      await this.variableService.set('languageDirection', config.languageDirection ? config.languageDirection : 'ltr')
      await this.variableService.set('installed', 'true')
      let encryptionType:string = window['cryptoPouchRunning'] ? 'cryptoPouch' : window['sqlCipherRunning'] ? 'sqlCipher': 'un-encryptedPouchDb'
      await this.variableService.set('encryptionType', encryptionType)
    } catch (e) {
      console.log('Error detected in install:')
      console.log(e)
    }
    // PWA's will have a hash; APK's won't.
    window.location.href = window.location.hash ? window.location.href.replace(window.location.hash, 'index.html') : 'file:///android_asset/www/shell/index.html'
  }

  async checkPermissions() {
    if (this.window.isCordovaApp && window['cordova']['plugins']) {
      const permissions = window['cordova']['plugins']['permissions'];
      if (typeof permissions !== 'undefined') {
        const list = [
          permissions.ACCESS_COARSE_LOCATION,
          permissions.ACCESS_FINE_LOCATION,
          permissions.CAMERA,
          permissions.RECORD_AUDIO,
          permissions.MODIFY_AUDIO_SETTINGS,
          permissions.READ_EXTERNAL_STORAGE,
          permissions.WRITE_EXTERNAL_STORAGE,
          permissions.WAKE_LOCK
        ];

        window['cordova']['plugins']['permissions'].hasPermission(list, success, error);
        function error() {
          console.warn('Camera or Storage permission is not turned on');
        }
        function success( status ) {
          if ( !status.hasPermission ) {
            permissions.requestPermissions(
              list,
              function(statusRequest) {
                if ( !statusRequest.hasPermission ) {
                  error();
                }
              },
              error);
          }
        }
      }
    }
  }

  async checkStorageUsage() {
    const storageEstimate = await navigator.storage.estimate()
    const availableFreeSpace = storageEstimate.quota - storageEstimate.usage
    const minimumFreeSpace = this.appConfig.minimumFreeSpace
      ? this.appConfig.minimumFreeSpace
      : 50*1000*1000
    if (availableFreeSpace < minimumFreeSpace && this.freespaceCorrectionOccuring === false) {
      const batchSize = this.appConfig.usageCleanupBatchSize
        ? this.appConfig.usageCleanupBatchSize
        : 10
      this.freespaceCorrectionOccuring = true
      await this.correctFreeSpace(minimumFreeSpace, batchSize)
      this.freespaceCorrectionOccuring = false
    }
  }

  async correctFreeSpace(minimumFreeSpace, batchSize) {
    console.log('Making freespace...')
    let storageEstimate = await navigator.storage.estimate()
    let availableFreeSpace = storageEstimate.quota - storageEstimate.usage
    while(availableFreeSpace < minimumFreeSpace) {
      const DB = await this.userService.getUserDatabase(this.userService.getCurrentUser())
      const results = await DB.query('tangy-form/responseByUploadDatetime', {
        descending: false,
        limit: batchSize,
        include_docs: true
      });
      for(let row of results.rows) {
        await DB.remove(row.doc)
      }
      await DB.compact()
      // Sleep so we give time for IndexedDB to adjust itself and also not to overload the main task a user might
      // be trying to complete.
      await sleep(60*1000)
      // Get a new estimate.
      storageEstimate = await navigator.storage.estimate()
      availableFreeSpace = storageEstimate.quota - storageEstimate.usage
    }
    console.log('Finished making freespace...')
  }

  logout() {
    this.userService.logout();
    this.router.navigate(['login']);
  }

  // Profile is the doc-editable user profile when enabled, otherwise fall back to Settings.
  get profileRoute(): string {
    return (this.appConfig && this.appConfig.hideProfile) ? '/settings' : '/manage-user-profile';
  }

  // Refresh the last-selected class context (owned by TeachApiService) so the bottom-nav
  // Reports menu links target the class/subject the teacher was last working in.
  async loadReportContext() {
    const ctx = await this.teachApiService.getContext();
    this.reportClassId = ctx.classId;
    this.reportCurriculumId = ctx.curriculumId;
    this.reportSubtaskId = ctx.subtaskId;
  }

  /**
   * Bottom-nav override hook: a custom app can register `window.T.navOverrides = { <key>: () => {…} }`
   * to replace a bottom-nav button's default action; with none registered the core default runs.
   */
  hasNavOverride(key: string): boolean {
    const o = this.window && this.window.T && this.window.T.navOverrides;
    return !!(o && typeof o[key] === 'function');
  }
  get reportsNav() {
    return reportsNavMode(this.isClassEnabled, this.hasNavOverride('reports'));
  }
  runNavOverride(key: string): void {
    try { this.window.T.navOverrides[key](); } catch (e) { /* custom handler error — swallow */ }
  }

  /** A form went fullscreen: hide the app's bars. */
  onEnterFullscreen() {
    if (!this.kioskModeEnabled) { this.fullscreenFromForm = true; }
    this.kioskModeEnabled = true;
  }

  /** Fullscreen or kiosk mode was left: show the app's bars. */
  onExitFullscreen() {
    this.fullscreenFromForm = false;
    this.kioskModeEnabled = false;
  }

  /** The Home / Sync / Reports bar: logged in, not in kiosk mode, and not on a page that hides it. */
  get showBottomNav(): boolean {
    const hidden = this.bottomNavHiddenPrefixes.some(prefix => this.currentUrl.startsWith(prefix));
    return this.isLoggedIn && !this.kioskModeEnabled && !hidden;
  }

  // Count of form responses waiting to be uploaded, shown as a badge on the Sync nav item.
  async updatePendingSyncCount() {
    if (!this.isLoggedIn) {
      this.pendingSyncCount = 0;
      return;
    }
    try {
      const username = this.username || this.userService.getCurrentUser();
      const queue = await this.syncingService.getUploadQueue(username);
      this.pendingSyncCount = Array.isArray(queue) ? queue.length : 0;
    } catch (e) {
      // Sync Protocol 2 / mid-init states can throw; just hide the badge rather than break nav.
      this.pendingSyncCount = 0;
    }
  }

  async loadAutoSyncSettings() {
    try {
      const settings = await this.autoSyncService.getSettings();
      this.autoSyncFormResults = settings.autoSyncFormResults;
      this.autoSyncFiles = settings.autoSyncFiles;
    } catch (e) {
      // Pre-login / mid-init can throw; just leave the flags as-is.
    }
  }

  /**
   * Replaces the waiting auto-sync timer with one that fires after `delayMs`.
   * @param delayMs milliseconds until the next auto sync
   */
  scheduleAutoSync(delayMs: number) {
    clearTimeout(this.autoSyncTimer);
    this.autoSyncDueAt = Date.now() + delayMs;
    this.autoSyncTimer = setTimeout(() => this.zone.run(() => this.runAutoSync()), delayMs);
  }

  /** Stops the waiting auto-sync timer. */
  cancelAutoSync() {
    clearTimeout(this.autoSyncTimer);
    this.autoSyncTimer = null;
    this.autoSyncDueAt = null;
  }

  // Silent background sync: runs when the user opted in, is online, logged in and not in a form.
  // Every run, skipped or not, schedules the next one. Errors are logged; a manual sync on the
  // Sync page still shows them.
  async runAutoSync() {
    if (this.autoSyncRunning) return;
    let outcome: AutoSyncOutcome = 'other';
    try {
      outcome = await this.autoSyncOnce();
    } finally {
      if (this.isLoggedIn) { this.scheduleAutoSync(nextAutoSyncDelayMs(outcome)); } else { this.cancelAutoSync(); }
    }
  }

  /**
   * One auto-sync pass for the signed-in user(s).
   * @returns the outcome that decides the next delay
   */
  private async autoSyncOnce(): Promise<AutoSyncOutcome> {
    // Re-read the toggles every tick: Settings writes VariableService, not the fields
    // seeded at ngOnInit, so a toggle flipped mid-session would otherwise never apply.
    await this.loadAutoSyncSettings();
    if (!this.autoSyncFormResults && !this.autoSyncFiles) return 'other';
    if (!this.isLoggedIn || this.updateIsRunning) return 'other';
    if (!navigator.onLine) { this.isOffline = true; return 'other'; }
    if (this.isInForm()) return 'other';
    this.autoSyncRunning = true;
    let outcome: AutoSyncOutcome = 'ok';
    try {
      if (this.autoSyncFormResults) {
        if (this.appConfig.syncProtocol === '2') {
          await this.syncService.sync(false, null, false);
        } else {
          // Sync is per-user (own credential and scope): auto-sync only the current user,
          // never other accounts' DBs. Legacy shared-device groups keep syncing every account.
          const improved = this.appConfig.syncCompatibilityMode === SyncCompatibilityMode.Improved;
          const usernames = improved
            ? [this.userService.getCurrentUser()].filter(Boolean)
            : await this.userService.getUsernames();
          for (const username of usernames) {
            if (improved && await this.idleUntrusted(username)) { continue; }
            const result = await this.syncingService.sync(username);
            const userOutcome = autoSyncOutcome(result);
            if (userOutcome !== 'ok') { outcome = userOutcome; }
          }
        }
      }
      if (this.autoSyncFiles && this.window['isCordovaApp']) {
        await this.syncMediaService.sync();
      }
      await this.updatePendingSyncCount();
    } catch (e) {
      console.log('Auto-sync error: ' + JSON.stringify(e && e.message ? e.message : e));
      outcome = autoSyncOutcome(e);
    } finally {
      this.autoSyncRunning = false;
    }
    return outcome;
  }

  /**
   * True when this user's device is not trusted and has nothing to upload.
   * A queue that cannot be read counts as pending.
   * @param username the user to check
   */
  private async idleUntrusted(username: string): Promise<boolean> {
    const trusted = await this.improvedCredentialService.isDownloadConfirmed(username);
    const pending = await this.syncingService.getUploadQueue(username).then(queue => queue.length, () => null);
    return shouldSkipAutoSync(trusted, pending);
  }

  // Polls the server account status for an admin password reset; when a change is required,
  // syncs the user's data then routes to /account-signin. Never interrupts an in-progress form,
  // and the requirement is persisted locally so a later offline login is still redirected.
  private forcedChangeInProgress = false;
  async checkForcedPasswordChange() {
    try {
      if (this.appConfig.syncCompatibilityMode !== SyncCompatibilityMode.Improved) return;
      if (this.forcedChangeInProgress || !this.isLoggedIn || this.isInForm()) return;
      const username = this.userService.getCurrentUser();
      if (!username) return;
      // Online: refresh the persisted flag from the server (best-effort; offline leaves it as-is).
      if (navigator.onLine) {
        const status = await this.improvedCredentialService.getAccountStatus(username);
        if (status && status.exists && status.mustChangePassword) {
          await this.improvedCredentialService.setForcedPasswordChange(username);
        }
      }
      if (!(await this.improvedCredentialService.isForcedPasswordChange(username))) return;
      // Re-check the form guard right before acting (the await above may have changed the route).
      if (this.isInForm()) return;
      this.forcedChangeInProgress = true;
      // Drain the user's data BEFORE the forced logout so nothing is lost. Best-effort — a failed
      // sync (e.g. offline) must not strand the user; the redirect still proceeds.
      // A failure is shown (a sync can also RESOLVE with a pushError), then the redirect still runs.
      let drained = false;
      try {
        const result: any = await this.syncingService.sync(username);
        drained = !(result && result.pushError);
      } catch (e) { console.warn('Forced-change pre-sync: ' + e); }
      if (!drained) { alert(_TRANSLATE('Sync unsuccessful, please retry.')); }
      // /account-signin's ngOnInit forces the logout; pass the username so the screen prefills it and
      // shows the "administrator requires a new password" message.
      this.zone.run(() => this.router.navigate(['/account-signin'], { queryParams: { username, forced: '1' } }));
    } catch (e) {
      console.log('checkForcedPasswordChange error: ' + e);
    } finally {
      this.forcedChangeInProgress = false;
    }
  }

  isHomeActive(): boolean {
    return this.currentUrl === '/' || this.currentUrl.startsWith('/home') || this.currentUrl.startsWith('/forms-list');
  }

  isNavActive(...prefixes: string[]): boolean {
    return prefixes.some(prefix => this.currentUrl.startsWith(prefix));
  }

  // The release UUID this app is currently running, taken from the PWA URL path
  // (/releases/<channel>/pwas/<group>/<uuid>/app/...). Falls back to the value the
  // updater-app stored on the last successful update.
  getCurrentReleaseUuid(): string {
    try {
      const match = this.window.location.pathname.match(/\/([^/]+)\/app\//);
      if (match && match[1]) {
        return match[1];
      }
    } catch (e) {
    }
    return localStorage.getItem('release-uuid') || '';
  }

  // Detects a zombie PWA release by probing our own app shell with a cache-buster; only a real
  // server 404 redirects to the group root. PWA-only; network errors (offline) mean "not a zombie".
  async escapeIfReleaseDeleted(): Promise<boolean> {
    try {
      if (this.window.isCordovaApp || this.window.location.hostname === 'localhost') {
        return false;
      }
      if (!this.getCurrentReleaseUuid()) {
        return false;
      }
      const shellUrl = this.window.location.href
        .replace(this.window.location.hash, '')
        .split('?')[0] + '?_zombiecheck=' + Date.now();
      const resp = await fetch(shellUrl, { cache: 'no-store' });
      if (resp.status === 404) {
        const groupRoot = this.window.location.href.replace(/\/[^/]+\/app\/.*$/, '/');
        if (groupRoot && groupRoot !== this.window.location.href) {
          this.window.location.href = groupRoot;
          return true;
        }
      }
    } catch (e) {
      // Offline or fetch blocked — keep running the cached build.
    }
    return false;
  }

  // The latest released UUID for this group/channel (PWA), from release-uuid.txt.
  async getRemoteReleaseUuid(): Promise<string> {
    try {
      const response = await this.http.get('../../release-uuid.txt', { responseType: 'text' }).toPromise();
      return `${response}`.replace(/\n|\r/g, '');
    } catch (e) {
    }
    return '';
  }

  // True while the user is filling out a form — we never block them mid-form.
  isInForm(): boolean {
    return this.currentUrl.startsWith('/tangy-forms');
  }

  /**
   * Daily login: the first use of a new calendar day asks for the password again. Runs when the app
   * comes back from the background and when she leaves a form (app start is `UserService.initialize`).
   * Never while she is entering data: a Tangerine form, a Teach class form, a case event form, or her profile.
   * ponytail: data-entry routes listed here; widen `isInForm` itself if auto-sync should honour them too.
   */
  async checkDailyLogin() {
    if (!this.isLoggedIn || this.isEnteringData()) return;
    if (!this.userService.isSessionFromAnotherDay()) return;
    // The same logout as the Logout button, so nothing of the session stays behind.
    await this.userService.logout();
    this.zone.run(() => this.router.navigate(['/login']));
  }

  isEnteringData(): boolean {
    return this.isInForm() || /^\/(class-form|class-forms-player|case\/event\/form\/|manage-user-profile)/.test(this.currentUrl);
  }

  /** Track the route. Leaving a form ends the fullscreen it started and asks a deferred daily login. */
  onRouteChanged(url: string) {
    const wasEnteringData = this.isEnteringData();
    this.currentUrl = url;
    if (wasEnteringData && !this.isEnteringData()) {
      if (this.fullscreenFromForm) { this.onExitFullscreen(); }
      this.checkDailyLogin();
    }
  }

  // Whether to show the update prompt right now: an update is available, we're not
  // already updating, the user isn't mid-form, and they haven't snoozed. The top-bar
  // indicator (showUpdateAppLink) stays visible regardless of the snooze.
  get showUpdatePrompt(): boolean {
    return !!this.showUpdateAppLink
      && !this.updateIsRunning
      && !this.isInForm()
      && !this.isUpdating()
      && Date.now() >= this.updateSnoozedUntil;
  }

  // True while the DB-migration update screen is showing (route-based); no update offer then,
  // since re-triggering mid-update pops the "recommend syncing" confirm.
  isUpdating(): boolean {
    return this.currentUrl.startsWith('/update');
  }

  // Snooze the prompt for 30 minutes; the indicator stays lit. Re-evaluate after.
  delayUpdate() {
    this.updateSnoozedUntil = Date.now() + 30 * 60 * 1000;
    setTimeout(() => this.isAppUpdateAvailable(), 30 * 60 * 1000);
  }

  // One-time wiring for APK (cordova) update detection: the hot-code-push plugin fires
  // this event once a newer release has been staged, so we light up the indicator/prompt.
  setUpApkUpdateDetection() {
    if (!this.window.isCordovaApp) {
      return;
    }
    this.window.document.addEventListener('chcp_updateIsReadyToInstall', () => {
      // DOM/cordova callbacks fire outside Angular's zone, so set the flag inside
      // it or the *ngIf for the indicator/prompt never repaints.
      this.zone.run(() => { this.showUpdateAppLink = true; });
    }, false);
  }

  async isAppUpdateAvailable() {
    // The cordova (APK) branch must come before the localhost guard below: the APK WebView
    // serves from https://localhost, so the guard would short-circuit it.
    if (this.window.isCordovaApp) {
      try {
        // chcp auto-download is disabled, so fetchUpdate drives it; on success (error null)
        // the update is staged for install and the indicator lights.
        this.window.chcp.fetchUpdate((error) => {
          if (!error) {
            this.zone.run(() => { this.showUpdateAppLink = true; });
          }
        });
        // Also catch the case where a previous poll already downloaded & staged an
        // update (a subsequent fetchUpdate then reports "nothing new"): query the
        // staged state directly so the indicator stays lit until the user updates.
        if (typeof this.window.chcp.isUpdateAvailableForInstallation === 'function') {
          this.window.chcp.isUpdateAvailableForInstallation((error) => {
            if (!error) {
              this.zone.run(() => { this.showUpdateAppLink = true; });
            }
          });
        }
      } catch (e) {
      }
      return;
    }
    if (this.window.location.hostname === 'localhost') {
      return;
    }
    try {
      const latestUuid = await this.getRemoteReleaseUuid();
      if (!latestUuid) {
        return;
      }
      const currentReleaseUuid = this.getCurrentReleaseUuid();
      // Without a known current UUID we can't compare safely — don't nag the user.
      this.showUpdateAppLink = !!currentReleaseUuid && latestUuid !== currentReleaseUuid;
    } catch (e) {
    }
  }

  async updateApp(skipConfirm = false) {
    if (!skipConfirm && !confirm(_TRANSLATE('Would you like to update? We recommend syncing data before you do.'))) {
      return
    }
    await this.variableService.set(VAR_UPDATE_IS_RUNNING, true)
    if (this.window.isCordovaApp) {
      this.updateIsRunning = true;
      console.log('Running from APK');
      const installationCallback = async (error) => {
        if (error) {
          console.log('Failed to install the update with error code:' + error.code);
          console.log(error.description);
          await this.variableService.set(VAR_UPDATE_IS_RUNNING, false)
          this.updateIsRunning = false;
          const code = error.code
          const description = error.description
          const errorMessage = "Code: " + code + " Description: " + description
          alert(_TRANSLATE('No Update') + ': ' + _TRANSLATE('Unable to check for update. Make sure you are connected to the Internet and try again.') + ' Error: ' + errorMessage);
        } else {
          console.log('APK update downloaded. Reloading for new code...');
          // Log out so post-update behaviour matches the PWA (the APK persists currentUser in
          // localStorage). skipReload=true: we drive the /shell reload below.
          await this.userService.logout(true);
          // VAR_UPDATE_IS_RUNNING stays true on purpose so the next boot routes to /update.
          // Navigate to the app entry index, not location.reload(): the APK uses path routing,
          // so a deep route has no backing file.
          setTimeout(() => {
            const loc = this.window.location;
            const shellIdx = loc.pathname.indexOf('/shell/');
            const shellRoot = shellIdx !== -1 ? loc.pathname.slice(0, shellIdx + 7) : '/shell/';
            loc.href = loc.origin + shellRoot + 'index.html';
          }, 0);
        }
      };
      // The newer release was already fetched/staged by isAppUpdateAvailable()'s
      // chcp.fetchUpdate check (that's what lit the indicator), so install it. If
      // nothing is staged yet, fetch first then install.
      const updateCallback = async (error) => {
        // Code 2 = NOTHING_TO_UPDATE: a detection poll already staged the update, so install it
        // rather than reporting "No Update".
        if (error && error.code !== 2) {
          await this.variableService.set(VAR_UPDATE_IS_RUNNING, false)
          this.updateIsRunning = false;
          const errorMessage = "Code: " + error.code + " Description: " + error.description
          alert(_TRANSLATE('No Update') + ': ' + _TRANSLATE('Unable to check for update. Make sure you are connected to the Internet and try again.') + ' Error: ' + errorMessage);
        } else {
          this.window.chcp.installUpdate(installationCallback);
        }
      };
      this.window.chcp.fetchUpdate(updateCallback);
    } else {
      // Forward to PWA Updater App. Mark the update as running so the indicator/prompt
      // hide immediately (until the page navigates away to the updater).
      this.updateIsRunning = true;
      // Clear the session before navigating, matching the APK path. skipReload=true since
      // we navigate to the group root below.
      await this.userService.logout(true);
      // Navigate to the group root, not a uuid path: strip `/<uuid>/app/<rest>` with a regex,
      // since the old release dir is deleted and the stored uuid may be stale.
      const groupRoot = this.window.location.href
        .replace(this.window.location.hash, '')
        .split('?')[0]
        .replace(/\/[^/]+\/app\/.*$/, '/');
      this.window.location.href = groupRoot;
    }
  }

  getGeolocationPosition() {
    const options = {
      enableHighAccuracy: true
    };
    const queue = JSON.parse(localStorage.getItem('gpsQueue')) ? (JSON.parse(localStorage.getItem('gpsQueue'))) : null;
    navigator.geolocation.getCurrentPosition((position: GeolocationPosition) => {
      // Accuracy is in meters, a lower reading is better
      if (!queue || (typeof queue !== 'undefined' && ((position.timestamp - queue.timestamp) / 1000) >= 30) ||
        queue.accuracy >= position.coords.accuracy) {
        const x = {
          accuracy: position.coords.accuracy,
          altitude: position.coords.altitude,
          altitudeAccuracy: position.coords.altitudeAccuracy,
          heading: position.coords.heading,
          latitude: position.coords.latitude,
          longitude: position.coords.longitude,
          speed: position.coords.speed,
          timestamp: position.timestamp
        };
        localStorage.setItem('gpsQueue', JSON.stringify(x));
      }
    },
      (err) => { },
      options);
  }
}
