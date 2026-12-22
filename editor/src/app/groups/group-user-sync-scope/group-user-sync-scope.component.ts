import { Component, OnInit } from '@angular/core';
import { ActivatedRoute } from '@angular/router';
import { DomSanitizer, SafeHtml } from '@angular/platform-browser';
import * as qrcode from 'qrcode-generator-es6';
import { Loc } from 'tangy-form/util/loc.js';
import { Breadcrumb } from './../../shared/_components/breadcrumb/breadcrumb.component';
import { GroupsService } from '../services/groups.service';
import { GroupDevicesService } from '../services/group-devices.service';
import { TangyFormService } from './../../tangy-forms/tangy-form.service';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import { approvalRequest, trustedLabelFor, unconfirmedLabelFor } from '../group-improved-devices/trust-confirm';
import { TangyErrorHandler } from 'src/app/shared/_services/tangy-error-handler.service';
import { AppDialogService } from 'src/app/shared/_services/app-dialog.service';

/**
 * Per-user sync-scope assignment: a cascading picker over every location list that writes
 * `syncScope` entries. An entry must land on a leaf (no children), since lists can be ragged.
 */
interface ScopeEntry {
  locationListId: string
  // `label` is stored alongside value so the read-only scope shown to a claiming user (and any
  // consumer without this location list) renders the human label instead of the raw location id.
  path: Array<{ level: string; value: string; label?: string }>
  direction: 'up' | 'down' | 'both'
  // Per-location opt-in (default off): also pull records whose `collectedAt` is under this
  // location (substitute-coach case); matches the provenance field, not `doc.location`.
  collectedAt?: boolean
}

@Component({
  standalone: false,
  selector: 'app-group-user-sync-scope',
  templateUrl: './group-user-sync-scope.component.html',
  styleUrls: ['./group-user-sync-scope.component.css']
})
export class GroupUserSyncScopeComponent implements OnInit {

  title = _TRANSLATE('Sync Scope')
  breadcrumbs: Array<Breadcrumb> = []
  ready = false
  saving = false
  groupId: string
  responseId: string
  profileDoc: any
  // Which user this sync scope is for — shown as a header so the admin isn't editing scope blind.
  userLabel = ''
  entries: ScopeEntry[] = []

  // Improved SP1 (D50) — per-user trust, as the server-only trust store holds it.
  trustState: 'trusted' | 'unconfirmed' | 'locked' | 'blocked' = 'unconfirmed'
  savingTrust = false

  // Personal single-use registration QR (Door B). The token lives in the server-only trust store,
  // never in the client-replicated profile; read/mint/revoke go through GroupDevicesService.
  personalToken = ''
  personalTokenActive = false
  // New QRs are always one-time (owner 2026-11-19: a second tablet uses the central login).
  // `personalTokenReusable` only reports a QR minted reusable before that; it keeps working.
  // `personalTokenRevoked` distinguishes an admin-killed QR from a one-time QR merely used up.
  personalTokenReusable = false
  personalTokenRevoked = false
  personalQr: SafeHtml = null
  savingToken = false

  // Central tablet-login account for this profile (server-only store); grants no data rights.
  // The `account*` fields mirror server status; the `draftAccount*` fields back the create/reset form.
  accountExists = false
  accountUsername = ''
  accountActive = true
  accountMustChange = false
  draftAccountUsername = ''
  draftAccountPassword = ''
  savingAccount = false

  // Location lists (both the legacy single list and locations/ folder lists).
  lists: any[] = []
  flatByList: { [listId: string]: any[] } = {}
  selectedListId = ''
  levels: string[] = []
  // Cascading selection: selection[levelIndex] = chosen location id at that level.
  selection: string[] = []

  // Draft controls for the new entry.
  draftDirection: 'up' | 'down' | 'both' = 'up'
  draftCollectedAt = false
  // When >= 0, the draft picker is EDITING an existing entry in place (Add becomes Update) rather
  // than appending — so an admin can change a location/direction without remove-then-re-add.
  editingIndex = -1

  // Improved SP1 (foundation step 3) — admin-only "records created by me" toggle (default ON). When
  // ON, a trusted user always pulls (and may push) records they created regardless of location — the
  // own-record recovery axis (`createdBy`). Admin may disable to give the user pure location scope.
  syncCreatedByMe = true
  openGroup = false
  // True only when the admin moved the toggle. The value is sent only then: writing the resolved
  // value back would turn every saved user into a per-user override and stop the group cascade.
  syncCreatedByMeTouched = false

  constructor(
    private route: ActivatedRoute,
    private groupsService: GroupsService,
    private groupDevicesService: GroupDevicesService,
    private tangyFormService: TangyFormService,
    private errorHandler: TangyErrorHandler,
    private sanitizer: DomSanitizer,
    private appDialog: AppDialogService
  ) { }

  /** Status text for this user when confirmed, from the scope and own-records toggle on screen. */
  trustedLabel(): string {
    return trustedLabelFor(this.entries, this.syncCreatedByMe, this.openGroup)
  }

  /** Status text for this user when not confirmed, from the group's registration mode. */
  unconfirmedLabel(): string {
    return unconfirmedLabelFor(this.openGroup)
  }

  /**
   * Load the stored scope, own-records toggle and open-group flag from the server answer.
   * @param sync - `{ syncScope, syncCreatedByMe, openGroup }` from getUserSync
   */
  applyUserSync(sync: { syncScope: any[], syncCreatedByMe: boolean, openGroup?: boolean }) {
    this.entries = Array.isArray(sync.syncScope) ? sync.syncScope : []
    this.syncCreatedByMe = sync.syncCreatedByMe !== false
    this.openGroup = sync.openGroup === true
  }

  /** Best human label for the profile: display name / name input, else username, else the id. */
  deriveUserLabel(profile: any): string {
    try {
      const inputs = (profile.items || []).reduce((acc, it) => acc.concat(it.inputs || []), [])
      for (const field of ['display_name', 'name', 'username', 'first_name']) {
        const input = inputs.find(i => i && i.name === field && i.value != null && String(i.value).trim() !== '')
        if (input) { return String(input.value).trim() }
      }
    } catch (e) { /* fall through */ }
    return profile.username || this.responseId || ''
  }

  async ngOnInit() {
    this.groupId = this.route.snapshot.params['groupId']
    this.responseId = this.route.snapshot.params['responseId']
    // Breadcrumb reflects the sync-configuration path this screen belongs to: Conf. Sync (sync setup)
    // › Improved Devices › Device User. URLs are relative to the group `deploy` context the breadcrumb
    // component bakes in; Conf. Sync lives under `configure`, reached via `../configure/sync-setup`.
    this.breadcrumbs = [
      <Breadcrumb>{ label: _TRANSLATE('Conf. Sync'), url: `#/groups/${this.groupId}/configure/sync-setup` },
      <Breadcrumb>{ label: _TRANSLATE('Improved Devices'), url: `#/groups/${this.groupId}/configure/sync/improved-devices` },
      <Breadcrumb>{ label: _TRANSLATE('Device User'), url: `#/groups/${this.groupId}/deploy/device-users/${this.responseId}` }
    ]
    try {
      const lists: any = await this.groupsService.getLocationLists(this.groupId)
      this.lists = Array.isArray(lists) ? lists : []
      for (const list of this.lists) {
        this.flatByList[list.id] = (Loc.flatten(list).locations) || []
      }
      if (this.lists.length > 0) { this.selectList(this.lists[0].id) }

      // Device-user profiles live in the editor's response store (/group-responses/read), NOT the
      // raw /api/:groupId/:docId doc route — read them the same way the rest of the editor does.
      this.tangyFormService.initialize(this.groupId)
      this.profileDoc = await this.tangyFormService.getResponse(this.responseId)
      if (!this.profileDoc) {
        this.errorHandler.handleError(_TRANSLATE('Could not load user profile.'))
        return
      }
      this.userLabel = this.deriveUserLabel(this.profileDoc)
      // Scope and "records created by me" come from the server-only store, not the client-writable
      // profile. Best-effort: fall back to the profile field only if the store read fails.
      try {
        this.applyUserSync(await this.groupDevicesService.getUserSync(this.groupId, this.responseId))
      } catch (e) {
        this.entries = Array.isArray(this.profileDoc.syncScope) ? this.profileDoc.syncScope : []
        this.syncCreatedByMe = this.profileDoc.syncCreatedByMe !== false
      }
      // Trust is read from the server-only authoritative store (NOT the client-writable profile,
      // whose syncTrustState can be shadowed by a client push). Best-effort: fall back to unconfirmed.
      try {
        this.trustState = await this.groupDevicesService.getUserTrust(this.groupId, this.responseId)
      } catch (e) {
        this.trustState = 'unconfirmed'
      }
      // S3d Door B — hydrate the personal-token state from the server-only store (the server lazily
      // migrates + strips any legacy profile-stamped token). Best-effort: fall back to no token.
      try {
        const tok = await this.groupDevicesService.getPersonalToken(this.groupId, this.responseId)
        this.personalToken = tok.token
        this.personalTokenActive = !!tok.token && tok.active
        this.personalTokenReusable = tok.reusable
        this.personalTokenRevoked = tok.revoked
      } catch (e) {
        this.personalToken = ''
        this.personalTokenActive = false
        this.personalTokenReusable = false
        this.personalTokenRevoked = false
      }
      this.renderPersonalQr()
      // S3e — hydrate the central tablet-login account status (server-only store). Best-effort.
      await this.loadAccount()
      this.ready = true
    } catch (e) {
      this.errorHandler.handleError(_TRANSLATE('Could not load user profile or locations.'))
    }
  }

  selectList(listId: string) {
    this.selectedListId = listId
    const list = this.lists.find(l => l.id === listId)
    this.levels = list ? (list.locationsLevels || []) : []
    this.selection = []
  }

  /** Options at a cascading level: children of the selected parent (or roots at level 0). */
  optionsForLevel(levelIndex: number): any[] {
    const flat = this.flatByList[this.selectedListId] || []
    const level = this.levels[levelIndex]
    const parentId = levelIndex === 0 ? 'root' : this.selection[levelIndex - 1]
    if (!parentId) { return [] }
    return flat.filter(l => l.level === level && l.parent === parentId)
  }

  onSelectLevel(levelIndex: number) {
    // Clear any deeper selections when a higher level changes.
    this.selection = this.selection.slice(0, levelIndex + 1)
  }

  /** The deepest node the admin has actually chosen, or '' when nothing is chosen yet. */
  private get focusedId(): string {
    for (let i = this.selection.length - 1; i >= 0; i--) {
      if (this.selection[i]) { return this.selection[i] }
    }
    return ''
  }

  /**
   * True once the chosen node has no children. Not a depth test: lists may be ragged.
   */
  get selectionIsComplete(): boolean {
    const id = this.focusedId
    if (!id) { return false }
    const flat = this.flatByList[this.selectedListId] || []
    return !flat.some(l => l.parent === id)
  }

  /** Build the ancestry path (root→focused) for the deepest selected node. */
  private buildPath(): Array<{ level: string; value: string }> | null {
    const flat = this.flatByList[this.selectedListId] || []
    const focusedId = this.focusedId
    if (!focusedId) { return null }
    const path: Array<{ level: string; value: string; label?: string }> = []
    let cursor = flat.find(l => l.id === focusedId)
    while (cursor && cursor.id !== 'root') {
      path.unshift({ level: cursor.level, value: cursor.id, label: cursor.label })
      cursor = flat.find(l => l.id === cursor.parent)
    }
    return path.length > 0 ? path : null
  }

  addEntry() {
    const path = this.buildPath()
    if (!path) {
      this.errorHandler.handleError(_TRANSLATE('Choose a location first.'))
      return
    }
    // The button is disabled short of a leaf; this repeats the rule because a scope that names a
    // whole branch reaches sync as a much wider assignment than the admin read off the screen.
    if (!this.selectionIsComplete) {
      this.errorHandler.handleError(_TRANSLATE('Choose a location first.'))
      return
    }
    const entry: ScopeEntry = { locationListId: this.selectedListId, path, direction: this.draftDirection, collectedAt: this.draftCollectedAt }
    if (this.editingIndex >= 0) {
      // Replace the entry being edited in place (no remove-then-add).
      this.entries = this.entries.map((e, idx) => idx === this.editingIndex ? entry : e)
    } else {
      this.entries = [...this.entries, entry]
    }
    this.cancelEdit()
  }

  /**
   * Load an existing entry back into the draft picker so the admin can change its location or
   * direction/collectedAt in place. Rebuilds the cascading selection from the entry's path.
   */
  editEntry(i: number) {
    const entry = this.entries[i]
    if (!entry) { return }
    this.selectList(entry.locationListId)
    this.selection = (entry.path || []).map(node => node.value)
    this.draftDirection = entry.direction
    this.draftCollectedAt = !!entry.collectedAt
    this.editingIndex = i
  }

  /** Discard the in-progress edit/add and reset the draft picker. */
  cancelEdit() {
    this.selection = []
    this.draftDirection = 'up'
    this.draftCollectedAt = false
    this.editingIndex = -1
  }

  /** Change one existing entry's direction inline (up-only vs two-way) without reopening the picker. */
  setEntryDirection(i: number, direction: 'up' | 'down' | 'both') {
    this.entries = this.entries.map((e, idx) => idx === i ? { ...e, direction } : e)
  }

  removeEntry(i: number) {
    if (this.editingIndex === i) { this.cancelEdit() }
    this.entries = this.entries.filter((_, idx) => idx !== i)
  }

  labelFor(entry: ScopeEntry): string {
    if (!entry.path || entry.path.length === 0) { return '' }
    const focused = entry.path[entry.path.length - 1]
    const flat = this.flatByList[entry.locationListId] || []
    const node = flat.find(n => n.id === focused.value)
    return `${focused.level}: ${node ? node.label : focused.value}`
  }

  listNameFor(entry: ScopeEntry): string {
    const list = this.lists.find(l => l.id === entry.locationListId)
    return list ? (list.name || list.id) : entry.locationListId
  }

  /**
   * Admin activation (D50): set the user's trust in the server-only trust store, which every sync gate
   * reads. Persisted immediately, so it takes effect on the user's next sync without a separate Save.
   */
  async setTrust(state: 'trusted' | 'unconfirmed' | 'blocked') {
    // Same question as Confirm / Revoke on the Improved Devices screen (owner 2026-11-20).
    const request = approvalRequest(state, this.trustState, this.userLabel, this.entries, this.openGroup)
    if (request.message && !await this.ask(request.message)) { return }
    this.savingTrust = true
    try {
      // responseId is the profile doc _id, which is the userProfileId.
      await this.groupDevicesService.setUserTrust(this.groupId, this.responseId, state, undefined, request.syncScope)
      const fresh = await this.tangyFormService.getResponse(this.responseId)
      if (fresh) { this.profileDoc = fresh }
      this.trustState = state
      this.errorHandler.handleError(_TRANSLATE(state === 'trusted'
        ? 'User confirmed — two-way download enabled.'
        : state === 'blocked' ? 'User blocked.' : 'User set to upload-only.'))
    } catch (e) {
      this.errorHandler.handleError(_TRANSLATE('Could not update two-way access.'))
    }
    this.savingTrust = false
  }

  /**
   * Mint or re-mint the personal registration token and render its QR. Persisted immediately;
   * re-minting rotates the value so the old QR stops working.
   */
  async mintPersonalToken() {
    const question = this.personalToken
      ? _TRANSLATE('If you re-mint the QR code, the previous code for this user will no longer work. Are you sure you want to continue?')
      : _TRANSLATE('Are you sure you want to create a new personal QR code for this user?')
    if (!await this.ask(question)) { return }
    this.savingToken = true
    try {
      // The token is generated + stored SERVER-SIDE (server-only store); the editor only renders the
      // returned value as a QR. Re-minting rotates the value AND re-activates + clears any revoke.
      const tok = await this.groupDevicesService.mintPersonalToken(this.groupId, this.responseId, false)
      this.personalToken = tok.token
      this.personalTokenActive = true
      this.personalTokenReusable = tok.reusable
      this.personalTokenRevoked = false
      this.renderPersonalQr()
      this.errorHandler.handleError(_TRANSLATE('Personal QR minted. It works once — re-mint to reissue.'))
    } catch (e) {
      this.errorHandler.handleError(_TRANSLATE('Could not mint personal QR.'))
    }
    this.savingToken = false
  }

  /** S3d Door B — revoke the personal token (a hard kill for everyone; re-mint to reissue). */
  async revokePersonalToken() {
    if (!await this.ask(_TRANSLATE('Are you sure you want to revoke this personal QR code? It will stop working.'))) { return }
    this.savingToken = true
    try {
      await this.groupDevicesService.revokePersonalToken(this.groupId, this.responseId)
      this.personalTokenActive = false
      this.personalTokenRevoked = true
      this.renderPersonalQr()
      this.errorHandler.handleError(_TRANSLATE('Personal QR revoked.'))
    } catch (e) {
      this.errorHandler.handleError(_TRANSLATE('Could not revoke personal QR.'))
    }
    this.savingToken = false
  }

  /**
   * Render the active personal token as a QR. Payload is JSON `{"claim":<token>,"g":<groupId>}` so
   * the wizard's scanner can distinguish a personal claim token from a plain group entry code
   * (raw string). Inactive/absent token ⇒ nothing rendered.
   */
  renderPersonalQr() {
    if (!this.personalToken || !this.personalTokenActive) { this.personalQr = null; return }
    const payload = JSON.stringify({ claim: this.personalToken, g: this.groupId })
    const qr = new (qrcode as any).default(0, 'H')
    qr.addData(payload)
    qr.make()
    this.personalQr = this.sanitizer.bypassSecurityTrustHtml(
      qr.createSvgTag({ cellSize: 6, margin: 2, cellColor: (_c, _r) => '' })
    )
  }

  /** S3e — load the central tablet-login account status for this profile (best-effort). */
  async loadAccount() {
    try {
      const a = await this.groupDevicesService.getAccount(this.groupId, this.responseId)
      this.accountExists = !!a.exists
      this.accountUsername = a.username || ''
      this.accountActive = a.active !== false
      this.accountMustChange = a.mustChangePassword === true
      this.draftAccountUsername = this.accountUsername
    } catch (e) {
      this.accountExists = false
      this.accountUsername = ''
    }
    this.draftAccountPassword = ''
  }

  /**
   * S3e (D66) — create or replace the central tablet-login account (username + initial password).
   * The account is flagged force-change-on-first-login; it authenticates a first online login only —
   * it grants no rights, and data access still depends on this user's trust + scope.
   */
  async createAccount() {
    const uname = (this.draftAccountUsername || '').trim()
    if (!uname) { this.errorHandler.handleError(_TRANSLATE('Enter a username.')); return }
    // The password field must hold the new / temporary password before anything is asked or sent.
    if (!(this.draftAccountPassword || '').trim()) { this.errorHandler.handleError(_TRANSLATE('Enter a password.')); return }
    if (!await this.ask(this.accountExists
      ? _TRANSLATE('Are you sure you want to update this tablet login? The user must change this password the next time they log in.')
      : _TRANSLATE('Are you sure you want to create a tablet login for this user? They must change this password the next time they log in.'))) { return }
    // No length rule here on purpose: the group's password policy is judged by the server only.
    this.savingAccount = true
    try {
      await this.groupDevicesService.createAccount(this.groupId, this.responseId, uname, this.draftAccountPassword)
      await this.loadAccount()
      this.errorHandler.handleError(_TRANSLATE('Tablet login account saved. The user must change this password on first login.'))
    } catch (e) {
      // The server answers with the same cascade the tablet obeys: this group's app-config
      // passwordPolicy, then T_PASSWORD_POLICY, then the shipped default. Report its verdict rather
      // than guessing at one here.
      const reason = e && e.error && e.error.error
      // The username verdict now arrives as a sentence that names the character that refused it
      // (finding 85(b)), so this screen stops holding its own copy of the rule in words -- the copy
      // here still claimed "letters" while the server refused an accented one.
      const named = e && e.error && e.error.message
      this.errorHandler.handleError(
        e && e.status === 409 ? _TRANSLATE('That username is already used by another account in this group.')
        : reason === 'password_too_short' ? _TRANSLATE('Enter a password.')
        : reason === 'password_policy' ? _TRANSLATE("That password does not meet this group's password policy.")
        : (reason === 'username_required' || reason === 'username_invalid') && named ? named
        : _TRANSLATE('Could not save the tablet login account.'))
    }
    this.savingAccount = false
  }

  /**
   * Reset the account password: force a change at the next online login, nothing else.
   * Deliberately does not send the form's password field, which is shared with "Update account".
   */
  async resetAccount() {
    if (!await this.ask(_TRANSLATE('Are you sure you want to ask the user to reset their password? They will do this the next time they log in.'))) { return }
    this.savingAccount = true
    try {
      await this.groupDevicesService.resetAccount(this.groupId, this.responseId)
      await this.loadAccount()
      this.errorHandler.handleError(_TRANSLATE('Password reset — the user will be asked to set a new password on their next online login.'))
    } catch (e) {
      this.errorHandler.handleError(_TRANSLATE('Could not reset the password.'))
    }
    this.savingAccount = false
  }

  /** Every action on this screen asks first (owner 2026-11-20). One seam so specs can answer it. */
  ask(question: string): Promise<boolean> {
    return this.appDialog.confirm(question)
  }

  async save() {
    this.saving = true
    try {
      // Scope goes to the server-only store, not the user-profile doc, so a client push cannot shadow it.
      // `undefined` means "no opinion" and leaves the stored state alone -- see syncCreatedByMeTouched.
      await this.groupDevicesService.setUserSync(this.groupId, this.responseId, this.entries,
        this.syncCreatedByMeTouched ? this.syncCreatedByMe : undefined)
      this.errorHandler.handleError(_TRANSLATE('Sync scope saved.'))
    } catch (e) {
      this.errorHandler.handleError(_TRANSLATE('Could not save sync scope.'))
    }
    this.saving = false
  }

}
