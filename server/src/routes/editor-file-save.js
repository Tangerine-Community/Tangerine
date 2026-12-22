const fs = require('fs-extra')
const path = require('path')
// Same singleton the express app uses — node caches the module, so the in-memory presence registry
// is shared, not a second copy.
const editorPresence = require('./editor-presence.js')
const { groupClientPath } = require('../util/safe-names.js')
const { writeFormsList } = require('../forms/forms-list.js')
const { policyCompiles } = require('../../../shared/identity/password-rule.js')
const log = require('tangy-log').log

// POST /editor/file/save — write an authoring file (a form's form.html, forms.json, app-config, …) to
// a group's client dir, guarded by the first-opener-wins presence lock and optimistic concurrency.
// Extracted from express-app.js so the logic is unit-testable in isolation. Behaviour is unchanged.
module.exports = async function (req, res) {
  const filePath = req.body.filePath
  // Finding 99: the group is whatever `permitOnGroupIf` authorized, NOT a body field. Reading
  // `req.body.groupId` here let `body.group` satisfy the gate while `body.groupId` steered the write
  // into another group. The gate and this write now read one value and cannot diverge.
  const groupId = req.authorizedGroupId
  const fileContents = req.body.fileContents
  const baseVersion = req.body.baseVersion // optional: mtimeMs the client last read
  const tabId = req.body.tabId // optional: per-tab id so a user's other tab is a distinct editor
  const user = req.user && req.user.name
  // Both segments come from the body and `app.param` does not govern them: without this guard `..`
  // walks out of the group tree and `fs.outputFile` creates directories on the way.
  let actualFilePath
  try {
    actualFilePath = groupClientPath(groupId, filePath)
  } catch (e) {
    return res.status(400).send({ status: 'error', error: 'invalid_path' })
  }
  // Every check below reads the path the write lands on, not the body spelling: `form.html/.`, `//`
  // and `./` inside the path write the same file and once skipped the comment check, the form lock
  // and the forms.json writer. groupClientPath has already proven groupId safe.
  const relPath = path.posix.relative(`/tangerine/groups/${groupId}/client`, actualFilePath)

  // The editor's form parser drops an HTML comment and everything after it in the same <template>,
  // so a form.html with one is refused, not stored to be lost on the next open (owner 2026-11-26).
  if (/(?:^|\/)form\.html$/.test(relPath) && String(fileContents).includes('<!--')) {
    return res.status(400).send({ status: 'error', error: 'html_comment_not_allowed' })
  }

  // Refuses an app-config.json whose passwordPolicy does not compile.
  if (relPath === 'app-config.json') {
    let config
    try { config = JSON.parse(fileContents) } catch (e) { config = null }
    if (config && typeof config.passwordPolicy === 'string' && !policyCompiles(config.passwordPolicy)) {
      return res.status(400).send({ status: 'error', error: 'password_policy_invalid' })
    }
  }

  // First-opener-wins soft lock on a form (`./<formId>/form.html`): touch the saver's presence first,
  // then reject if another user or tab opened it earlier and is still active.
  const formMatch = /(?:^|\/)(form-[^\/]+)\/form\.html$/.exec(relPath)
  const formId = formMatch ? formMatch[1] : null
  if (formId) {
    editorPresence.touch(user, groupId, formId, tabId)
    const primary = editorPresence.primaryEditor(groupId, formId)
    if (primary && (primary.user !== user || (primary.tabId || null) !== (tabId || null))) {
      return res.status(409).send({ status: 'locked', lockedBy: primary.user, lockedByTabId: primary.tabId, selfOtherTab: primary.user === user })
    }
  } else if (/(?:^|\/)forms\.json$/.test(relPath) && req.body.formsListMutation) {
    // A structural forms.json change (flagged formsListMutation) may only come from the group's primary
    // editor. A title-sync rewrite omits the flag and is covered by the per-form lock, so it is not blocked here.
    editorPresence.touch(user, groupId, null, tabId)
    const primary = editorPresence.primaryGroupEditor(groupId)
    if (primary && (primary.user !== user || (primary.tabId || null) !== (tabId || null))) {
      return res.status(409).send({ status: 'locked', scope: 'group', lockedBy: primary.user, lockedByTabId: primary.tabId, selfOtherTab: primary.user === user })
    }
  }

  // Optimistic concurrency: if the client told us which version it started from and the
  // file has changed since, refuse rather than clobber (covers concurrent forms.json edits
  // and any race the presence lock doesn't cover).
  if (baseVersion !== undefined && baseVersion !== null) {
    try {
      const stat = await fs.stat(actualFilePath)
      if (stat.mtimeMs > Number(baseVersion) + 1) {
        return res.status(409).send({ status: 'stale', currentVersion: stat.mtimeMs })
      }
    } catch (e) {
      // ENOENT: the file doesn't exist yet — nothing to clobber, fall through and create it. Any other
      // failure leaves the guard unable to answer, so the write is refused rather than made blind.
      if (e.code !== 'ENOENT') {
        log.error(`editor file save: could not stat ${actualFilePath} for the stale-write check: ${e.message}`)
        return res.status(500).send({ status: 'error', error: 'version_check_failed' })
      }
    }
  }

  if (/(?:^|\/)forms\.json$/.test(relPath)) {
    // One forms.json writer and one format (owner 2026-11-25): parse what the editor sent and let
    // forms-list.js write it, so no save adds or drops whitespace or lines.
    let forms
    try { forms = JSON.parse(fileContents) } catch (e) { forms = null }
    if (!Array.isArray(forms)) {
      return res.status(400).send({ status: 'error', error: 'forms_json_not_an_array' })
    }
    writeFormsList(actualFilePath, forms)
  } else {
    await fs.outputFile(actualFilePath, fileContents)
  }
  let version = null
  try {
    version = (await fs.stat(actualFilePath)).mtimeMs
  } catch (e) {
    // The file is written; only its version is unknown. version:null makes the next save skip the
    // stale-write check, so say so where an operator will see it.
    log.error(`editor file save: wrote ${actualFilePath} but could not read its version: ${e.message}`)
  }
  res.send({ status: 'ok', version })
}
