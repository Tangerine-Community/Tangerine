/**
 * Server-side enforcement of the pull scope: `docInPullScope` evaluates the same `$or` clauses as the client
 * (the shared `shared/sync/pull-selector.js`, not a re-implementation) per document before anything goes on the wire.
 */
const fs = require('fs-extra')
const path = require('path')
const { getPullSelector, docMatchesFlatClause } = require('../../../shared/sync/pull-selector.js')
const { pullAxesFromSync, emptyPullScope } = require('../../../shared/sync/resolve-pull-scope.js')
const { resolveUserSync } = require('../routes/device-credential-issue.js')
const { assertSafeGroupId } = require('../util/safe-names.js')
const { isNotFound, unavailable } = require('../util/couch-docs.js')
const log = require('tangy-log').log

const GROUP_CONTENT_DIR = '/tangerine/client/content/groups'

/**
 * `_design/*` holds map functions and the write validator, never user data; excluded so no clause can deliver one.
 */
function isServerOnlyDoc (doc) {
  return !doc || typeof doc._id !== 'string' || doc._id.startsWith('_design/')
}

/**
 * A form the group marks upload-only (`couchdbSyncSettings.pull === false`), enforced as a veto over the clauses because the
 * form-agnostic axes (createdBy, accessUserIds, collectedAt) would otherwise deliver it. Only an explicit `false` refuses:
 * absence is left alone so a device keeps its own profile. The test is on the setting, never the form id.
 */
function formIsNotPulled (doc, formInfos) {
  const formId = doc && doc.form && doc.form.id
  if (!formId) { return false }
  const formInfo = (formInfos || []).find(entry => entry && entry.id === formId)
  const settings = formInfo && formInfo.couchdbSyncSettings
  if (!settings) { return false }
  // Two settings refuse (the selector's per-form clause needs both `enabled` and `pull`), but only an explicit `false`:
  // an absent key is not a decision, and reading it as a refusal would cut a device off from its own profile.
  return settings.pull === false || settings.enabled === false
}

/**
 * Is this document inside the user's pull scope? `syncDetails` is what `resolveSyncDetails` returns.
 * The clauses are an `$or`, so one match is enough — exactly the semantics the client relies on.
 */
function docInPullScope (doc, syncDetails, appContextClient = 'client') {
  if (isServerOnlyDoc(doc)) { return false }
  // The form veto is about forms; a user's own profile (keyed on `_id`, one document per caller) is exempt, since it carries
  // her trust state and sync scope and must keep receiving corrections. `createdBy` is not exempt.
  const isOwnProfile = !!(syncDetails && syncDetails.createdByUserId &&
    doc && doc._id === syncDetails.createdByUserId)
  if (!isOwnProfile && formIsNotPulled(doc, syncDetails && syncDetails.formInfos)) { return false }
  const selector = getPullSelector(syncDetails, appContextClient)
  const clauses = (selector && selector.$or) || []
  return clauses.some(clause => docMatchesFlatClause(doc, clause))
}

function downloadByLocation (formInfo) {
  const settings = formInfo && formInfo.couchdbSyncSettings
  if (!settings || !settings.pull) { return formInfo }
  return { ...formInfo, couchdbSyncSettings: { ...settings, filterByLocation: true } }
}

/**
 * The group's form list, read from its own `forms.json` and never from the request (a device cannot declare pull-enabled forms).
 * A form set to Download is always by location, whatever its stored `filterByLocation` says.
 */
async function formInfosFor (groupId) {
  assertSafeGroupId(groupId)
  const file = path.join(GROUP_CONTENT_DIR, groupId, 'forms.json')
  try {
    const formInfos = await fs.readJson(file)
    return Array.isArray(formInfos) ? formInfos.map(downloadByLocation) : []
  } catch (e) {
    // No form list ⇒ no per-form clause. Combined with the fail-closed scope below this means the
    // user pulls their own records and nothing else, which is the safe direction.
    log.warn(`pull-scope: could not read ${file}: ${e.message || e}`)
    return []
  }
}

/**
 * Everything the selector needs for one user, resolved entirely server-side.
 */
async function resolveSyncDetails (groupId, userProfileId) {
  assertSafeGroupId(groupId)
  const formInfos = await formInfosFor(groupId)
  try {
    // The same answer the issue path, admin screen and sync session get (one resolver).
    const scope = pullAxesFromSync(userProfileId, await resolveUserSync(groupId, userProfileId))
    return { ...scope, formInfos }
  } catch (e) {
    // Only a MISSING profile fails closed to own-records. Any other failure is an outage, and a scope
    // answered from an outage is one the device banks a checkpoint against: thrown as a 503 instead,
    // so the caller refuses and the device retries.
    if (isNotFound(e)) {
      log.warn(`pull-scope: no profile ${userProfileId} in ${groupId}; own records only`)
      return { ...emptyPullScope(userProfileId), formInfos }
    }
    throw unavailable('sync_scope_unavailable', e)
  }
}

// `formIsNotPulled` is exported for the manifest route, which vetoes view rows (no body to hand `docInPullScope`); one definition of the veto.
module.exports = { docInPullScope, resolveSyncDetails, formInfosFor, isServerOnlyDoc, formIsNotPulled }
