import { _TRANSLATE } from 'src/app/shared/_services/translation-marker'

/**
 * Status text for a confirmed user: upload + download by location only when a scope entry downloads (`down` or `both`)
 * and the group is closed; an open group delivers own records only.
 * @param syncScope - the user's scope entries
 * @param syncCreatedByMe - whether the user gets their own records back
 * @param openGroup - true when the group's registration is open
 * @returns the translated status label
 */
export function trustedLabelFor(syncScope: Array<{ direction?: string }> | undefined, syncCreatedByMe: boolean, openGroup = false): string {
  if (!openGroup && (syncScope || []).some(e => e.direction === 'down' || e.direction === 'both')) { return _TRANSLATE('Confirmed — upload + download by location') }
  return syncCreatedByMe
    ? _TRANSLATE('Confirmed — upload + download own records')
    : _TRANSLATE('Confirmed — upload only')
}

/**
 * Status text for a user who is not confirmed: a closed group takes nothing from them, an open group takes uploads.
 * @param openGroup - true when the group's registration is open
 * @returns the translated status label
 */
export function unconfirmedLabelFor(openGroup: boolean): string {
  return openGroup ? _TRANSLATE('Not confirmed — upload only') : _TRANSLATE('Not confirmed — no upload or download')
}

/**
 * The question asked before a trust change that cuts a user off, or lets one back in, on every
 * device, or that turns sync on or off. Null only for a state this does not know.
 * @param openGroup - true when the group's registration is open; changes the Revoke question only
 */
export function trustConfirmText(state: string, previous: string | undefined, openGroup = false): string | null {
  if (state === 'locked') { return _TRANSLATE('Are you sure you want to temporarily lock this user on all devices?') }
  if (state === 'blocked') { return _TRANSLATE('Are you sure you want to permanently remove this user from all devices and wipe their data?') }
  if (state === 'trusted' && (previous === 'locked' || previous === 'blocked')) {
    return _TRANSLATE('Are you sure you want to unlock this person on all devices?')
  }
  // Owner 2026-11-20: Confirm and Revoke ask too.
  if (state === 'trusted') {
    return _TRANSLATE("Are you sure you want to confirm this user and make them a trusted account? Trusted accounts can download data, as shown below.")
  }
  if (state === 'unconfirmed') {
    return openGroup
      ? _TRANSLATE('Are you sure you want to revoke this user? Uploads and downloads stop. In an open group, they can upload again if they use "Sign in on this device" on the tablet. Their records stay on the tablet.')
      : _TRANSLATE('Are you sure you want to revoke this user? Nothing uploads or downloads until you confirm them again. Their records stay on the tablet.')
  }
  return null
}

interface ScopePathEntry { path: Array<{ level: string; value: string; label?: string }>; direction?: string }

/**
 * What the approve popup shows: `locations` is the scope the approval will write (by focused level);
 * `warning` says what the user will download: every record at the downloading locations, or only
 * their own records when no entry downloads ('down' or 'both').
 */
export function approvalSummary(name: string, syncScope: ScopePathEntry[]): { locations: string[], warning: string, downloads: boolean } {
  const focused = (syncScope || []).map(e => e.path[e.path.length - 1]).filter(Boolean)
  const locations = focused.map(f => `${f.level}: ${f.label || f.value}`)
  const downloads = (syncScope || []).some(e => e.direction === 'down' || e.direction === 'both')
  // A user with no name or username must still read as a person, never "null".
  const who = name && name !== 'null' && name !== 'undefined' ? name : _TRANSLATE('this user')
  const warning = downloads && focused.length > 0
    ? `${_TRANSLATE('Approving lets')} ${who} ${_TRANSLATE('download all records at')} ${focused.map(f => f.label || f.value).join(', ')} ${_TRANSLATE('and every level below.')}`
    : `${_TRANSLATE('Approving lets')} ${who} ${_TRANSLATE("download only their own records, never other people's.")}`
  return { locations, warning, downloads }
}

/**
 * ADR-125 D1: the popup message for a trust change, and the scope the request carries. Only an
 * APPROVAL (to `trusted` from anything but locked/blocked) carries a scope, and it is exactly the
 * scope the popup listed, so the store holds what the approver saw. An unlock keeps the stored scope.
 */
export function approvalRequest(state: string, previous: string | undefined, name: string, syncScope: ScopePathEntry[] | undefined, openGroup = false): { message: string, syncScope?: ScopePathEntry[] } {
  const question = trustConfirmText(state, previous, openGroup) || ''
  if (state !== 'trusted' || previous === 'locked' || previous === 'blocked') { return { message: question } }
  const scope = syncScope || []
  const { locations, warning, downloads } = approvalSummary(name, scope)
  const parts = [question]
  const label = downloads ? _TRANSLATE('Locations:') : _TRANSLATE('Locations (upload only):')
  if (locations.length > 0) { parts.push(`${label}\n${locations.join('\n')}`) }
  parts.push(warning)
  return { message: parts.join('\n\n'), syncScope: scope }
}

/**
 * The popup message and per-user scopes for one trust change on several users: each distinct
 * question once (unlock and approve differ by previous state), then every approval's warning.
 * @param users - in send order; `scopes[i]` is what the request for `users[i]` carries
 */
export function bulkApprovalRequest(state: string, users: Array<{ previous: string | undefined, name: string, syncScope: ScopePathEntry[] | undefined }>): { message: string, scopes: Array<ScopePathEntry[] | undefined> } {
  const requests = users.map(u => approvalRequest(state, u.previous, u.name, u.syncScope))
  const questions = Array.from(new Set(users.map(u => trustConfirmText(state, u.previous)).filter(Boolean)))
  const warnings = users.map((u, i) => requests[i].syncScope && approvalSummary(u.name, requests[i].syncScope).warning).filter(Boolean)
  return { message: [...questions, ...warnings].join('\n\n'), scopes: requests.map(r => r.syncScope) }
}
