import { Component, OnInit } from '@angular/core';
import { HttpClient } from '@angular/common/http';
import { ActivatedRoute } from '@angular/router';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import * as qrcode from 'qrcode-generator-es6';
import { Breadcrumb } from './../../shared/_components/breadcrumb/breadcrumb.component';
import { GroupsService } from '../services/groups.service';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import { TangyErrorHandler } from 'src/app/shared/_services/tangy-error-handler.service';
import { csvSafe } from '../../../../../shared/util/csv-safe';

/**
 * Group Sync Setup screen; persists to `group.config.improvedSync` via POST /nest/group/sync/:groupId.
 * As-is to Improved is irreversible and needs a confirmation. The default preset is As-is-equivalent.
 */
interface ImprovedSyncConfig {
  mode: 'legacy' | 'improved'
  syncLevel: '1-way' | '2-way'
  registrationMode: 'closed' | 'open'
  // D46 As-is-equivalent defaults:
  reusableEntryCode: boolean       // generic reusable QR/code vs per-user codes
  defaultTrust: 'trusted' | 'pending'
  defaultDirection: 'up' | 'both'
  // S3a: the actual generic entry-code VALUE devices present to register in closed mode (only
  // meaningful when reusableEntryCode is true). Stays server-side (never mapped into the client
  // app-config.json) so it isn't baked into the released PWA content. '' = not set yet.
  entryCode: string
  // S3d Door C (claim-by-field): the user-profile input NAME a registering user's typed code is
  // matched against (e.g. 'personalId'). '' = claim-by-field disabled. Server-side only.
  registrationClaimField: string
  // S3d Door C single-use: when false (default), a claim-by-field value is single-use per person —
  // the first claim burns it and a re-claim needs an admin to re-open re-use (guards a guessable
  // field like a phone number). true = the field claims unlimited devices (for a secret/minted field).
  registrationClaimMultiUse: boolean
}

const DEFAULT_CONFIG: ImprovedSyncConfig = {
  mode: 'legacy',
  syncLevel: '1-way',
  registrationMode: 'closed',
  reusableEntryCode: true,
  defaultTrust: 'trusted',
  defaultDirection: 'up',
  entryCode: '',
  registrationClaimField: '',
  registrationClaimMultiUse: false
}

/**
 * The registration-codes CSV: one quoted row per person.
 * @param rows - people as `GET /registration-codes` returns them
 * @returns the CSV text, CRLF line ends
 */
export function codeCsvText(rows: any[]): string {
  const header = ['name', 'place', 'claimValue', 'code']
  const esc = (v: any) => `"${String(v === undefined || v === null ? '' : csvSafe(v)).replace(/"/g, '""')}"`
  return [header.join(','), ...rows.map((r: any) => header.map(k => esc(r[k])).join(','))].join('\r\n')
}

@Component({
  standalone: false,
  selector: 'app-group-sync-setup',
  templateUrl: './group-sync-setup.component.html',
  styleUrls: ['./group-sync-setup.component.css']
})
export class GroupSyncSetupComponent implements OnInit {

  title = _TRANSLATE('Sync Setup')
  breadcrumbs: Array<Breadcrumb> = []
  ready = false
  saving = false
  groupId: string
  config: ImprovedSyncConfig = { ...DEFAULT_CONFIG }
  // The mode as it is currently PERSISTED — drives the one-way latch (D45).
  initialMode: 'legacy' | 'improved' = 'legacy'
  confirmIrreversible = false
  // "Apply these settings to every user" — clears each user's per-user sync overrides so the group
  // settings govern everybody again. Always starts UNTICKED: it is an explicit act per save, not a
  // stored preference, because it costs every affected tablet a full re-download.
  resetUserSyncSettings = false
  // Dry-run preview, fetched when the box is ticked. Null if unread: confirmation is withheld then.
  resetPreview: any = null
  resetPreviewFailed = false
  confirmReset = false

  /** Ask the server what the reset WOULD do. Fired by ticking the box; never writes. */
  async onResetToggled(checked: boolean) {
    this.resetUserSyncSettings = checked
    this.confirmReset = false
    this.resetPreview = null
    this.resetPreviewFailed = false
    if (!checked) { return }
    try {
      const preview = <any>await this.http.get(`/app/${this.groupId}/user-sync/reset-preview`).toPromise()
      this.resetPreview = preview
    } catch (e) {
      // Fail CLOSED on the UI side too: without the number the admin cannot give informed consent, so
      // `canSave` keeps the save disabled rather than letting it through unconfirmed.
      this.resetPreviewFailed = true
    }
  }
  // S3d Door A: the generic entry code rendered as a scannable QR (the wizard's tangy-qr scanner
  // fills the code from it). Recomputed whenever the code changes. '' code ⇒ null (nothing shown).
  entryCodeQr: SafeHtml = null

  // ── Sign-in codes ────────────────────────────────────────────────────────────────────────────
  //
  // Lives on sync setup, not the roster add-on: issuing a code is a device concern.
  // Each code is shown once, when minted; a lost code is replaced, never recovered.
  codes: any = null
  mintResult: any = null
  codesBusy = false
  codesError = ''
  codeFilter = ''
  // Which of the four states the list is showing. `all` includes everybody; `duplicate` is not a state
  // but the other thing an operator comes to this screen to resolve, so it sits beside them.
  codeState: 'all' | 'none' | 'issued' | 'used' | 'revoked' | 'duplicate' = 'all'
  readonly codeStateTabs = [
    { key: 'all', label: _TRANSLATE('Everyone') },
    { key: 'none', label: _TRANSLATE('No code yet') },
    { key: 'issued', label: _TRANSLATE('Given out, not used') },
    { key: 'used', label: _TRANSLATE('Used') },
    { key: 'revoked', label: _TRANSLATE('Revoked') },
    { key: 'duplicate', label: _TRANSLATE('Duplicate value') }
  ]
  codePage = 0
  codesAcknowledged = false
  reissueMode = false
  // A SECOND, SEPARATE KEY. Rotating a spent code re-opens registration for someone already on a
  // tablet, which is a per-person decision (Improved Devices grants exactly that by name). Folded into
  // `reissueMode`, replacing a mislaid stack of slips would silently grant it to everybody.
  reopenUsed = false
  // The weak mode, off by default and labelled on screen. See the server's `codeSource` docs.
  useClaimFieldAsCode = false
  // Only mint for roster-imported profiles (stamped `rosterTeacher`), so a self-registered person is
  // never handed a code by accident. Off = every profile, as before.
  rosterOnly = false
  // Restrict a run to one location node (and everything under it). '' = all locations. Options come from
  // `this.codes.locations`.
  locationFilterId = ''
  // Show/hide by whether the person is already on a registered device. Display filter only; it does not
  // change who a run mints for (the exclude set does that).
  confirmedFilter: 'all' | 'confirmed' | 'unconfirmed' = 'all'
  // People the operator has UNTICKED so this run skips them. Default is "everyone the filters find"; a
  // ticked-off name is dropped via the server's excludeUserProfileIds. A Set of userProfileId.
  excludedIds = new Set<string>()
  readonly codePageSize = 50

  constructor(
    private route: ActivatedRoute,
    private groupsService: GroupsService,
    private errorHandler: TangyErrorHandler,
    private sanitizer: DomSanitizer,
    private http: HttpClient
  ) { }

  async ngOnInit() {
    this.groupId = this.route.snapshot.params['groupId']
    this.breadcrumbs = [<Breadcrumb>{ label: _TRANSLATE('Sync Setup'), url: 'sync-setup' }]
    try {
      // The settings' own gated read; the general group read carries only the mode.
      const saved = (await this.groupsService.getSyncSettings(this.groupId)) || {}
      this.config = { ...DEFAULT_CONFIG, ...saved }
      this.initialMode = this.config.mode
      if (this.isOpen) { this.setRegistrationMode('open') }
      if (this.config.reusableEntryCode === false) { this.config.entryCode = '' }
      this.renderEntryCodeQr()
      this.ready = true
    } catch (e) {
      this.errorHandler.handleError(_TRANSLATE('Could Not Contact Server.'))
    }
  }

  /** Already locked into improved (persisted) — As-is can never be re-selected (D45). */
  get isLatched(): boolean {
    return this.initialMode === 'improved'
  }

  /** The admin is flipping legacy → improved right now and must confirm first (D45). */
  get isFlippingToImproved(): boolean {
    return this.initialMode === 'legacy' && this.config.mode === 'improved'
  }

  get canSave(): boolean {
    if (this.saving) { return false }
    // The irreversible flip requires explicit confirmation.
    if (this.isFlippingToImproved && !this.confirmIrreversible) { return false }
    // So does the group-wide reset, and only once the admin has SEEN the number. Withholding the save
    // while the preview is missing is deliberate: an unknown blast radius must never be waved through
    // as if it were a small one.
    if (this.resetUserSyncSettings && (!this.resetPreview || !this.confirmReset)) { return false }
    return true
  }

  /** Open = anyone may register, upload-only, a code optional. Closed = a code is required. */
  get isOpen(): boolean {
    return this.config.registrationMode !== 'closed'
  }

  /**
   * Keeps the generic code switched on exactly while a code is entered.
   * @param code the entry code as typed
   */
  onEntryCodeChange(code: string) {
    this.config.reusableEntryCode = !!String(code || '').trim()
    this.renderEntryCodeQr()
  }

  /**
   * Sets Open or Closed registration. Open turns sync by location into own records; codes stay as they are.
   * @param mode 'open' or 'closed'
   */
  setRegistrationMode(mode: 'open' | 'closed') {
    this.config.registrationMode = mode
    if (mode === 'open' && this.syncPosture === 'full') { this.syncPosture = 'own' }
  }

  /**
   * The sync-direction posture as one choice over syncLevel + defaultDirection:
   * 'upload' = 1-way/up, 'own' = 2-way/up (own records), 'full' = 2-way/both (by location).
   */
  get syncPosture(): 'upload' | 'own' | 'full' {
    if (this.config.syncLevel === '1-way') { return 'upload' }
    return this.config.defaultDirection === 'both' ? 'full' : 'own'
  }
  set syncPosture(value: 'upload' | 'own' | 'full') {
    if (value === 'upload') { this.config.syncLevel = '1-way'; this.config.defaultDirection = 'up' }
    else if (value === 'full') { this.config.syncLevel = '2-way'; this.config.defaultDirection = 'both' }
    else { this.config.syncLevel = '2-way'; this.config.defaultDirection = 'up' }
  }

  /**
   * S3a: mint a human-friendly generic entry code. Ambiguous glyphs (0/O, 1/I/L) are excluded so a
   * printed/QR-shared code is easy to type by hand. The value is persisted into
   * group.config.improvedSync.entryCode (server-side) and validated at credential issue (S3b).
   */
  generateEntryCode() {
    const alphabet = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789'
    let code = ''
    for (let i = 0; i < 8; i++) {
      code += alphabet.charAt(Math.floor(Math.random() * alphabet.length))
    }
    this.config.entryCode = code
    this.config.reusableEntryCode = true
    this.renderEntryCodeQr()
  }

  /**
   * Renders the generic entry code as a QR for the wizard scanner. Payload is the raw code string,
   * not JSON (claim tokens are JSON). Empty code renders nothing.
   */
  renderEntryCodeQr() {
    const code = (this.config.entryCode || '').trim()
    if (!code) { this.entryCodeQr = null; return }
    const qr = new (qrcode as any).default(0, 'H')
    qr.addData(code)
    qr.make()
    this.entryCodeQr = this.sanitizer.bypassSecurityTrustHtml(
      qr.createSvgTag({ cellSize: 6, margin: 2, cellColor: (_c, _r) => '' })
    )
  }

  async save() {
    if (!this.canSave) { return }
    this.saving = true
    try {
      // Only the sync settings go to the server; it keeps every other part of the group as stored and
      // retries if someone else saved the group meanwhile, so no _rev is needed here.
      await this.groupsService.updateSyncSettings(this.groupId, { ...this.config }, this.resetUserSyncSettings)
      // Latch after a successful flip so the UI immediately reflects irreversibility.
      this.initialMode = this.config.mode
      this.confirmIrreversible = false
      // One save, one reset. Leaving it ticked would silently re-reset every user on the next save,
      // and each reset that clears a scope is a full re-download on that teacher's tablet.
      this.resetUserSyncSettings = false
      this.confirmReset = false
      this.resetPreview = null
      this.errorHandler.handleError(_TRANSLATE('Sync setup saved.'))
    } catch (e) {
      this.errorHandler.handleError(_TRANSLATE('Could not save sync setup.'))
    }
    this.saving = false
  }

  // ── Sign-in codes: read, issue, replace, print ───────────────────────────────────────────────

  /** Who holds a code, who needs one, and which claim values collide. */
  async loadCodes() {
    this.codesBusy = true
    this.codesError = ''
    this.mintResult = null
    try {
      this.codes = await this.http.get(`/app/${this.groupId}/registration-codes`).toPromise()
      this.codePage = 0
      // Default the mint set to everyone EXCEPT people already on a device: a confirmed person has
      // claimed their account, so re-minting for them just risks handing a live code to the wrong
      // person. The operator can tick one back on (and gets the warning below when they do).
      this.excludedIds.clear()
      for (const user of (this.codes.users || [])) {
        if (user.confirmed) { this.excludedIds.add(user.userProfileId) }
      }
    } catch (e) {
      this.codesError = _TRANSLATE('Could not read the sign-in codes.')
    }
    this.codesBusy = false
  }

  /**
   * Issue codes. `reissueMode` rotates codes people already hold (the old code dies at once);
   * the ordinary round skips anyone who has one so printed slips keep working.
   */
  async issueCodes() {
    if (!this.codesAcknowledged || this.codesBusy) { return }
    // The visible, ticked, replaceable rows ARE the run. Never send an empty list: the server reads
    // an absent/empty userProfileIds as "everyone who needs one", so an empty target must not POST.
    const targetIds = this.mintTargets.map(user => user.userProfileId)
    if (!targetIds.length) { return }
    this.codesBusy = true
    this.codesError = ''
    try {
      this.mintResult = await this.http.post(`/app/${this.groupId}/registration-codes/mint`, {
        dryRun: false,
        userProfileIds: targetIds,
        replace: this.reissueMode,
        replaceUsed: this.reopenUsed,
        codeSource: this.useClaimFieldAsCode ? 'claimField' : 'minted',
        // Still sent as a server-side safety net, though `userProfileIds` already reflects them.
        rosterOnly: this.rosterOnly,
        locationId: this.locationFilterId || undefined
      }).toPromise()
      for (const entry of (this.mintResult.codes || [])) { entry.qr = this.renderClaimQr(entry.code) }
      this.codes = null
      this.codesAcknowledged = false
    } catch (e) {
      this.codesError = _TRANSLATE('Could not issue the sign-in codes.')
    }
    this.codesBusy = false
  }

  /**
   * A personal code as the QR the registration wizard reads.
   * Payload must be JSON `{"claim":...}`, else the wizard takes the generic entry-code path and refuses it.
   */
  claimQrPayload(code: string): string {
    return JSON.stringify({ claim: code, g: this.groupId })
  }

  renderClaimQr(code: string): SafeHtml {
    const qr = new (qrcode as any).default(0, 'H')
    qr.addData(this.claimQrPayload(code))
    qr.make()
    return this.sanitizer.bypassSecurityTrustHtml(
      qr.createSvgTag({ cellSize: 4, margin: 1, cellColor: (_c, _r) => '' })
    )
  }

  /** The @media print rules hide every control, so the browser's own dialog is the whole export path. */
  printCodes() { window.print() }

  /** What one of the four states is called on screen. */
  codeStateLabel(state: string): string {
    if (state === 'issued') { return _TRANSLATE('Given out, not used') }
    if (state === 'used') { return _TRANSLATE('Used') }
    if (state === 'revoked') { return _TRANSLATE('Revoked') }
    return _TRANSLATE('No code yet')
  }

  /** How many people a tab covers, so the counts are visible before the tab is opened. */
  codeStateCount(key: string): number {
    const rows = (this.codes && this.codes.users) || []
    if (key === 'all') { return rows.length }
    if (key === 'duplicate') { return rows.filter(user => user.duplicateClaimValue).length }
    return rows.filter(user => user.codeState === key).length
  }

  setCodeState(key: any) {
    this.codeState = key
    // Same reason as the text filter: a narrowed list that leaves the reader on page 7 reads as empty.
    this.codePage = 0
  }

  get filteredCodeUsers(): any[] {
    let rows = (this.codes && this.codes.users) || []
    if (this.codeState === 'duplicate') {
      rows = rows.filter(user => user.duplicateClaimValue)
    } else if (this.codeState !== 'all') {
      rows = rows.filter(user => user.codeState === this.codeState)
    }
    if (this.confirmedFilter === 'confirmed') { rows = rows.filter(user => user.confirmed) }
    else if (this.confirmedFilter === 'unconfirmed') { rows = rows.filter(user => !user.confirmed) }
    // rosterOnly and the location picker are mint TARGETING controls, but they must also narrow the
    // visible list, so what you see IS what a run will mint. Before this they only filtered the server
    // side, so the list showed everyone while the button acted on a different, smaller set.
    if (this.rosterOnly) { rows = rows.filter(user => user.fromRoster) }
    if (this.locationFilterId) { rows = rows.filter(user => (user.locationIds || []).includes(this.locationFilterId)) }
    const needle = this.codeFilter.trim().toLowerCase()
    if (!needle) { return rows }
    return rows.filter(user => [user.name, user.claimValue, user.place]
      .some(value => String(value || '').toLowerCase().includes(needle)))
  }

  /** Per-row mint toggle. Default is minted (not excluded); unticking adds to the skip set. */
  isMintSelected(user: any): boolean { return !this.excludedIds.has(user.userProfileId) }
  setMintSelected(user: any, selected: boolean) {
    if (selected) { this.excludedIds.delete(user.userProfileId) }
    else { this.excludedIds.add(user.userProfileId) }
  }
  /** Select-all / none over the currently VISIBLE rows, so a filter narrows what the toggle affects. */
  allVisibleSelected(): boolean {
    const rows = this.filteredCodeUsers
    return rows.length > 0 && rows.every(user => this.isMintSelected(user))
  }
  setAllVisible(selected: boolean) {
    for (const user of this.filteredCodeUsers) { this.setMintSelected(user, selected) }
  }

  get codePageCount(): number {
    return Math.max(1, Math.ceil(this.filteredCodeUsers.length / this.codePageSize))
  }

  get codePageRows(): any[] {
    const start = this.codePage * this.codePageSize
    return this.filteredCodeUsers.slice(start, start + this.codePageSize)
  }

  setCodeFilter(value: string) {
    this.codeFilter = value
    // A filter that leaves the reader on page 7 of a 2-page result looks like an empty result.
    this.codePage = 0
  }

  /** How many people already registered and were deliberately left alone. */
  heldBackUsedCount(result: any): number {
    return ((result && result.heldBack) || []).filter(entry => entry.reason === 'already_used').length
  }

  /**
   * Which code states a run may write over, mirroring the server (`registration-codes.js`, `replaceable`):
   * never-issued always; issued/revoked with reissueMode; used with reopenUsed.
   */
  private replaceableStates(): Set<string> {
    const states = new Set(['none'])
    if (this.reissueMode) { states.add('issued'); states.add('revoked') }
    if (this.reopenUsed) { states.add('used') }
    return states
  }

  /**
   * Exactly the people a run will mint for: the VISIBLE, filtered rows (`filteredCodeUsers` already
   * applies every on-screen filter) that are still ticked and in a replaceable state. The button acts on
   * this set and sends its ids to the server, so the filter you see and the run you get are one thing.
   */
  get mintTargets(): any[] {
    const states = this.replaceableStates()
    return this.filteredCodeUsers.filter(user =>
      !this.excludedIds.has(user.userProfileId) && states.has(user.codeState))
  }

  get codeTargetCount(): number { return this.mintTargets.length }

  private downloadCodeCsv(rows: any[], filename: string) {
    const csv = codeCsvText(rows)
    const url = URL.createObjectURL(new Blob([csv], { type: 'text/csv' }))
    const a = document.createElement('a')
    a.href = url
    a.download = filename
    a.click()
    URL.revokeObjectURL(url)
  }

  /** Save the just-minted codes as CSV, so a random-code run has a backup before the screen is left. */
  downloadMintedCsv() {
    const rows = (this.mintResult && this.mintResult.codes) || []
    if (rows.length) { this.downloadCodeCsv(rows, `codes-${this.groupId}.csv`) }
  }

  /**
   * Download EVERY live code in the group, plaintext, from the guarded server endpoint. A backup for an
   * admin who lost printed slips; a weaker posture than "shown once", which is why it is one explicit tap.
   */
  async downloadAllLiveCodes() {
    if (this.codesBusy) { return }
    this.codesBusy = true
    try {
      const res: any = await this.http.get(`/app/${this.groupId}/registration-codes/export`).toPromise()
      const rows = (res && res.codes) || []
      if (!rows.length) { this.codesError = _TRANSLATE('No live codes to back up.') }
      else { this.downloadCodeCsv(rows, `live-codes-${this.groupId}.csv`) }
    } catch (e) {
      this.codesError = _TRANSLATE('Could not export the codes.')
    }
    this.codesBusy = false
  }

  /**
   * Confirmed (already-registered) people the operator has ticked back INTO the mint set. Zero by
   * default; non-zero only after an explicit override, which is exactly when to warn — a live code
   * for someone who already claimed their account is the takeover risk the security audit closed.
   */
  get confirmedInMintSet(): number {
    if (!this.codes) { return 0 }
    return (this.codes.users || []).filter(user =>
      user.confirmed && !this.excludedIds.has(user.userProfileId)
    ).length
  }

}
