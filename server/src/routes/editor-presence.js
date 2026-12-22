/* jshint esversion: 8, node: true */

/**
 * Editor collaboration presence: in-memory registry of who views a group and who edits which form,
 * with a first-opener-wins soft lock (only the primary editor may save). Keyed per browser tab (`tabId`),
 * since two tabs of one user share a session. Plain Map + heartbeat TTL prune; resets on restart.
 */

// Entry is considered stale (author navigated away / closed the tab) if no heartbeat has
// arrived within this window. Clients heartbeat every ~15s, so 40s tolerates a missed beat.
const TTL_MS = 40000
const { isGroupMember } = require('../middleware/permitted.js')

// key -> { user, tabId, groupId, formId, firstSeen, lastSeen }
const presence = new Map()

const keyFor = (groupId, formId, user, tabId) => `${groupId}::${formId || '-'}::${user}::${tabId || '-'}`

// Record/refresh a heartbeat. firstSeen is preserved across heartbeats so ordering
// ("who opened first") is stable for the duration of a continuous editing session.
function touch(user, groupId, formId, tabId) {
  if (!user || !groupId) return
  const key = keyFor(groupId, formId, user, tabId)
  const now = Date.now()
  const existing = presence.get(key)
  if (existing) {
    existing.lastSeen = now
  } else {
    presence.set(key, { user, tabId: tabId || null, groupId, formId: formId || null, firstSeen: now, lastSeen: now })
  }
}

// Explicitly drop a tab's presence (fired on unload via sendBeacon) so the next author
// can take over without waiting out the full TTL.
function release(user, groupId, formId, tabId) {
  if (!user || !groupId) return
  presence.delete(keyFor(groupId, formId, user, tabId))
}

// Remove entries that have gone stale. Called at the top of every read/write.
function prune() {
  const cutoff = Date.now() - TTL_MS
  for (const [key, entry] of presence) {
    if (entry.lastSeen < cutoff) presence.delete(key)
  }
}

// All active entries for a group.
function viewGroup(groupId) {
  prune()
  const out = []
  for (const entry of presence.values()) {
    if (entry.groupId === groupId) out.push(entry)
  }
  return out
}

// The lock holder for a form: the active editor (tab) with the earliest firstSeen. Ties
// broken by username then tabId for determinism. Returns { user, tabId }, or null if
// nobody is editing it.
function primaryEditor(groupId, formId) {
  if (!formId) return null
  prune()
  let winner = null
  for (const entry of presence.values()) {
    if (entry.groupId !== groupId || entry.formId !== formId) continue
    if (
      !winner ||
      entry.firstSeen < winner.firstSeen ||
      (entry.firstSeen === winner.firstSeen && entry.user < winner.user) ||
      (entry.firstSeen === winner.firstSeen && entry.user === winner.user && (entry.tabId || '') < (winner.tabId || ''))
    ) {
      winner = entry
    }
  }
  return winner ? { user: winner.user, tabId: winner.tabId } : null
}

// The lock holder for group-level writes (forms.json): the earliest active opener anywhere in the group.
// Same tie-breaking (firstSeen, user, tabId) as primaryEditor. Returns { user, tabId }.
function primaryGroupEditor(groupId) {
  if (!groupId) return null
  prune()
  let winner = null
  for (const entry of presence.values()) {
    if (entry.groupId !== groupId) continue
    if (
      !winner ||
      entry.firstSeen < winner.firstSeen ||
      (entry.firstSeen === winner.firstSeen && entry.user < winner.user) ||
      (entry.firstSeen === winner.firstSeen && entry.user === winner.user && (entry.tabId || '') < (winner.tabId || ''))
    ) {
      winner = entry
    }
  }
  return winner ? { user: winner.user, tabId: winner.tabId } : null
}

// Shape a group's presence for the forms listing + group header: who's just viewing the
// group, and per-form the primary editor plus everyone with it open. Usernames only here
// (indicators show people, not tabs).
function groupPresenceView(groupId) {
  const entries = viewGroup(groupId)
  const viewers = new Set()
  const forms = {}
  for (const entry of entries) {
    if (entry.formId) {
      const f = forms[entry.formId] || (forms[entry.formId] = { primary: null, editors: [] })
      if (!f.editors.includes(entry.user)) f.editors.push(entry.user)
    } else {
      viewers.add(entry.user)
    }
  }
  for (const formId of Object.keys(forms)) {
    const primary = primaryEditor(groupId, formId)
    forms[formId].primary = primary ? primary.user : null
  }
  // Group-level lock holder for forms.json mutations (add / reorder / archive / delete).
  return { viewers: Array.from(viewers), forms, primaryGroupEditor: primaryGroupEditor(groupId) }
}

// A compact per-group roster across ALL groups, for the groups listing badges.
function allGroupsView() {
  prune()
  const map = new Map()
  for (const entry of presence.values()) {
    const set = map.get(entry.groupId) || map.set(entry.groupId, new Set()).get(entry.groupId)
    set.add(entry.user)
  }
  return Array.from(map.entries()).map(([groupId, users]) => ({ groupId, users: Array.from(users) }))
}

// --- Express route handlers (mounted behind isAuthenticated, so req.user.name is trusted) ---

// The group is the one the route's gate checked (req.authorizedGroupId), never re-read from the body.
function heartbeat(req, res) {
  const user = req.user && req.user.name
  const groupId = req.authorizedGroupId
  const { formId, tabId } = req.body || {}
  touch(user, groupId, formId, tabId)
  const view = groupPresenceView(groupId)
  res.send({
    users: viewGroup(groupId).map(e => ({ user: e.user, formId: e.formId, firstSeen: e.firstSeen })),
    forms: view.forms,
    // Full { user, tabId } so the client can tell "someone else" from "me in another tab".
    primaryEditor: formId ? primaryEditor(groupId, formId) : null,
    // Owner of forms.json mutations (add / reorder / archive) regardless of the watched form.
    primaryGroupEditor: view.primaryGroupEditor
  })
}

function leave(req, res) {
  const user = req.user && req.user.name
  const groupId = req.authorizedGroupId
  const { formId, tabId } = req.body || {}
  release(user, groupId, formId, tabId)
  res.send({ status: 'ok' })
}

// run-5 #18: only the caller's own groups (the membership test belongsToGroup uses); super admin sees all.
// A group the caller is not in is never named, nor are its editors.
function listGroups(req, res) {
  res.send(allGroupsView().filter(g => isGroupMember(req.user, g.groupId)))
}

function getGroup(req, res) {
  res.send(groupPresenceView(req.params.groupId))
}

module.exports = {
  // helpers used by the save-guard in express-app.js
  touch,
  release,
  viewGroup,
  primaryEditor,
  primaryGroupEditor,
  // route handlers
  heartbeat,
  leave,
  listGroups,
  getGroup
}
