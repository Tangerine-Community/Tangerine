/**
 * The only way this add-on talks to the server.
 *
 * Everything goes through the `roster` module's API. The add-on never writes documents or location
 * lists directly -- that is what keeps every rule in one place and every change audited, and it is what
 * lets a headless OneRoster feed reuse this exact contract later.
 */

import { groupIdFromUrl } from '../../../../../util/module-ui-helpers.js'

export const ROSTER_SCHEMA_VERSION = '1.0'

/**
 * The group id from the editor URL (#/groups/<group>/... or /editor-modules/<group>/...), read with the
 * helper every module screen shares. '' when there is none: callers print it.
 */
export function currentGroupId () {
  return groupIdFromUrl(window.location.href) || ''
}

function base (groupId) {
  return `/api/v1/${groupId || currentGroupId()}/roster`
}

async function request (path, { method = 'GET', body, groupId } = {}) {
  const response = await fetch(`${base(groupId)}${path}`, {
    method,
    credentials: 'same-origin',
    headers: body ? { 'Content-Type': 'application/json' } : undefined,
    body: body ? JSON.stringify(body) : undefined
  })

  let payload = null
  try {
    payload = await response.json()
  } catch (error) {
    // A non-JSON body means we hit something other than the module -- usually a login redirect.
    throw new Error(
      response.status === 401 || response.status === 403
        ? 'Not signed in, or no access to this group. Reload the editor and sign in again.'
        : `The server returned ${response.status} without a JSON body. Is the "roster" module enabled?`
    )
  }

  if (!response.ok && !payload) {
    throw new Error(`Request failed with ${response.status}.`)
  }

  // A throttled request is the one non-ok status that must NOT be handed back as a payload: the server
  // budgets these routes per user (they scan the whole group), and the caller would otherwise render an
  // empty report as if the import had found nothing. Every other coded 4xx is still returned, because the
  // tabs render those bodies themselves -- a validation refusal is a result, not an error.
  if (response.status === 429) {
    throw new Error((payload && payload.message) || 'Too many roster requests. Wait a few minutes.')
  }

  return payload
}

const POLL_MS = 3000
const POLL_FAILURES_TOLERATED = 5

/**
 * An import, run in the background on the server (owner, 2026-11-03: a long Apply showed a 500 on prod while
 * the page waited). The POST answers at once with a job; this keeps checking until the import is done and
 * hands back exactly what a direct call returns, so a proxy timeout can no longer cut off an Apply that is
 * still running. An older server that ignores `background` answers directly, and that answer is returned.
 */
async function requestInBackground (path, body, groupId) {
  const started = await request(path, { method: 'POST', groupId, body: Object.assign({}, body, { background: true }) })
  if (!started || !started.jobId) return started
  let failures = 0
  for (;;) {
    await new Promise(resolve => setTimeout(resolve, POLL_MS))
    let job
    try {
      job = await request(`/jobs/${encodeURIComponent(started.jobId)}`, { groupId })
    } catch (error) {
      // A dropped connection or a proxy page in place of JSON: the import is still running on the server.
      if (++failures > POLL_FAILURES_TOLERATED) throw error
      continue
    }
    failures = 0
    if (job && job.status === 'running') continue
    if (job && job.status === 'done') return job.result
    throw new Error((job && job.message) || 'Lost track of this import. Check the result before running it again.')
  }
}

/**
 * Poll the access update the group's last applied import left running until it has ended.
 *
 * @returns {Promise<object>} `{status: 'done'|'failed'|'none', result?, message?}`
 */
export async function waitForAccessUpdate (groupId) {
  let failures = 0
  for (;;) {
    let update
    try {
      update = await request('/access-update', { groupId })
    } catch (error) {
      if (++failures > POLL_FAILURES_TOLERATED) throw error
      await new Promise(resolve => setTimeout(resolve, POLL_MS))
      continue
    }
    failures = 0
    if (!update || update.status !== 'running') return update
    await new Promise(resolve => setTimeout(resolve, POLL_MS))
  }
}

/** Liveness check. Also the quickest way to tell whether the module is enabled at all. */
export function status (groupId) {
  return request('/status', { groupId })
}

/**
 * Send canonical rows.
 *
 * `dryRun` defaults true on the server as well, so a mistake here cannot write.
 */
export function postEntity (entity, rows, options = {}, groupId) {
  const path = { org: '/schools' }[entity] || `/${entity}`
  return request(path, {
    method: 'POST',
    groupId,
    body: { rosterSchemaVersion: ROSTER_SCHEMA_VERSION, entity, rows, options }
  })
}

/** Export the stored list back out as canonical rows. */
export function getSchools (groupId) {
  return request('/schools', { groupId })
}

/** Install or heal the server-side write guard for this group. */
export function installGuard (groupId) {
  return request('/guard', { method: 'POST', groupId })
}

/**
 * Install or heal the roster import service account.
 *
 * Every imported record is attributed to it, and the import REFUSES to run without it -- so this is a
 * precondition of the Students tab, not an optional extra.
 */
export function installServiceAccount (groupId) {
  return request('/service-account', { method: 'POST', groupId })
}

/** Which record templates this group has stored, and how stale they are. */
export function getTemplates (groupId) {
  return request('/templates', { groupId })
}

/**
 * Store a generated template.
 *
 * `formHtml` and `releaseUuid` go with it because the server fingerprints on both: the form's markup can
 * change without the release moving, and the release can move without the markup changing. Either alone
 * misses drift.
 */
export function putTemplate (formId, { template, formHtml, releaseUuid, options }, groupId) {
  return request(`/templates/${encodeURIComponent(formId)}`, {
    method: 'PUT', groupId, body: { template, formHtml, releaseUuid, options }
  })
}

/** Import students. `dryRun` defaults true on the server too, so a mistake here cannot write. */
export function postStudents (rows, options = {}, groupId) {
  return requestInBackground('/students',
    { rosterSchemaVersion: ROSTER_SCHEMA_VERSION, entity: 'students', rows, options }, groupId)
}

/**
 * Import teachers. `dryRun` defaults true on the server too.
 *
 * ⚠️ With `accountMode: 'create'` this issues logins in bulk. The response's `issuedCredentials` is the
 * ONLY readable copy of each first password -- it is in no log and no document.
 */
export function postTeachers (rows, options = {}, groupId) {
  return requestInBackground('/teachers',
    { rosterSchemaVersion: ROSTER_SCHEMA_VERSION, entity: 'teachers', rows, options }, groupId)
}

/**
 * This group's grades, groups, subjects and formIds -- plus every problem the list has.
 *
 * The Classes tab cannot offer a mapping without it: the dropdowns an operator matches `Standard II`
 * against must be built from the list itself, because the list is the only authority on what a class
 * assesses and the import refuses anything it does not name.
 */
export function getCurriculum (groupId) {
  return request('/curriculum', { groupId })
}

/**
 * How the children ALREADY IMPORTED divide between the groups they start in.
 *
 * Read by the Classes tab so "the children decide" is a choice made with the numbers in view. The split
 * was declared in the student file, which is no longer on screen by the time assignments are imported --
 * so this asks the server what actually landed rather than what a file promised.
 */
export function getStartingGroups (groupId) {
  return request('/starting-groups', { groupId })
}

/**
 * Import teaching assignments -- classes.
 *
 * `dryRun` defaults true on the server too. ⚠️ `options.year` is REQUIRED and part of a class's identity,
 * so the same file sent with two different years creates every class twice.
 */
export function postClasses (rows, options = {}, groupId) {
  return requestInBackground('/classes',
    { rosterSchemaVersion: ROSTER_SCHEMA_VERSION, entity: 'classes', rows, options }, groupId)
}

/** The flat Year/Grade/Subject/Section dimension list with counts -- the Grades & subjects picker. */
export function getCatalog (groupId) {
  return request('/catalog', { groupId })
}

/**
 * The assignment tree below a scope: schools -> classes -> teachers -> child counts, plus the holes.
 * `scope` is `{level, id}`; absent = the whole group.
 */
export function getAssignments (scope = {}, groupId) {
  const query = new URLSearchParams()
  if (scope.level) query.set('level', scope.level)
  if (scope.id) query.set('id', scope.id)
  if (scope.students) query.set('students', '1')
  const suffix = query.toString() ? `?${query}` : ''
  return request(`/assignments${suffix}`, { groupId })
}

/**
 * The OneRoster CSV bulk export URL for a scope + dimension filter. A zip download, so this is a plain
 * href the browser fetches directly (with the editor session cookie) rather than an XHR through `request`.
 * `filter` is any subset of {level, id, year, grade, subject, section}.
 */
export function exportUrl (filter = {}, groupId) {
  const query = new URLSearchParams()
  for (const key of ['level', 'id', 'year', 'grade', 'subject', 'section']) {
    if (filter[key]) query.set(key, filter[key])
  }
  const suffix = query.toString() ? `?${query}` : ''
  return `${base(groupId)}/export${suffix}`
}

/** ACCESS_IDS_DRIFT -- read-only. The only check that can show whether delivery is actually working. */
export function getAccessIdsDrift (groupId) {
  return request('/checks/access-ids-drift', { groupId })
}

/** Recompute every core's `accessUserIds`. Preview first: `dryRun` defaults true on the server. */
export function reconcileAccess (dryRun, groupId) {
  return request('/reconcile-access', { method: 'POST', groupId, body: { dryRun } })
}
