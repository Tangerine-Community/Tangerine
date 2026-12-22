export class AppConfig {

  // 
  // Tangerine Flavor
  //

  // homeUrl picks the Tangerine flavor: 'case-management' (Coach) or 'case-home' (Case Management).
  // Tangerine Teach: 'dashboard'
  homeUrl = "case-management"
  // customLoginMarkup Custom Markup to include on the login page
  customLoginMarkup: string
  //
  // i18n configuration.
  //

  languageDirection  = "ltr"
  languageCode = "en"
  useEthiopianCalendar:boolean
  // Format of the date to be displayed in the application. Use Moment's Format standard. https://momentjs.com/docs/#/displaying/format/
  dateFormat = "M/D/YYYY"

  //
  // Sync configuration
  // 

  serverUrl = "http://localhost/"
  syncProtocol = '1'
  groupId:string
  groupName:string
 
  //
  // Sync Protocol 1 configuration.
  //

  uploadToken = "change_this_token"
  uploadUrl = ''
  uploadUnlockedFormReponses = false
  usageCleanupBatchSize
  minimumFreeSpace

  //
  // Improved SP1 (feat/sp1-two-way-sync) configuration — additive, off by default.
  // See docs/sp1-two-way-sync/DESIGN.md.
  //

  // "closed" (QR/code mandatory) or "open" (code-less registration allowed, lands in a
  // quarantined `pending` trust state until an admin activates the user).
  registrationMode: RegistrationMode = RegistrationMode.Closed
  // "1-way" (upload only) or "2-way" (server-filtered bidirectional replication).
  syncLevel: SyncLevel = SyncLevel.OneWay
  // Epoch ms after which code-less registration and generic tokens auto-disable. 0 = never.
  registrationExpiry = 0
  // When true, each user's vault key is also wrapped with a server-held recovery key,
  // enabling non-destructive backend-approved password reset. Mirrors T_RECOVERY_ESCROW.
  recoveryEscrow = true
  // "legacy" (default, shown as "As Is" in Sync Setup) = existing SP1 behavior unchanged:
  // shared upload token still valid, no per-user credential, no push filtering. "improved" =
  // new two-way paths. Mirrors T_SP1_COMPAT_MODE.
  syncCompatibilityMode: SyncCompatibilityMode = SyncCompatibilityMode.Legacy
  // Device credential lifetimes (Improved mode). Devices do NOT use the 1h web-session JWT;
  // they hold a long refresh token and mint a short access token per sync. Mirror of
  // T_DEVICE_ACCESS_TOKEN_EXPIRES_IN / T_DEVICE_REFRESH_TOKEN_EXPIRES_IN.
  deviceAccessTokenExpiresIn = '24h'
  deviceRefreshTokenExpiresIn = '90d'
  // Lock behavior: "drainThenLock" (final push-only drain + one-off admin message before
  // cut-off, no data loss) or "immediate". Mirrors T_LOCK_POLICY.
  lockPolicy: LockPolicy = LockPolicy.DrainThenLock
  // Self-registration must select a location (backend then decides sync). Mirrors
  // T_REGISTRATION_REQUIRES_LOCATION.
  registrationRequiresLocation = true
  // Profile field a typed "claim code" is matched against (e.g. 'personalId'). Empty = only
  // server-generated tokens accepted. Mirrors T_REGISTRATION_CLAIM_FIELD.
  registrationClaimField = ''
  // Unify device username and user profile into one identity. Mirrors
  // T_UNIFY_DEVICE_USER_AND_PROFILE.
  unifyDeviceUserAndProfile = true
  // Mirror of group.config.improvedSync defaults, set by the server at release time.
  // The raw entry-code value is never shipped here. "trusted" sees data at once; "pending" is
  // quarantined until an admin activates.
  defaultTrust: DefaultTrust = DefaultTrust.Trusted
  // "up" (upload only) or "both" (two-way) default direction for reusable-code registrations.
  defaultDirection: DefaultDirection = DefaultDirection.Up
  // true = one generic reusable code for the whole group; false = per-user codes tied to a
  // pre-created profile.
  reusableEntryCode = true

  //
  // Sync Protocol 2 configuration.
  //

  // In a sync batch, control the number of database records read, sent over the network, and written to the database. Tweak this down when using the SqlCipher encryption plugin to avoid database crashes.
  batchSize:number
  // On a Devices first sync. Control in a batch the number of database records read, sent over the network, and written to the database. Tweak this down when using the SqlCipher encryption plugin to avoid database crashes.
  initialBatchSize:number
  // The max number of documents that will get written to disk during a sync. Tweak this down when using the SqlCipher encryption plugin to avoid database crashes.
  writeBatchSize:number
  // The max number of documents that will indexed at a time. Tweak this down when using the SqlCipher encryption plugin to avoid database crashes.
  changesBatchSize:number
  // The number of IDs to read from the database at a time when doing a Comparison Sync.
  compareLimit: number;
  // List of views to skip optimization of after a sync.
  doNotOptimize: Array<string>
  // Prevent database optimization after a sync other than the first sync. This is not recommended, will lead to performance issues when using Devices.
  indexViewsOnlyOnFirstSync:boolean = false
  // Enables support for reducing the number of documents processed in the changed feed when syncing by passing this value to pouchDBOptions used when instantiating a db connection in db.factory.ts. This setting can help sites that experience crashes when syncing or indexing documents. Using this setting *will* slow sync times. (default: 50) 
  changes_batch_size:number
 
  //
  // Account auth configuration.
  //

  listUsernamesOnLoginScreen = true
  securityQuestionText = "What is your year of birth?"
  // Regex used to validate passwords for Device accounts.
  passwordPolicy:string
  // Description of validation for passwords of Device accounts.
  passwordRecipe:string
  // Disregard password functionality.
  noPassword = false
  // Prevent users from logging out and accessing menu. Useful when used in conjunction with a kiosk mode app.
  kioskMode = false
  // How many clicks to exit kioskMode?
  exitClicks:number

  //
  // Profile configuration.
  //

  // centrallyManagedUserProfile and registrationRequiresServerUser are mutually exclusive. If both are set to true, the app will default to using centrallyManagedUserProfile.
  // The user profile is managed by the server and not the Device. This setting is only applicable to Sync Protocol 1.
  centrallyManagedUserProfile = false
  // The user profile is initially managed by the server and can be updated on the client. This setting is only applicable to Sync Protocol 2.
  registrationRequiresServerUser = false
  // Hides the user profile link to edit when on the Device.
  hideProfile = false
  // Hides the about page.
  hideAbout = false
  // When using Sync Protocol 2 and associating a new Device Account with a Device User, setting this to true will show them all Device Users synced
  // down to the Device rather than filtering those Device Users based on the single Device Assignment.
  disableDeviceUserFilteringByAssignment:boolean

  //
  // Encryption configuration.
  //

  // Options are "SqlCipher" or "CryptoPouch". "SqlCipher" is the default but "CryptoPouch" is probably more stable.
  encryptionPlugin:EncryptionPlugin
  // Turns off all app level encryption. App will then report as depending on System (disk) level encryption.
  turnOffAppLevelEncryption:boolean

  //
  // GPS configuration.
  //

  // Don't collect much GPS data and want to save battery? Set this to true to prevent the GPS chip from running constantly.
  disableGpsWarming:boolean

  //
  // Tangerine Case module configuration.
  //

  showQueries:boolean
  showCaseReports:boolean
  // Determines wether or not the Issues tab is shown on the case module's home screen.
  showIssues:boolean
  barcodeSearchMapFunction:string
  // Determines if a "Create Issue" button appears when viewing submitted Event Forms.
  allowCreationOfIssues:boolean
  // Determines if a "Merge Issue" button appears in the Issues Revision page.
  allowMergeOfIssues:boolean
  filterCaseEventScheduleByDeviceAssignedLocation:boolean = false


  //
  // Tangerine Coach configuration.
  //

  columnsOnVisitsTab = []
  categories = []
  
  //
  // Teach configuration properties
  //

  teachProperties = {
    units: [],
    unitDates: [],
    cutoffRange:10,
    attendancePrimaryThreshold: 80,
    attendanceSecondaryThreshold: 70,
    scoringPrimaryThreshold: 70,
    scoringSecondaryThreshold: 60,
    behaviorPrimaryThreshold: 90,
    behaviorSecondaryThreshold: 80,
    useAttendanceFeature: false,
    // Behavior and Scores toggle independently; omitted keys fall back to useAttendanceFeature.
    useBehaviorFeature: false,
    useScoresFeature: false,
    showAttendanceCalendar: false,
    studentRegistrationFields:[],
    editableAttendanceDate: true
  }

  //
  // Custom App configuration
  //

  goHomeAfterFormSubmit = false
  forceCompleteForms = false

  //
  // Backup configuration.
  //

  useCachedDbDumps:boolean
  dbBackupSplitNumberFiles: number;
  
  // Media files configuration
  mediaFileStorageLocation:string = 'file' // Options: 'database' or 'file' (default). If undefined, will save to database.

  //
  // Experimental configuration.
  //

  // Use experimental mode in Tangy Form that only captures the properties of inputs that have changed from their original state in the form.
  saveLessFormData:boolean
  p2pSync = 'false'
  attachHistoryToDocs:boolean = false
  usePouchDbLastSequenceTracking:boolean
  forceNewEventFormConfirmation:boolean = false

  //
  // @TODO Sort these.
  //

  calculateLocalDocsForLocation:boolean;
  
}

export enum EncryptionPlugin {
  SqlCipher = 'SqlCipher',
  CryptoPouch = 'CryptoPouch'
}

// Improved SP1 (feat/sp1-two-way-sync) enums. See docs/sp1-two-way-sync/DESIGN.md.
export enum RegistrationMode {
  Closed = 'closed',
  Open = 'open'
}

export enum SyncLevel {
  OneWay = '1-way',
  TwoWay = '2-way'
}

// S3a: default trust/direction applied to a device that registers with the generic reusable code
// (D46 As-is-equivalent). Mirror of group.config.improvedSync.{defaultTrust,defaultDirection}.
export enum DefaultTrust {
  Trusted = 'trusted',
  Pending = 'pending'
}

export enum DefaultDirection {
  Up = 'up',
  Both = 'both'
}

export enum LockPolicy {
  // Allow one final push-only drain (+ one-off admin message) before full cut-off.
  DrainThenLock = 'drainThenLock',
  // Cut off immediately (compromised/stolen device).
  Immediate = 'immediate'
}

export enum SyncCompatibilityMode {
  // Existing SP1 behavior, byte-for-byte — shared upload token stays valid. Presented in the
  // editor Sync Setup screen as "As Is (keep current behavior)". Current deployments stay
  // here untouched; a server upgrade alone changes nothing.
  Legacy = 'legacy',
  // New two-way paths (per-user credential, scope/direction, escrow). Selecting this from
  // "As Is" triggers force-comply (syncUpgradeRequired) on affected devices.
  Improved = 'improved'
}
