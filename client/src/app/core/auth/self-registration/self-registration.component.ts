/**
 * Self-registration wizard for improved-mode groups: access code, details, password, location, review, finish.
 * The server decides trust from the entry code; legacy groups never route here.
 * Locations are pinned to the primary list (`assets/location-list.json`).
 */
import { Component, ElementRef, OnInit, ViewChild } from '@angular/core'
import { Router } from '@angular/router'
import { AppConfigService } from '../../../shared/_services/app-config.service'
import { UserService } from '../../../shared/_services/user.service'
import { LockBoxService } from '../../../shared/_services/lock-box.service'
import { VariableService } from '../../../shared/_services/variable.service'
import { ImprovedCredentialService } from '../../../sync/improved-credential.service'
import { SyncingService } from '../../sync-records/_services/syncing.service'
// The character rule for a new username lives in shared/ so the wizard checks availability for the
// EXACT name the server will store. Two copies of the rule means this screen probes one name while
// the server writes another, and the username-clash prompt goes quiet exactly when it is needed.
import { sanitizeNewUsername, validateNewUsername, usernameProblemMessage } from '../../../../../../shared/identity/username-rule'
import { suggestAlias } from '../../../../../../shared/identity/username-alias'
import { UserSignup } from '../../../shared/_classes/user-signup.class'
import { LockBoxContents } from '../../../shared/_classes/lock-box-contents.class'
import { AppConfig, RegistrationMode, DefaultDirection } from '../../../shared/_classes/app-config.class'
import { _TRANSLATE } from '../../../shared/translation-marker'
import { noCodeOffered, noCodeOn, codeStepAction, registerDecision } from './registration-gate'
import { passwordMeetsRule } from '../password-rule'

const PRIMARY_LOCATION_LIST_ID = 'location-list'

/**
 * How long START waits for the first pull before going anyway.
 * The next ordinary sync finishes whatever this one did not.
 */
const START_SYNC_WAIT_MS = 20000

interface ScopeEntry {
  // tangy-location value shape: [{ level, value, label }, …] root→selected, any depth.
  path: Array<{ level: string, value: string, label?: string }>
}

@Component({
  standalone: false,
  selector: 'app-self-registration',
  templateUrl: './self-registration.component.html',
  styleUrls: ['./self-registration.component.css']
})
export class SelfRegistrationComponent implements OnInit {

  step = 1

  config: AppConfig
  groupLabel = ''
  registrationOpen = false
  requiresLocation = true
  securityQuestionText = ''
  // The location list's ordered level names (e.g. ['Region','Town','School']) — drives the
  // "what level are you assigned at?" picker.
  levels: Array<string> = []
  // LIVE governance from the server (falls back to the baked app-config.json when offline).
  // `codeRequired` = the group has a configured entry code (the lock is on) ⇒ a valid code is
  // mandatory to register. `effectiveDirection` = the scope direction new entries are stamped with.
  codeRequired = false
  // True once `codeRequired` is the group's answer (live, or the baked fallback) and not the default.
  settingsKnown = false
  effectiveDirection: 'up' | 'both' = 'up'

  // Step 1 — access code
  entryCode = ''
  noCode = false
  showScanner = false
  precheckState: 'idle' | 'checking' | 'accepted' | 'invalid' | 'code_required' | 'pending' | 'offline' = 'idle'
  private precheckTimer: any = null

  // S3d — CLAIM mode (Door B personal QR / Door C claim-by-field). When a scanned token or typed
  // code resolves to a PRE-CREATED profile, the wizard adopts that profile's _id + admin-set scope
  // (shown read-only) instead of collecting a fresh scope. Trust is granted by the claim itself.
  claimMode = false
  claimedProfileId = ''
  claimedProfile: any = null            // server profile doc, seeded locally to adopt the _id
  claimedScope: Array<any> = []         // pre-created syncScope (read-only display)
  claimToken = ''                       // personal QR token (Door B), '' for Door C
  claimCode = ''                        // claim-by-field code (Door C), '' for Door B
  claimError = ''
  // location id → label, built from the client's shipped location list, so the adopted (admin-set)
  // scope renders human labels even when the pre-created profile stored only level values (IDs).
  locationLabelById: { [id: string]: string } = {}

  // Ids that have children; a finished selection ends on a node absent from this set (see isFullySelected()).
  // Null means not known yet and must refuse: an empty set would treat every node as a leaf and widen the scope.
  parentsWithChildren: Set<string> = null

  // S3d — once-only QR already used: a DELIBERATE "register another device for the same person"
  // path. The server returns the profile for a consumed once-only token; we surface a confirmation
  // and, on Yes, adopt it with `secondDevice` so the server accepts the already-consumed claim.
  secondDeviceOffer = false
  secondDevice = false
  private secondDeviceClaim: any = null
  private secondDeviceToken = ''
  private secondDeviceCode = ''
  secondDevicePersonName = ''

  // Step 2 — details
  // Not asked for any more (the username is the display name). Still populated in CLAIM mode from the
  // pre-created profile, where the admin chose the person's name — that is what "Registering as" shows.
  displayName = ''
  username = ''
  // Optional email alias (foundation for OAuth / email sign-in). Never required.
  email = ''
  usernameTaken = false
  usernameTakenOnServer = false   // D66: name already a central account in this group ⇒ sign in instead
  // Collision "not me" path: a free alternative (name_01, name_02, …) offered when the typed name is
  // already a central account. Editable by the user before they accept it.
  suggestedUsername = ''
  // True when a typed space was turned into an underscore, so the screen can say so.
  // Capitals are not reported (login folds case). A flag, not a second name or an error: NEXT stays enabled.
  usernameAdjusted = false

  // Step 3 — password
  password = ''
  confirmPassword = ''
  securityAnswer = ''
  hidePassword = true
  // True while Next is running its checks; the button is off and a second tap does nothing.
  advancing = false
  // Step 4 — location (one or more places, each drilled to the end of its branch; the FIRST one
  // silently becomes the profile anchor that stamps records).
  scopeEntries: Array<ScopeEntry> = [{ path: [] }]

  // Step 6 — finish
  // The first pull, started the moment registration is activated. Held so START can wait on it
  // instead of racing it. Null until then; set once, so a re-render cannot start a second pull.
  private firstSync: Promise<any> = null
  preparing = false
  registering = false
  // `needs_connection` is distinct from `offline`: offline means she IS registered on this device and
  // it will settle; needs_connection means nothing was created, because a locked group's code cannot
  // be checked without the server.
  finishOutcome: '' | 'activated' | 'pending' | 'rejected' | 'offline' | 'needs_connection' = ''
  // The name she typed, when registration signed her in under another one (an adopted account name or
  // a free alias after a clash). Shown on the finish screen: she must learn the name she signs in with.
  renamedFrom = ''
  rejectedAfterCreate = false

  errorMessage = ''

  // The password rule the server enforces (offline: the group's); null until ngOnInit has read it.
  passwordRule: { policy: string, recipe: string } = null

  @ViewChild('scopeContainer') scopeContainer: ElementRef
  @ViewChild('qrSlot') qrSlot: ElementRef

  constructor(
    private router: Router,
    private userService: UserService,
    private lockBoxService: LockBoxService,
    private variableService: VariableService,
    private improvedCredentialService: ImprovedCredentialService,
    private syncingService: SyncingService,
    private appConfigService: AppConfigService
  ) { }

  async ngOnInit() {
    this.config = await this.appConfigService.getAppConfig()
    this.groupLabel = this.config.groupName || this.config.groupId || ''
    this.requiresLocation = this.config.registrationRequiresLocation !== false
    this.securityQuestionText = this.config.securityQuestionText || _TRANSLATE('What is your year of birth?')

    // Governance from the SERVER (live source of truth), with the baked app-config.json as the
    // offline fallback. `codeRequired` collapses the open/closed toggle for the user: a configured
    // entry code IS the lock. `effectiveDirection` decides how scope entries are stamped.
    const liveConfig = await this.improvedCredentialService.getRegistrationConfig()
    if (liveConfig) {
      this.registrationOpen = liveConfig.registrationMode === 'open'
      this.codeRequired = liveConfig.codeRequired
      this.effectiveDirection = liveConfig.defaultDirection === 'both' ? 'both' : 'up'
    } else {
      this.registrationOpen = this.config.registrationMode === RegistrationMode.Open
      // Offline fallback: the baked config can't tell us whether a code is configured, so honor the
      // closed toggle as the conservative gate; the authoritative check runs at Register anyway.
      this.codeRequired = !this.registrationOpen
      this.effectiveDirection = this.config.defaultDirection === DefaultDirection.Both ? 'both' : 'up'
    }
    this.passwordRule = await this.improvedCredentialService.getPasswordRule()
    this.settingsKnown = true

    try {
      const locationList: any = await this.appConfigService.getLocationList()
      this.levels = (locationList && locationList.locationsLevels) ? locationList.locationsLevels.slice() : []
    } catch (e) {
      this.levels = []
    }
    // A group with no location list (or an empty one) has nothing to assign — drop the Location step
    // rather than showing an empty level picker the user can never satisfy.
    if (this.levels.length === 0) {
      this.requiresLocation = false
    }

    // Build a location id → label lookup so a claimed (admin-set) scope shows human labels rather
    // than raw location IDs, even for profiles created before labels were stored on the scope path.
    try {
      const flat: any = await this.appConfigService.getFlatLocationList()
      const nodes: Array<any> = (flat && flat.locations) || []
      this.locationLabelById = nodes.reduce((acc: { [id: string]: string }, n) => {
        if (n && n.id) { acc[n.id] = n.label }
        return acc
      }, {} as { [id: string]: string })
      // Which ids have something beneath them — the test for "she drilled all the way down".
      this.parentsWithChildren = new Set(nodes.filter(n => n && n.parent).map(n => n.parent))
    } catch (e) {
      this.locationLabelById = {}
      this.parentsWithChildren = null
    }
  }

  /**
   * A group with no location list drops the Location step: no scope and no anchor are stamped.
   * `registrationRequiresLocation:false` in app-config has the same effect.
   */
  get skipLocationStep(): boolean {
    return !this.requiresLocation
  }

  /**
   * The stepper rows, carrying their OWN step number so dropping Location doesn't renumber the rest
   * (Review stays step 5 — the numbers the wizard's own `step` field uses).
   */
  get stepperSteps(): Array<{ label: string, step: number }> {
    const steps = [
      { label: _TRANSLATE('Access'), step: 1 },
      { label: _TRANSLATE('Your details'), step: 2 },
      { label: _TRANSLATE('Password'), step: 3 }
    ]
    if (!this.skipLocationStep) { steps.push({ label: _TRANSLATE('Location'), step: 4 }) }
    steps.push({ label: _TRANSLATE('Review'), step: 5 })
    return steps
  }

  trackByEntry(index: number, entry: ScopeEntry) { return entry }

  // ─── Step 1: access code ──────────────────────────────────────────────────────────────────

  onCodeInput() {
    this.noCode = false
    this.exitClaimMode()
    this.precheckState = 'idle'
    if (this.precheckTimer) { clearTimeout(this.precheckTimer) }
    const code = (this.entryCode || '').trim()
    if (code.length >= 4) {
      this.precheckTimer = setTimeout(() => this.runPrecheck(), 600)
    }
  }

  async runPrecheck() {
    const code = (this.entryCode || '').trim()
    if (!code) {
      this.precheckState = 'idle'
      return
    }
    this.precheckState = 'checking'
    // S3d Door C: a typed code may be a claim-by-field value — try to resolve it to a pre-created
    // profile first. On a match we enter claim mode; otherwise fall back to the reusable-code path.
    const claim = await this.improvedCredentialService.claimResolve({ claimCode: code })
    if (this.precheckIsStale(code)) { return }
    if (claim && claim.result === 'ok') {
      this.enterClaimMode(claim, '', code)
      return
    }
    // A typed code may be a minted token (Door B) as much as a scanned one: branch on what it resolved to (`door`),
    // never on how it arrived. A consumed Door B token comes back with its profile for the additional-device offer.
    if (claim && claim.result === 'consumed' && claim.door === 'qr' && claim.userProfileId) {
      this.offerSecondDevice(claim, '', code)
      return
    }
    // S3d Door C single-use: the value matched a profile but has already been used to register a
    // device. There is no self-service second device for a claim field (it may be guessable) — an
    // admin must re-open re-use. Message it clearly instead of a generic "not recognized".
    if (claim && claim.result === 'consumed') {
      this.claimError = _TRANSLATE('This has already been used to register a device. Ask your supervisor to allow another device before trying again.')
      this.precheckState = 'invalid'
      return
    }
    // `ambiguous` (value matches two profiles) must stop here, not fall into the entry-code precheck.
    // Retyping cannot resolve it; only a personal code can, so say that.
    if (claim && claim.result === 'ambiguous') {
      this.claimError = _TRANSLATE('More than one person is registered with this number. Ask your supervisor for a personal code.')
      this.precheckState = 'invalid'
      return
    }
    this.claimError = ''
    const verdict = await this.improvedCredentialService.precheckEntryCode(code)
    if (this.precheckIsStale(code)) { return }
    this.precheckState = verdict
  }

  /**
   * Whether a check that has just come back no longer matches the screen.
   * @param code the code the check was started for
   * @returns true when "I don't have a code" is on or the box now holds a different code
   */
  private precheckIsStale(code: string): boolean {
    return this.noCode || (this.entryCode || '').trim() !== code
  }

  toggleScanner() {
    this.showScanner = !this.showScanner
    if (this.showScanner) {
      // Let Angular render the slot, then mount the existing tangy-qr scanner input in it.
      setTimeout(() => this.mountQrScanner(), 0)
    }
  }

  private mountQrScanner() {
    const slot = this.qrSlot && this.qrSlot.nativeElement
    if (!slot || slot.querySelector('tangy-qr')) { return }
    const el: any = document.createElement('tangy-qr')
    el.setAttribute('name', 'entry_code_qr')
    el.addEventListener('change', () => {
      const scanned = String(el.value || '').trim()
      if (!scanned) { return }
      this.showScanner = false
      // S3d Door B: a personal QR carries JSON `{"claim":<token>,"g":<groupId>}`. A generic group
      // QR carries the raw code string. Branch on shape.
      let parsed: any = null
      try { parsed = JSON.parse(scanned) } catch (e) { parsed = null }
      if (parsed && parsed.claim) {
        this.attemptClaimByToken(String(parsed.claim))
      } else {
        this.entryCode = scanned
        this.runPrecheck()
      }
    })
    slot.appendChild(el)
  }

  /** S3d Door B: resolve a scanned personal token to a pre-created profile and enter claim mode. */
  async attemptClaimByToken(token: string) {
    this.claimError = ''
    this.secondDeviceOffer = false
    this.precheckState = 'checking'
    const claim = await this.improvedCredentialService.claimResolve({ qrToken: token })
    if (this.noCode) { return }
    if (claim && claim.result === 'ok') {
      this.enterClaimMode(claim, token, '')
      return
    }
    // A once-only QR that was already used: don't dead-end. Offer a deliberate "another device for
    // the same person" path — on confirm we adopt the same profile with the secondDevice flag.
    if (claim && claim.result === 'consumed' && claim.userProfileId) {
      this.offerSecondDevice(claim, token)
      return
    }
    this.precheckState = 'invalid'
    if (claim && claim.result === 'revoked') {
      this.claimError = _TRANSLATE('That QR code was turned off by your supervisor. Ask for a new one.')
    } else if (!claim) {
      this.claimError = _TRANSLATE('Could not reach the server to verify that QR code. Check your connection and try again.')
    } else {
      this.claimError = _TRANSLATE('That QR code isn’t recognized.')
    }
  }

  /** Once-only QR already used: present the additional-device confirmation (no claim entered yet). */
  private offerSecondDevice(claim: any, token: string, code: string = '') {
    this.secondDeviceClaim = claim
    this.secondDeviceToken = token
    this.secondDeviceCode = code
    this.secondDevicePersonName = claim.displayName || ''
    this.secondDeviceOffer = true
    this.precheckState = 'idle'
  }

  /**
   * Additional device for the same person: send them to `account-signin` with the central account
   * from their first device, not back through the wizard. A spent code alone cannot prove identity.
   */
  confirmSecondDevice() {
    this.declineSecondDevice()
    this.router.navigate(['/account-signin'])
  }

  /** User declined the additional-device path → clear the offer and stay on the code screen. */
  declineSecondDevice() {
    this.secondDeviceOffer = false
    this.secondDeviceClaim = null
    this.secondDeviceToken = ''
    this.secondDeviceCode = ''
    this.secondDevicePersonName = ''
    this.precheckState = 'idle'
  }

  /** Adopt a resolved pre-created profile: record its id/scope, prefill the display name, mark accepted. */
  private enterClaimMode(claim: any, token: string, code: string) {
    this.claimMode = true
    this.claimedProfileId = claim.userProfileId
    this.claimedProfile = claim.profile
    this.claimedScope = Array.isArray(claim.syncScope) ? claim.syncScope : []
    this.claimToken = token
    this.claimCode = code
    this.claimError = ''
    if (claim.displayName && !this.displayName.trim()) { this.displayName = claim.displayName }
    this.precheckState = 'accepted'
  }

  private exitClaimMode() {
    this.claimMode = false
    this.claimedProfileId = ''
    this.claimedProfile = null
    this.claimedScope = []
    this.claimToken = ''
    this.claimCode = ''
    this.claimError = ''
    this.secondDeviceOffer = false
    this.secondDevice = false
    this.secondDeviceClaim = null
    this.secondDeviceToken = ''
    this.secondDeviceCode = ''
    this.secondDevicePersonName = ''
  }

  /** Resolve a scope-path node to a human label: its own label, else the location-list lookup, else the id. */
  private nodeLabel(node: any): string {
    if (!node) { return '' }
    return node.label || this.locationLabelById[node.value] || node.value || ''
  }

  get noCodeOffered(): boolean {
    return noCodeOffered(this.settingsKnown, this.codeRequired, this.claimMode, this.secondDeviceOffer)
  }

  /** Whether the "I don't have a code" switch is shown and on. */
  get noCodeOn(): boolean {
    return noCodeOn(this.noCode, this.noCodeOffered)
  }

  /**
   * Sets the "I don't have a code" switch. On clears the typed code; Next then moves on code-less.
   * @param on the switch state
   */
  setNoCode(on: boolean) {
    if (!this.noCodeOffered) { return }
    this.noCode = on
    if (on) {
      if (this.precheckTimer) { clearTimeout(this.precheckTimer) }
      this.entryCode = ''
      this.precheckState = 'idle'
      this.showScanner = false
    }
  }

  /** What Next does on the code step: move on, check the typed code with the server first, or stay. */
  get codeStepAction(): 'next' | 'check_again' | 'blocked' {
    return codeStepAction({
      codeRequired: this.codeRequired,
      claimMode: this.claimMode,
      precheck: this.precheckState,
      codeTyped: (this.entryCode || '').trim().length > 0,
      claimError: !!this.claimError,
      noCode: this.noCodeOn
    })
  }

  get codeAcceptable(): boolean {
    return this.codeStepAction !== 'blocked'
  }

  // ─── Step 2: details ──────────────────────────────────────────────────────────────────────

  /**
   * The format complaint for the typed username, or '' when there is nothing to say.
   * Silent while the field is empty; applies in claim mode too, since the user types the name in both modes.
   */
  get usernameError(): string {
    if (!this.username || !this.username.trim()) { return '' }
    // The sentence names WHICH character refused the name (finding 85(b)); the recipe alone was
    // the answer to an apostrophe, an accent, a name of two letters and a leading dot alike. Each
    // piece is translated whole, because `t()` is an exact-string lookup.
    const verdict = validateNewUsername(this.username)
    return verdict.ok ? '' : usernameProblemMessage(verdict, _TRANSLATE)
  }

  async checkUsername() {
    // Rewrite the field first to the name the server will store (space becomes underscore), in claim mode too.
    // Also keep the name as typed, to check it against older records that carry an unsanitized name.
    const asTyped = (this.username || '').trim()
    if (this.username) {
      const sanitized = sanitizeNewUsername(this.username)
      if (sanitized) { this.username = sanitized }
    }
    const username = (this.username || '').trim()
    // Tell the user when a space was folded; the rewrite stays so local and server names match.
    // Test whitespace on what was typed (by here it is already an underscore). Case folding is not reported.
    this.usernameAdjusted = /\s/.test(asTyped)
    // A name the server would refuse outright is not worth two round trips; the message says why.
    if (this.usernameError) { this.usernameTaken = false; this.usernameTakenOnServer = false; this.suggestedUsername = ''; this.usernameAdjusted = false; return }
    // Both forms, because a legacy local account may be stored under the unsanitized one. The
    // server only ever holds the sanitized form, so the probe below needs one name, not two.
    this.usernameTaken = username ? await this.userService.isUsernameTaken(username) : false
    if (!this.usernameTaken && asTyped && asTyped !== username) {
      this.usernameTaken = await this.userService.isUsernameTaken(asTyped)
    }
    // Server-side uniqueness: a name already a central account in this group should sign in instead.
    // Runs in claim mode too; never blocks when offline. The server folds case.
    this.usernameTakenOnServer = false
    if (username && !this.usernameTaken) {
      // Finding 121: a claim names its profile, so the server can tell her own second tablet from a stranger.
      const check = await this.improvedCredentialService.usernameAvailable(
        username, this.claimMode && this.claimedProfile ? this.claimedProfile._id : '')
      if (check && check.available === false) { this.usernameTakenOnServer = true }
    }
    // Offer a free alternative for the "not me" path (only when the name clashes on the server —
    // a purely-local clash is the same device and doesn't warrant a rename suggestion).
    this.suggestedUsername = this.usernameTakenOnServer ? await this.suggestAvailableUsername(username) : ''
  }

  /**
   * Suggest a free `name_NN` username for the collision "not me" path, probing this device and,
   * when online, the server central accounts.
   */
  async suggestAvailableUsername(base: string): Promise<string> {
    // Sanitize the root: this path mints a username nobody typed. Validate too, since sanitizing deletes nothing;
    // `suggestAlias` (shared/identity/username-alias.js) drops an illegal base for the neutral root.
    return suggestAlias(base, async candidate => {
      if (await this.userService.isUsernameTaken(candidate)) { return true }
      const check = await this.improvedCredentialService.usernameAvailable(candidate)
      return !!check && check.available === false   // taken on the server too
    })
  }

  /**
   * Act on the central-account verdict a claim (personal code) registration got back.
   * `adopt`: take the name the profile already owns. `collision`: a different profile holds the typed
   * name, so rename to a free alias and provision under that (the code already settled identity).
   */
  async applyClaimProvision(provision: any, password: string) {
    if (!provision) { return }
    const typed = (this.username || '').trim()
    if (provision.status === 'adopt' && provision.username) {
      this.username = await this.improvedCredentialService
        .adoptCentralUsername(typed, provision.username)
    } else if (provision.status === 'collision') {
      await this.resolveClaimCollision(password)
    }
    const now = (this.username || '').trim()
    this.renamedFrom = now && now !== typed ? typed : ''
  }

  /**
   * Rename this device's user to a free alias and provision the central account under it.
   * Best-effort: a failure must not cost the local account; the next login retries.
   * The provisioned marker is not stamped here; `ensureCentralAccount` sets it once the server confirms.
   */
  async resolveClaimCollision(password: string) {
    const root = (this.username || '').trim()
    // A `collision` on the alias itself means another tablet wrote it between the probe and the write
    // (device test 2026-11-18); try a fresh one. Three tries, then leave her as she is: the next login
    // asks again.
    for (let attempt = 0; attempt < 3; attempt++) {
      const from = (this.username || '').trim()
      const alias = await this.suggestAvailableUsername(root)
      if (!alias) { return }
      try {
        await this.improvedCredentialService.renameToAlias(from, alias, root)
        this.username = alias
        const provision = await this.improvedCredentialService.ensureCentralAccount(alias, password)
        if (!provision || provision.status !== 'collision') { return }
      } catch (e) {
        console.log('Self-registration (claim): collision rename failed: ' + e)
        return
      }
    }
  }

  /** "Not me" — accept (a possibly-edited) suggested username and re-validate it. */
  async applySuggestedUsername() {
    const chosen = (this.suggestedUsername || '').trim()
    if (!chosen) { return }
    this.username = chosen
    await this.checkUsername()
  }

  // ─── Step 3: password ─────────────────────────────────────────────────────────────────────

  get passwordPolicyError(): string {
    if (!this.password) { return '' }
    const rule = this.passwordRule || { policy: (this.config && this.config.passwordPolicy) || '', recipe: (this.config && this.config.passwordRecipe) || '' }
    if (!passwordMeetsRule(this.password, rule.policy)) {
      return _TRANSLATE('Password is not strong enough.') + ' ' + _TRANSLATE(rule.recipe || '')
    }
    return ''
  }

  get passwordsMatch(): boolean {
    return !!this.password && this.password === this.confirmPassword
  }

  /** Whether the Password step is complete: the password is typed twice, meets the rule, and the security question is answered. */
  get passwordStepValid(): boolean {
    return this.passwordsMatch && !this.passwordPolicyError && !!(this.securityAnswer || '').trim()
  }

  // ─── Step 4: location ──────────────────────────────────────────────────────────────────────
  //
  // One or more places, each drilled all the way down; there is no level picker.
  // The first place becomes the profile anchor (`location`) that stamps records. "Add another" adds more.

  /** Every level, so tangy-location drills the whole list rather than stopping partway. */
  get showLevelsPrefix(): string {
    return this.levels.join(',')
  }

  addScopeEntry() {
    this.scopeEntries.push({ path: [] })
    setTimeout(() => this.mountLocationInputs(), 0)
  }

  removeScopeEntry(index: number) {
    this.scopeEntries.splice(index, 1)
    setTimeout(() => this.mountLocationInputs(), 0)
  }

  /**
   * Mount a tangy-location element into every empty scope slot, showing every level.
   * Angular owns the slots; the tangy elements are mounted imperatively. The anchor is the first entry at Register.
   */
  mountLocationInputs() {
    const container = this.scopeContainer && this.scopeContainer.nativeElement
    if (!container) { return }
    const slots = container.querySelectorAll('.loc-slot')
    slots.forEach((slot: HTMLElement, i: number) => {
      if (slot.querySelector('tangy-location') || !this.scopeEntries[i]) { return }
      const entry = this.scopeEntries[i]
      const el: any = document.createElement('tangy-location')
      el.setAttribute('name', 'sync_scope_entry')
      if (this.showLevelsPrefix) { el.setAttribute('show-levels', this.showLevelsPrefix) }
      if (entry.path && entry.path.length > 0) { el.value = entry.path }
      el.addEventListener('change', () => {
        entry.path = Array.isArray(el.value) ? el.value : []
      })
      slot.appendChild(el)
    })
  }

  /**
   * An entry counts once it names a place with nothing beneath it.
   * Not a depth test: ragged lists end branches early. A node absent from the flat list counts as complete.
   */
  private isFullySelected(path: Array<any>): boolean {
    const nodes = path || []
    if (nodes.length === 0 || !nodes.every(n => n && n.value)) { return false }
    // Fail CLOSED: without the tree there is no way to tell a leaf from a branch.
    if (!this.parentsWithChildren) { return false }
    return !this.parentsWithChildren.has(nodes[nodes.length - 1].value)
  }

  get scopeValid(): boolean {
    if (!this.requiresLocation) { return true }
    return this.scopeEntries.length > 0 && this.scopeEntries.every(e => this.isFullySelected(e.path))
  }

  get locationStepValid(): boolean {
    // Claim mode: locations come from the pre-created profile (read-only) — nothing to validate.
    if (this.claimMode) { return true }
    return this.scopeValid
  }

  /** Human-readable rows for the read-only adopted scope shown in claim mode. */
  get claimedScopeLabels(): Array<string> {
    return (this.claimedScope || []).map(entry =>
      (entry.path || []).map(node => this.nodeLabel(node)).join(' › '))
  }

  /** The anchor path that stamps records: the first registered place (level-first, so it's complete). */
  private get anchorPath(): Array<{ level: string, value: string, label?: string }> {
    const first = this.scopeEntries.find(e => e.path && e.path.length > 0)
    return first ? first.path : []
  }

  // ─── Navigation ───────────────────────────────────────────────────────────────────────────

  /** Checks the current step and moves one step on. A call made while another one is running does nothing. */
  async next() {
    if (this.advancing) { return }
    this.advancing = true
    try {
      await this.advance()
    } finally {
      this.advancing = false
    }
  }

  private async advance() {
    this.errorMessage = ''
    if (this.step === 1) {
      if (this.codeStepAction === 'check_again') { await this.runPrecheck() }
      if (this.codeStepAction !== 'next') { return }
    }
    if (this.step === 2) {
      await this.checkUsername()
      // THE SERVER CLASH BELONGS IN THE GUARD, not only on the disabled button. `checkUsername`
      // is what learns the name is taken, so the step it gates has to be the thing that refuses —
      // a template edit, or any other caller of next(), would otherwise walk straight past it.
      if (this.usernameTaken || this.usernameTakenOnServer || this.usernameError) { return }
    }
    if (this.step === 3 && !this.passwordStepValid) { return }
    if (this.step === 4 && !this.locationStepValid) { return }
    this.step = Math.min(this.step + 1, 5)
    // No location list ⇒ Password (3) goes straight to Review (5).
    if (this.step === 4 && this.skipLocationStep) { this.step = 5 }
    if (this.step === 4) {
      setTimeout(() => this.mountLocationInputs(), 0)
    }
  }

  back() {
    this.errorMessage = ''
    this.step = Math.max(this.step - 1, 1)
    if (this.step === 4 && this.skipLocationStep) { this.step = 3 }
    if (this.step === 4) {
      setTimeout(() => this.mountLocationInputs(), 0)
    }
  }

  backToCode() {
    this.finishOutcome = ''
    this.step = 1
    this.precheckState = 'idle'
  }

  cancel() {
    this.router.navigate(['/login'])
  }

  /**
   * Pull this user's data as soon as registration is activated, so the first screen has her classes.
   * Fired at activation (not on START), best-effort and never awaited; pending users are upload-only.
   */
  private beginFirstSync() {
    if (this.firstSync) { return }
    const username = this.username.trim()
    this.firstSync = this.syncingService.sync(username)
      .catch(e => console.log('Self-registration: first sync after activation failed: ' + e))
  }

  /**
   * Leave the wizard for the app, waiting for a running first sync first.
   * The wait is capped and it navigates either way.
   */
  async start() {
    if (this.firstSync) {
      this.preparing = true
      const capped = new Promise(resolve => setTimeout(resolve, START_SYNC_WAIT_MS))
      try { await Promise.race([this.firstSync, capped]) } catch (e) { /* reported by beginFirstSync */ }
      this.preparing = false
    }
    this.router.navigate(['/'])
  }

  labelFor(path: Array<{ level: string, value: string, label?: string }>): string {
    return (path || []).map(node => this.nodeLabel(node)).join(' › ')
  }

  // ─── Register ─────────────────────────────────────────────────────────────────────────────

  /**
   * Removes the local account a refused registration created: its records database, its account row, its session.
   * @param username the account to remove
   */
  private async undoLocalAccount(username: string) {
    try {
      const userDb = await this.userService.getUserDatabase(username)
      await userDb.destroy()
    } catch (e) { console.log('Self-registration: could not remove the records database: ' + e) }
    await this.userService.closeLocalAccount(username, { remove: true })
    await this.userService.logout(true)
  }

  async register() {
    if (this.registering) { return }
    if (!this.passwordStepValid) { this.step = 3; return }
    this.registering = true
    this.errorMessage = ''
    this.rejectedAfterCreate = false
    try {
      // ── S3d CLAIM path (Door B/C): adopt the pre-created profile, then issue with the claim ──
      if (this.claimMode) {
        // No network, no claim registration: otherwise the claim is never sent and the server pins the
        // user `unconfirmed`. `claimResolve` null means unreachable; nothing is created.
        const reachable = await this.improvedCredentialService.claimResolve({
          qrToken: this.claimToken || undefined,
          claimCode: this.claimCode || undefined
        })
        if (!reachable) {
          this.finishOutcome = 'needs_connection'
          this.step = 6
          return
        }
        // 1. Local account (same call the self-path makes).
        await this.userService.create(new UserSignup({
          username: this.username.trim(),
          password: this.password,
          confirmPassword: this.confirmPassword,
          securityQuestionResponse: this.securityAnswer
        }))
        // 3. ADOPT the pre-created server profile as this user's profile (its _id, scope, name).
        //    No fresh scope/anchor stamping — the admin already set them and they're read-only here.
        await this.userService.adoptProfile(this.username.trim(), this.claimedProfile)
        // 4. Log in locally.
        await this.userService.login(this.username.trim(), this.password)
        // 5. Trust event: issue WITH the claim so the server grants trust + consumes a Door-B token.
        const verdict = await this.improvedCredentialService.registerWithClaim(this.username.trim(), {
          qrToken: this.claimToken || undefined,
          claimCode: this.claimCode || undefined,
          secondDevice: this.secondDevice
        })
        if (verdict === 'offline') {
          await this.undoLocalAccount(this.username.trim())
          this.finishOutcome = 'needs_connection'
          this.step = 6
          return
        }
        // 6. After the claim: the claim's credential carries the refresh token that admits this request.
        //    A rename it asks for moves that credential with the user (`renameLocalUser`).
        // 4b. Provision the central-login account from the password in hand (best-effort, hash-only).
        //     A claimed profile may already own an account under another name; adopt that name.
        const claimProvision = await this.improvedCredentialService
          .ensureCentralAccount(this.username.trim(), this.password)
        await this.applyClaimProvision(claimProvision, this.password)
        // 4c. Escrow-backed lockbox (survives a password reset). Fill after 4b: the escrow `_id` is the
        //     username, which 4b may rename.
        if (this.config.recoveryEscrow) {
          try {
            await this.lockBoxService.fillLockBoxEscrow(
              this.username.trim(), this.password, <LockBoxContents>{}, this.securityAnswer
            )
          } catch (e) { console.log('Self-registration (claim): escrow lockbox failed (non-fatal): ' + e) }
        }
        if (verdict === 'trusted') {
          this.finishOutcome = 'activated'
          this.beginFirstSync()
        } else {
          // 'rejected' race — the token was consumed/revoked between Access and Register. The local
          // account exists; land pending so they can still collect and an admin can confirm.
          this.finishOutcome = 'pending'
          this.rejectedAfterCreate = true
        }
        this.step = 6
        return
      }

      const code = this.noCode ? '' : (this.entryCode || '').trim()

      // The server's live answer, BEFORE creating anything: a refused code or a code that cannot be
      // checked creates no local account; the answers stay on the form.
      const pre = await this.improvedCredentialService.precheckEntryCode(code)
      const decision = registerDecision(pre, code.length > 0, this.codeRequired)
      if (decision === 'refused') {
        this.codeRequired = true
        this.finishOutcome = 'rejected'
        this.step = 6
        return
      }
      if (decision === 'needs_connection') {
        this.finishOutcome = 'needs_connection'
        this.step = 6
        return
      }
      const offline = decision === 'offline'

      // 1. Local account (SP1 path: account doc + per-user DB + empty profile doc). Same call the
      //    legacy registration makes — the security answer doubles as the offline reset factor.
      await this.userService.create(new UserSignup({
        username: this.username.trim(),
        // Optional email alias — stored on the account; blank when not provided.
        email: (this.email || '').trim(),
        password: this.password,
        confirmPassword: this.confirmPassword,
        securityQuestionResponse: this.securityAnswer
      }))

      // 2. Escrow-backed lockbox (D67/S3f groundwork): the vault key survives a password reset,
      //    so an admin-triggered or security-answer reset never loses data.
      if (this.config.recoveryEscrow) {
        try {
          await this.lockBoxService.fillLockBoxEscrow(
            this.username.trim(), this.password, <LockBoxContents>{}, this.securityAnswer
          )
        } catch (e) {
          console.log('Self-registration: escrow lockbox creation failed (non-fatal): ' + e)
        }
      }

      // 3. Stamp the profile: sync scope, anchor `location`, display name, and an upload-queue nudge.
      //    Never set `syncTrustState` here: trust is the server's decision at credential issue.
      const account = await this.userService.getUserAccount(this.username.trim())
      const userDb = await this.userService.getUserDatabase(this.username.trim())
      const profile: any = await userDb.get(account.userUUID)
      // The user's self-selected scope. Stamped on the local profile as an OFFLINE fallback (the
      // authority is the server-only store, seeded from this same array at issue — see step 5), so
      // an online registration never depends on the profile carrying it.
      const selfScope = this.requiresLocation
        ? this.scopeEntries.map(entry => ({
            locationListId: PRIMARY_LOCATION_LIST_ID,
            path: entry.path.map(node => ({ level: node.level, value: node.value })),
            direction: this.effectiveDirection
          }))
        : []
      if (this.requiresLocation) {
        profile.syncScope = selfScope
      }
      // The username IS the display name (the wizard no longer asks for both — they were always
      // typed the same). A claim-mode profile keeps the name the admin gave it (that path adopts
      // the pre-created profile and never reaches here).
      const inputs = []
      if (this.username.trim()) {
        inputs.push({ name: 'display_name', value: this.username.trim() })
      }
      if (this.requiresLocation && this.anchorPath.length > 0) {
        inputs.push({ name: 'location', tagName: 'TANGY-LOCATION', value: JSON.parse(JSON.stringify(this.anchorPath)) })
      }
      profile.items[0].inputs = [...(profile.items[0].inputs || []), ...inputs]
      profile.lastModified = Date.now()
      profile.uploadDatetime = 0

      // 4. Log in locally — registration ends with the user in their own session.
      await this.userService.login(this.username.trim(), this.password)

      // 5. Trust event: ask the server before writing anything that identifies her. Trust lives in the
      //    server-only `user-trust:<userProfileId>` doc, so nothing needs pushing first.
      let verdict: 'trusted' | 'unconfirmed' | 'rejected' | 'offline' = 'offline'
      if (!offline) {
        // D71 (silent, always-on): send the password once over HTTPS so the server creates the
        // rights-free `{group}-accounts` record — central login is always enabled in improved mode.
        verdict = await this.improvedCredentialService.registerWithEntryCode(this.username.trim(), code, selfScope, undefined,
          { password: this.password })
        if (verdict === 'offline' && code.length > 0) {
          await this.undoLocalAccount(this.username.trim())
          this.finishOutcome = 'needs_connection'
          this.step = 6
          return
        }
      }

      // 6. The server has answered, or an open group is offline: only now is the profile uploaded
      //    (best-effort; the queue nudge retries). A refused registration pushes nothing.
      if (verdict !== 'rejected') {
        await userDb.put(profile)
        if (!offline) {
          try { await this.syncingService.push(this.username.trim()) } catch (e) {
            console.log('Self-registration: profile push failed (will retry on next sync): ' + e)
          }
        }
      }

      if (verdict === 'trusted') {
        this.finishOutcome = 'activated'
        this.beginFirstSync()
      } else if (verdict === 'offline') {
        this.finishOutcome = 'offline'
      } else {
        // 'unconfirmed' (pending admin) — and the rare 'rejected' race (config changed between
        // precheck and issue): the local account already exists, entries stay on this device and
        // upload once an admin activates the user; surface that honestly on the pending screen.
        this.finishOutcome = 'pending'
        this.rejectedAfterCreate = verdict === 'rejected'
      }
      this.step = 6
    } catch (e) {
      console.log('Self-registration failed: ' + e)
      this.errorMessage = _TRANSLATE('Registration failed. Please try again.')
      this.step = 5
    } finally {
      this.registering = false
    }
  }
}
