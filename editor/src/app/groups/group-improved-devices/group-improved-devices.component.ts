import { Component, OnInit } from '@angular/core';
import { ActivatedRoute, Router } from '@angular/router';
import { Breadcrumb } from './../../shared/_components/breadcrumb/breadcrumb.component';
import { GroupDevicesService } from '../services/group-devices.service';
import { _TRANSLATE } from 'src/app/shared/_services/translation-marker';
import { approvalRequest, bulkApprovalRequest, trustedLabelFor, unconfirmedLabelFor } from './trust-confirm';
import { AppDialogService } from 'src/app/shared/_services/app-dialog.service';
import { TangyErrorHandler } from 'src/app/shared/_services/tangy-error-handler.service';

/**
 * Improved-device listing: one card per inventory doc with its users and trust. Trust is per user;
 * actions write the server-only trust store and mirror into the device bindings.
 */
interface ScopeEntry {
  path: Array<{ level: string; value: string; label?: string }>
  direction?: 'up' | 'down' | 'both'
}
/**
 * FINDING 52 - a user with no improved device document at all. Same actions as a DeviceUser, but
 * there is no device to hang them on, so they get their own section.
 */
interface UnassignedUser {
  userProfileId: string
  username: string
  name: string
  trustState: string
  syncScope?: ScopeEntry[]
  syncScopeCount?: number
  syncCreatedByMe?: boolean
  openGroup?: boolean
}
interface DeviceUser {
  username: string
  userProfileId: string
  trustState: string
  issuedAt?: number
  // FINDING 52 - set when the last attempt on this device was REFUSED. A null issuedAt alongside it
  // means no credential has ever been issued here, i.e. the row is waiting for an admin.
  refusedReason?: string
  lastAttemptAt?: number
  // Improved SP1 — scope summary attached server-side (see improved-devices.js `list`).
  syncScope?: ScopeEntry[]
  syncScopeCount?: number
  syncCreatedByMe?: boolean
  openGroup?: boolean
  // Improved SP1 — per-user last server contact (issue/refresh) + count of records this user has
  // collected in the group (attached server-side).
  lastAccessAt?: number
  lastSync?: number
  recordCount?: number
}
interface ImprovedDevice {
  _id: string
  deviceId: string
  inventory: { androidVersion?: string; appVersion?: string; browserVersion?: string; webviewVersion?: string; lastSeen?: number }
  authorizedUsers: DeviceUser[]
  locked: boolean
  createdOn: number
}

@Component({
  standalone: false,
  selector: 'app-group-improved-devices',
  templateUrl: './group-improved-devices.component.html',
  styleUrls: ['./group-improved-devices.component.css']
})
export class GroupImprovedDevicesComponent implements OnInit {

  title = _TRANSLATE('Improved Devices')
  breadcrumbs: Array<Breadcrumb> = []
  groupId: string
  ready = false
  savingKey = ''
  devices: ImprovedDevice[] = []
  // FINDING 52 - users with no device document; loaded from the sibling endpoint.
  unassignedUsers: UnassignedUser[] = []
  unassignedTruncated = false
  unassignedTotal = 0
  unassignedLoaded = false
  unassignedLoading = false
  showUnassigned = false

  // Client-only listing controls: search, pagination, per-user multiselect.
  // Lock = 'locked' (reversible), Block = 'blocked' (wipes local data), Confirm = 'trusted'.
  filterText = ''
  page = 0
  pageSize = 10
  selectedUsers = new Set<string>()     // userProfileId of each checked user
  bulkBusy = false

  constructor(
    private route: ActivatedRoute,
    private router: Router,
    private groupDevicesService: GroupDevicesService,
    private errorHandler: TangyErrorHandler,
    private appDialog: AppDialogService
  ) { }

  async ngOnInit() {
    this.groupId = this.route.snapshot.params['groupId']
    this.breadcrumbs = [ <Breadcrumb>{ label: this.title, url: 'improved-devices' } ]
    await this.load()
  }

  async load() {
    try {
      this.devices = <ImprovedDevice[]>await this.groupDevicesService.listImprovedDevices(this.groupId) || []
    } catch (e) {
      this.errorHandler.handleError(_TRANSLATE('Could not load devices.'))
    }
    this.ready = true
  }

  /** Read the users with no device; called on the first expand of that section, never on page load. */
  async loadUnassigned() {
    this.unassignedLoading = true
    try {
      const unassigned = await this.groupDevicesService.listUnassignedUsers(this.groupId)
      this.unassignedUsers = <UnassignedUser[]>unassigned.users
      this.unassignedTotal = unassigned.total
      this.unassignedTruncated = unassigned.truncated
      this.unassignedLoaded = true
    } catch (e) {
      this.unassignedUsers = []
      this.errorHandler.handleError(_TRANSLATE('Could not load users with no device.'))
    }
    this.unassignedLoading = false
  }

  lastSeen(device: ImprovedDevice): string {
    const t = device.inventory && device.inventory.lastSeen
    return t ? new Date(t).toLocaleString() : ''
  }

  /** Per-user last server contact (credential issue/refresh), human-formatted; '' when never. */
  userLastAccess(user: DeviceUser): string {
    const t = user.lastAccessAt
    return t ? new Date(t).toLocaleString() : ''
  }

  /** Per-user last completed replication, human-formatted; '' when never. */
  userLastSync(user: DeviceUser): string {
    const t = user.lastSync
    return t ? new Date(t).toLocaleString() : ''
  }

  /**
   * One-line human summary of a user's sync scope for the device listing, e.g.
   * "2 locations · upload only · download own records" or "Upload only".
   */
  scopeSummary(user: DeviceUser | UnassignedUser): string {
    if (!user) { return '' }
    const count = user.syncScopeCount || (user.syncScope ? user.syncScope.length : 0)
    if (count === 0) {
      return user.syncCreatedByMe
        ? _TRANSLATE('Upload + download own records')
        : _TRANSLATE('Upload only')
    }
    const hasDown = this.downloadsByScope(user)
    const hasUp = (user.syncScope || []).some(e => e.direction === 'up' || e.direction === 'both')
    const dir = hasDown && hasUp ? _TRANSLATE('upload + download by location') : hasDown ? _TRANSLATE('download-only') : _TRANSLATE('upload only')
    const loc = count === 1 ? _TRANSLATE('1 location') : `${count} ${_TRANSLATE('locations')}`
    return user.syncCreatedByMe
      ? `${loc} · ${dir} · ${_TRANSLATE('download own records')}`
      : `${loc} · ${dir}`
  }

  /**
   * Status text for a confirmed user: upload + download by location only when the scope downloads a location.
   * @param user - a listed user with `syncScope`, `syncCreatedByMe` and `openGroup`
   * @returns the translated status label
   */
  trustedLabel(user: DeviceUser | UnassignedUser): string {
    return trustedLabelFor(user.syncScope, !!user.syncCreatedByMe, user.openGroup === true)
  }

  /** Status text for a listed user who is not confirmed, from the group's registration mode. */
  unconfirmedLabel(user: DeviceUser | UnassignedUser): string {
    return unconfirmedLabelFor(user.openGroup === true)
  }

  /** True when any scope entry downloads (direction `down` or `both`). */
  private downloadsByScope(user: DeviceUser | UnassignedUser): boolean {
    return (user.syncScope || []).some(e => e.direction === 'down' || e.direction === 'both')
  }

  /** Quick jump to this user's sync-scope screen (same route Device Users → user → sync-scope uses). */
  goToSyncScope(user: DeviceUser) {
    this.router.navigate(['/groups', this.groupId, 'deploy', 'device-users', user.userProfileId, 'sync-scope'])
  }

  /** Open this user's profile (the Device Users → user edit screen). */
  goToUserProfile(user: DeviceUser) {
    this.router.navigate(['/groups', this.groupId, 'deploy', 'device-users', user.userProfileId])
  }

  // --- search + pagination (client-side over the loaded set) ---------------

  /** Devices matching the search box: match on deviceId or any bound username (case-insensitive). */
  get filtered(): ImprovedDevice[] {
    const q = this.filterText.trim().toLowerCase()
    if (!q) { return this.devices }
    return this.devices.filter(d =>
      (d.deviceId || '').toLowerCase().includes(q) ||
      (d.authorizedUsers || []).some(u => (u.username || '').toLowerCase().includes(q))
    )
  }

  get totalPages(): number {
    return Math.max(1, Math.ceil(this.filtered.length / this.pageSize))
  }

  /** The current page of filtered devices. */
  get paged(): ImprovedDevice[] {
    const start = this.page * this.pageSize
    return this.filtered.slice(start, start + this.pageSize)
  }

  applyFilter(value: string) {
    this.filterText = value
    this.page = 0   // a new query invalidates the current page index
  }

  prevPage() { if (this.page > 0) { this.page-- } }
  nextPage() { if (this.page < this.totalPages - 1) { this.page++ } }

  /** Distinct userProfileIds across the filtered devices (a user may appear on several devices). */
  get filteredUserIds(): string[] {
    const ids = new Set<string>()
    for (const d of this.filtered) {
      for (const u of (d.authorizedUsers || [])) { ids.add(u.userProfileId) }
    }
    return [...ids]
  }

  // --- user multiselect (Lock / Block / Confirm) ----------------------------

  isUserSelected(userProfileId: string): boolean { return this.selectedUsers.has(userProfileId) }

  toggleUser(userProfileId: string) {
    if (this.selectedUsers.has(userProfileId)) { this.selectedUsers.delete(userProfileId) }
    else { this.selectedUsers.add(userProfileId) }
  }

  get selectedUserCount(): number { return this.selectedUsers.size }

  get allFilteredUsersSelected(): boolean {
    const ids = this.filteredUserIds
    return ids.length > 0 && ids.every(id => this.selectedUsers.has(id))
  }

  toggleSelectAllUsers() {
    const ids = this.filteredUserIds
    if (this.allFilteredUsersSelected) {
      for (const id of ids) { this.selectedUsers.delete(id) }
    } else {
      for (const id of ids) { this.selectedUsers.add(id) }
    }
  }

  clearSelection() { this.selectedUsers.clear() }

  // --- bulk user trust: Lock / Block / Confirm (all per USER) ---------------

  /**
   * Set trust on every selected user; the server enforces it on their next sync
   * ('locked' keeps local data, 'blocked' wipes it). Mirrors the state into device bindings in memory.
   */
  async bulkSetTrust(state: 'trusted' | 'unconfirmed' | 'locked' | 'blocked') {
    const ids = this.filteredUserIds.filter(id => this.selectedUsers.has(id))
    if (ids.length === 0) { return }
    const label = state === 'blocked' ? _TRANSLATE('Block') : state === 'locked' ? _TRANSLATE('Lock')
      : state === 'trusted' ? _TRANSLATE('Confirm') : _TRANSLATE('Set upload-only for')
    const request = bulkApprovalRequest(state, ids.map(id => {
      const u = this.listedUser(id)
      return { previous: u?.trustState, name: u?.username || id, syncScope: u?.syncScope }
    }))
    if (!await this.appDialog.confirm(`${label} ${ids.length} ${_TRANSLATE('user(s)')}?\n\n${request.message}`)) { return }

    this.bulkBusy = true
    let ok = 0, failed = 0
    for (const [i, userProfileId] of ids.entries()) {
      try {
        await this.groupDevicesService.setUserTrust(this.groupId, userProfileId, state, undefined, request.scopes[i])
        for (const d of this.devices) {
          const u = d.authorizedUsers.find(x => x.userProfileId === userProfileId)
          if (u) { u.trustState = state }
        }
        ok++
      } catch (e) { failed++ }
    }
    this.bulkBusy = false
    this.selectedUsers.clear()
    this.errorHandler.handleError(failed === 0
      ? `${ok} ${_TRANSLATE('user(s)')} ${_TRANSLATE('updated')}.`
      : `${ok} ${_TRANSLATE('updated')}, ${failed} ${_TRANSLATE('failed')}.`)
  }

  /**
   * Set one user's trust. Passing `device` also admits that device once, else a trusted user on a
   * credential-less device is still refused; optional because unassigned users have no row.
   */
  async setTrust(user: DeviceUser, state: 'trusted' | 'unconfirmed' | 'locked' | 'blocked', device?: any) {
    const request = approvalRequest(state, user.trustState, user.username, user.syncScope)
    if (request.message && !await this.askApproval(request, () => this.goToSyncScope(user))) { return }
    this.savingKey = user.userProfileId
    try {
      const deviceId = state === 'trusted' && device ? (device.deviceId || device._id) : undefined
      await this.groupDevicesService.setUserTrust(this.groupId, user.userProfileId, state, deviceId, request.syncScope)
      // Reflect immediately across every device this user appears on.
      for (const d of this.devices) {
        const u = d.authorizedUsers.find(x => x.userProfileId === user.userProfileId)
        if (u) { u.trustState = state }
      }
      this.errorHandler.handleError(_TRANSLATE(state === 'trusted'
        ? (deviceId
            ? 'User confirmed and this tablet admitted — it will start downloading on its next sync. Nothing to type on the device.'
            : 'User confirmed — two-way download enabled.')
        : state === 'blocked' ? 'User blocked — will be logged out and wiped on next sync.'
        : state === 'locked' ? 'User locked — will be logged out on next sync (data kept).'
        : 'User set to upload-only.'))
    } catch (e) {
      this.errorHandler.handleError(_TRANSLATE('Could not update two-way access.'))
    }
    this.savingKey = ''
  }

  // --- FINDING 52: users with no device -------------------------------------

  /**
   * Why a device row is waiting on an admin, in words an operator can act on. Empty when the last
   * attempt succeeded - the common case, and the one that must stay quiet.
   */
  refusalNote(user: DeviceUser): string {
    // A throw here aborts the whole change-detection pass, which blanks every binding on the
    // screen rather than just this row. Nothing on the screen is worth that.
    if (!user) { return '' }
    switch (user.refusedReason) {
      case 'registration_code_required':
        return _TRANSLATE('Refused: the group registration lock is on and this tablet presented no code. Confirm the user here, or give them a personal code.')
      case 'sign_in_required':
        return _TRANSLATE('Refused: this user is trusted but this tablet holds no credential. They must sign in with their central account, or scan a personal code.')
      case 'claim_already_used':
      case 'claim_already_used_sign_in':
        return _TRANSLATE('Refused: their registration code has already been used. Issue a new personal code, or have them sign in with their central account.')
      case 'user_locked':
      case 'user_blocked':
      case 'device_locked':
        return _TRANSLATE('Refused: locked or blocked by an administrator.')
      default:
        return user.refusedReason ? _TRANSLATE('Refused by the server.') : ''
    }
  }

  /** True when no credential has ever been issued to this user on this device. */
  neverIssued(user: DeviceUser): boolean { return !user || !user.issuedAt }

  get unassignedFiltered(): UnassignedUser[] {
    const q = this.filterText.trim().toLowerCase()
    if (!q) { return this.unassignedUsers }
    return this.unassignedUsers.filter(u =>
      (u.username || '').toLowerCase().includes(q) || (u.name || '').toLowerCase().includes(q))
  }

  /** Expand or collapse the no-device section; the first expand loads it. */
  async toggleUnassigned() {
    this.showUnassigned = !this.showUnassigned
    if (this.showUnassigned && !this.unassignedLoaded && !this.unassignedLoading) { await this.loadUnassigned() }
  }

  /** The listed row for a user id: a device user or an unassigned one. */
  private listedUser(userProfileId: string): DeviceUser | UnassignedUser | undefined {
    for (const d of this.devices) {
      const u = d.authorizedUsers.find(x => x.userProfileId === userProfileId)
      if (u) { return u }
    }
    return this.unassignedUsers.find(u => u.userProfileId === userProfileId)
  }

  /**
   * Approve (or otherwise set trust for) a user who has no device yet. Writes the same authoritative
   * per-user store the device rows write; nothing about this depends on a device existing. Their next
   * sync attempt then resolves against real trust instead of falling to the entry-code door.
   */
  async setUnassignedTrust(user: UnassignedUser, state: 'trusted' | 'unconfirmed' | 'locked' | 'blocked') {
    const request = approvalRequest(state, user.trustState, user.name || user.username, user.syncScope)
    if (request.message && !await this.askApproval(request, () => this.goToUnassignedSyncScope(user))) { return }
    this.savingKey = user.userProfileId
    try {
      await this.groupDevicesService.setUserTrust(this.groupId, user.userProfileId, state, undefined, request.syncScope)
      user.trustState = state
      this.errorHandler.handleError(state === 'trusted'
        ? _TRANSLATE('User confirmed. They still need a personal code or a central-account sign-in on the tablet itself.')
        : _TRANSLATE('Trust updated.'))
    } catch (e) {
      this.errorHandler.handleError(_TRANSLATE('Could not update two-way access.'))
    }
    this.savingKey = ''
  }

  goToUnassignedProfile(user: UnassignedUser) {
    this.router.navigate(['/groups', this.groupId, 'deploy', 'device-users', user.userProfileId])
  }

  /**
   * The confirm popup for one user. An approval (it carries the scope) also offers "Edit sync scope",
   * which goes to that user's Sync scope screen and approves nothing. True only for the confirm button.
   */
  private async askApproval(request: { message?: string, syncScope?: any }, editScope: () => void): Promise<boolean> {
    if (!request.syncScope) { return this.appDialog.confirm(request.message) }
    const answer = await this.appDialog.ask(request.message, { extraLabel: _TRANSLATE('Edit sync scope') })
    if (answer === 'extra') { editScope() }
    return answer === true
  }

  goToUnassignedSyncScope(user: UnassignedUser) {
    this.router.navigate(['/groups', this.groupId, 'deploy', 'device-users', user.userProfileId, 'sync-scope'])
  }
}
