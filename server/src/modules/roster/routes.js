/**
 * Roster HTTP handlers: parse, delegate to a pure service in `services/`, shape a response.
 */

const crypto = require('crypto')
const express = require('express')
const DB = require('../../db.js')
const log = require('tangy-log').log
const isAuthenticated = require('../../middleware/is-authenticated.js')
const { permitOnGroupIfAll, permitOnGroupIfEither, holdsGroupPermission } = require('../../middleware/permitted.js')
const { rosterWriteLimiter, rosterReadLimiter } = require('../../middleware/rate-limit-auth.js')

const { mergeLocationList } = require('./services/location-merge')
const { writeList, withListLock, readList, readFormTitles, readFormsInfo } = require('./services/location-store')
const { shouldRefuse, locate } = require('./services/report')
const { installGuard } = require('../../security/validate-doc-update.js')
const { moduleEnabledFor, requireModule } = require('../module-enabled.js')
const { ensureServiceAccount, SERVICE_ACCOUNT_ID } = require('./services/service-account')
const { loadCaseDefinitions } = require('./services/case-definitions')
const { putTemplate, templateDocId } = require('./services/template-store')
const { importStudents } = require('./services/students')
const { importTeachers } = require('./services/teachers')
const { importClasses, PLACED_POLICIES, NAME_TOKENS, DEFAULT_NAME_PATTERN } = require('./services/classes')
const { readGroups } = require('./services/curriculum-groups')
const { eachInput } = require('./services/student-core')
// Read-only, and only to TELL the add-on whether claim-by-field is configured. The roster module never
// writes sync config.
const { readImprovedSyncConfig, readUserTrustSets, readUserTrust, writeUserTrust } = require('../../routes/device-credential-issue.js')
// CORE, not the module: the reconciler is shared with every other producer of `accessUserIds`. The
// dependency runs one way -- roster calls into core, core knows nothing about roster.
const { reconcileGroup, accessIdsDriftCheck } = require('../../access-user-ids/reconcile')
const { projectGroup, placementDriftCheck, seedInitialRows } = require('./services/placement')
const { runChecks } = require('./services/checks')
const { buildAssignments } = require('./services/assignments')
const { buildCatalog } = require('./services/catalog')
const {
  afterStudentImport, afterTeacherImport, afterClassImport
} = require('./services/after-import')
const { startAccessUpdate, accessUpdateOf, isAccessUpdating } = require('./services/access-update')
const { buildOneRosterFiles } = require('./services/oneroster-export')
const { startingGroupCounts } = require('./services/starting-groups')
const { buildPeriods, periodKeyOf } = require('./services/periods')
const { resolveBlastRadius, closePeriod, reopenPeriod } = require('./services/period-close')
const { planNewYear, applyNewYear, NEW_YEAR_ARCHIVE } = require('./services/new-year')
const { readRosterClasses } = require('./services/roster-repository')
const { getOrNull } = require('../../util/couch-docs.js')

/**
 * The per-user Lock (same write as the Devices screen). False, writing nothing, when already locked
 * or blocked; a lock that did not land throws, never reports success.
 */
async function lockRosterUser (groupId, userProfileId) {
  const state = await readUserTrust(groupId, userProfileId)
  if (state === 'locked' || state === 'blocked') return false
  await writeUserTrust(groupId, userProfileId, 'locked')
  if (await readUserTrust(groupId, userProfileId) !== 'locked') {
    throw new Error(`Could not lock ${userProfileId}: the trust store did not take the write.`)
  }
  // What she was, so a period reopen puts back exactly that.
  return { previous: state }
}

/**
 * Undo `lockRosterUser`, for a period reopen: back to the state the close found. Anything but `trusted`
 * restores to `unconfirmed`, so a reopen never grants trust the teacher did not have. Only a `locked`
 * teacher is touched: a block, or one already unlocked, is left as she is and answers false.
 */
async function unlockRosterUser (groupId, userProfileId, restoreTo) {
  if (await readUserTrust(groupId, userProfileId) !== 'locked') return false
  const target = restoreTo === 'trusted' ? 'trusted' : 'unconfirmed'
  await writeUserTrust(groupId, userProfileId, target)
  if (await readUserTrust(groupId, userProfileId) !== target) {
    throw new Error(`Could not unlock ${userProfileId}: the trust store did not take the write.`)
  }
  return true
}

/**
 * Long imports in the background (owner, 2026-11-03: a big Apply showed a 500 on prod while the page
 * waited). A request with `background: true` is answered 202 + `jobId` at once; the handler then runs
 * exactly as it would have, against a stand-in response, and `GET /jobs/:jobId` answers `running` until it
 * can hand back the status and body the handler sent. A teacher import's body carries first passwords, so a
 * finished job is dropped five minutes after it is first handed back, or after an hour if nobody asks.
 *
 * ponytail: in-process Map, so a server restart forgets a running job (the poll then 404s); move it to a
 * CouchDB doc if the server ever runs more than one process.
 */
const jobs = new Map()
const JOB_KEEP_MS = 60 * 60 * 1000
const JOB_REREAD_MS = 5 * 60 * 1000
// The largest import measured ran 24 s (1575 students); a job still running at this point is stuck, and it
// must not hold its group shut forever (owner, 2026-11-06).
const JOB_RUNNING_MAX_MS = 30 * 60 * 1000
const userOf = req => (req.user && (req.user.name || req.user.username)) || null

/**
 * One import per group at a time (owner, 2026-11-06): two imports into one group write the same documents
 * and race each other. Covers a direct call too, so an API caller cannot slip one in beside the editor's.
 */
function runningImportIn (groupId) {
  return [...jobs.values()].find(job => job.groupId === groupId && job.status === 'running') || null
}

function inBackground (handler) {
  return (req, res) => {
    const running = runningImportIn(req.params.group)
    if (running) {
      return res.status(409).send({
        ok: false,
        code: 'IMPORT_RUNNING',
        message: 'Another import is still running in this group. Wait for it to finish, then try again.',
        startedAt: running.startedAt
      })
    }
    if (isAccessUpdating(req.params.group)) {
      return res.status(409).send({
        ok: false,
        code: 'ACCESS_UPDATING',
        message: 'The last import is still updating access in this group. Wait for it to finish, then try again.',
        startedAt: accessUpdateOf(req.params.group).startedAt
      })
    }
    if (!req.body || req.body.background !== true) return handler(req, res)
    const jobId = crypto.randomUUID()
    const job = { groupId: req.params.group, user: userOf(req), status: 'running', startedAt: Date.now() }
    jobs.set(jobId, job)
    const finish = (httpStatus, body) => {
      if (job.status !== 'running') return
      clearTimeout(stuckTimer)
      Object.assign(job, { status: 'done', httpStatus, result: body })
      setTimeout(() => jobs.delete(jobId), JOB_KEEP_MS).unref()
    }
    const stuckTimer = setTimeout(() => finish(504, {
      ok: false,
      code: 'IMPORT_TIMED_OUT',
      message: 'The import did not finish within 30 minutes. Check the result before running it again.'
    }), JOB_RUNNING_MAX_MS)
    stuckTimer.unref()
    const standIn = {
      statusCode: 200,
      status (code) { this.statusCode = code; return this },
      send (body) { finish(this.statusCode, body); return this },
      json (body) { return this.send(body) }
    }
    Promise.resolve()
      .then(() => handler(req, standIn))
      .then(() => finish(500, { ok: false, code: 'IMPORT_NO_ANSWER', message: 'The import ended without an answer.' }))
      .catch(error => finish(500, { ok: false, code: 'IMPORT_FAILED', message: SERVER_ERROR_MESSAGE }))
    res.status(202).send({ ok: true, jobId, status: 'running' })
  }
}

// Finding D: a 500 keeps its `code` and says only this; the detail is in the server log, never in the answer.
const SERVER_ERROR_MESSAGE = 'Something went wrong on the server. The details are in the server log.'
const NO_LEVELS_MESSAGE = "This group's location list has no levels. Add them in Configure → Location Lists first."

const SCHEMA_VERSION = '1.0'
// The whole file arrives in one request so duplicate detection and the class fold see every row.
// The cap guards against a runaway body, not batch size; writes are chunked internally.
const MAX_ROWS = 20000

/**
 * Module permissions (declared in the manifest): `can_import_roster` writes and issues accounts,
 * `can_view_roster` reads exports and the monitor. Neither is implied by ordinary group access.
 */
const READ_PERMISSIONS = ['can_view_roster', 'can_import_roster']
const WRITE_PERMISSIONS = ['can_import_roster']

/**
 * The teacher import needs only the import permission (it creates accounts and sets sync).
 */
const TEACHER_PERMISSIONS = ['can_import_roster']

/**
 * The site's superuser always passes (user1 only gets full permissions on the token's own group).
 * Compare against `process.env.T_USER1`, never the literal 'user1'.
 */
function isSuperuser (req) {
  const configured = process.env.T_USER1
  if (!configured) return false
  return !!req.user && req.user.name === configured
}

/** Wrap a permission middleware so the configured superuser is never refused by it. */
function unlessSuperuser (middleware) {
  return (req, res, next) => isSuperuser(req) ? next() : middleware(req, res, next)
}

/**
 * The curriculum list's file name under `locations/`; hardcoded because the client reads exactly
 * `./assets/locations/class-curriculum-list.json`.
 */
const CURRICULUM_LIST_NAME = 'class-curriculum-list'

function badRequest (res, code, message, extra = {}) {
  return res.status(400).send(Object.assign({ ok: false, code, message }, extra))
}

/**
 * Shared envelope validation. Rejects the whole batch -- these are caller mistakes, not data problems,
 * so they do not belong in the per-row report.
 */
function readEnvelope (req, res) {
  const body = req.body || {}
  const { rosterSchemaVersion, rows, options } = body

  if (rosterSchemaVersion && String(rosterSchemaVersion).split('.')[0] !== SCHEMA_VERSION.split('.')[0]) {
    badRequest(res, 'SCHEMA_VERSION_UNSUPPORTED',
      `This server speaks rosterSchemaVersion ${SCHEMA_VERSION}; the request declared ${rosterSchemaVersion}.`)
    return null
  }
  if (!Array.isArray(rows)) {
    badRequest(res, 'ROWS_REQUIRED', 'Expected `rows` to be an array.')
    return null
  }
  if (rows.length > MAX_ROWS) {
    badRequest(res, 'BATCH_TOO_LARGE',
      `Batches are limited to ${MAX_ROWS} rows; this one had ${rows.length}. Split it and send again.`)
    return null
  }

  const formulaErrors = formulaCellErrors(rows)
  const merged = Object.assign({ dryRun: true, reconcile: 'additive', allowUnsafe: false }, options || {})
  // Nothing in a batch with a formula cell is written: the operator fixes the file and imports again.
  if (formulaErrors.length > 0) merged.dryRun = true
  return { rows, options: merged, formulaErrors }
}

/**
 * Owner, 2026-11-13: a spreadsheet formula is never imported. A cell starting with "=" is an error on its
 * file line (the add-on's parser keeps the text, so the error can show it). Every import route adds these
 * to its report with `addFormulaErrors`.
 */
function formulaCellErrors (rows) {
  const errors = []
  rows.forEach((row, rowIndex) => {
    if (!row || typeof row !== 'object') return
    for (const [field, value] of Object.entries(row)) {
      if (field.startsWith('_') || typeof value !== 'string' || !value.trim().startsWith('=')) continue
      errors.push(Object.assign(locate(row, rowIndex), {
        code: 'FORMULA_CELL',
        field,
        value,
        message: 'This cell starts with "=", so it reads as a spreadsheet formula, and formulas are not ' +
          'imported. Type the value as plain text and import the file again.'
      }))
    }
  })
  return errors
}

function addFormulaErrors (report, envelope) {
  report.errors.push(...envelope.formulaErrors)
}

function register (app, { tangyModules, isEnabled } = {}) {
  // `mergeParams` is required: without it `req.params.group` is undefined in every handler below.
  const router = express.Router({ mergeParams: true })
  router.use(requireModule('roster', isEnabled || moduleEnabledFor('roster', (tangyModules && tangyModules.enabledModules) || []), { except: ['/guard'] }))

  // Throttle for expensive calls, keyed on user. Mounted at app level, after isAuthenticated but
  // before the body parser. Job polls are exempt: budgeting them would 429 a long Apply.
  const throttle = (req, res, next) => {
    if (req.method === 'GET' && (/^\/jobs\/[^/]+$/.test(req.path) || req.path === '/access-update')) return next()
    return (req.method === 'GET' ? rosterReadLimiter : rosterWriteLimiter)(req, res, next)
  }

  /**
   * `GET /roster/jobs/:jobId` -- how a background import is doing (`inBackground`). `running` until done,
   * then the status and body the import sent, once. Answered only to the user who started it, in the group
   * it was started in; anyone else gets the same 404 as an unknown id.
   */
  router.get('/jobs/:jobId', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), (req, res) => {
    const job = jobs.get(req.params.jobId)
    const user = userOf(req)
    if (!job || !user || job.user !== user || job.groupId !== req.params.group) {
      return res.status(404).send({
        ok: false,
        code: 'JOB_NOT_FOUND',
        message: 'No such import is running for you in this group. If the server restarted, check the result ' +
          'before running it again.'
      })
    }
    if (job.status === 'running') return res.send({ ok: true, status: 'running', startedAt: job.startedAt })
    // Kept a short while after the first read, not dropped on it (review 2026-11-06): the editor rides out
    // dropped polls on purpose, and a lost "done" answer must not lose the result -- first passwords included.
    if (!job.handedBackAt) {
      job.handedBackAt = Date.now()
      const jobId = req.params.jobId
      setTimeout(() => jobs.delete(jobId), JOB_REREAD_MS).unref()
    }
    return res.send({ ok: true, status: 'done', httpStatus: job.httpStatus, result: job.result })
  })

  /**
   * `GET /roster/access-update` -- the access update the group's last applied import left running:
   * `running`, `done` or `failed` with each step's result, or `none`.
   */
  router.get('/access-update', unlessSuperuser(permitOnGroupIfAll(WRITE_PERMISSIONS)), (req, res) => {
    res.send(Object.assign({ ok: true }, accessUpdateOf(req.params.group)))
  })

  /**
   * Liveness, and proof that `declareAppRoutes` mounted this module. Built first on purpose.
   */
  // Reachability only -- deliberately readable by anyone who may see the roster at all, so an
  // add-on can tell "module absent" (404) from "not permitted" (403) before offering any action.
  router.get('/status', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    // `levels` is the group's real `locationsLevels`; the merge resolves levels and parents against
    // this exact array, so an add-on must never hardcode it.
    let levels = []
    let listExists = false
    try {
      const locationList = await readList(req.params.group)
      listExists = !!locationList
      levels = (locationList && locationList.locationsLevels) || []
    } catch (error) {
      // Reachability is the point of this route -- report it even if the list is unreadable.
      log.error(`roster: GET /status could not read the location list for ${req.params.group}: ${error.message}`)
    }

    // Whether this group can attribute an import at all. Reported here so the add-on can refuse to
    // offer Apply -- and say why -- instead of letting an operator import records that would reach
    // nobody. Same reason `levels` is reported: the add-on must never have to guess.
    let serviceAccountInstalled = false
    try {
      await new DB(req.params.group).get(SERVICE_ACCOUNT_ID)
      serviceAccountInstalled = true
    } catch (error) {
      if (!error || error.status !== 404) {
        log.error(`roster: GET /status could not read the service account for ${req.params.group}: ${error.message}`)
      }
    }

    // Whether a teacher imported without a login can claim her own profile; "no accounts" is only
    // sound if configured, otherwise she registers a second profile.
    let registrationClaimField = ''
    try {
      const improvedConfig = await readImprovedSyncConfig(req.params.group)
      registrationClaimField = String((improvedConfig && improvedConfig.registrationClaimField) || '').trim()
    } catch (error) {
      log.error(`roster: GET /status could not read the sync config for ${req.params.group}: ${error.message}`)
    }

    res.send({
      ok: true,
      module: 'roster',
      group: req.params.group,
      registrationClaimField,
      rosterSchemaVersion: SCHEMA_VERSION,
      maxRows: MAX_ROWS,
      levels,
      listExists,
      serviceAccountInstalled,
      serviceAccountId: SERVICE_ACCOUNT_ID
    })
  })

  /** POST schools -- merge `org` rows into the group's geographic location list. */
  router.post('/schools', unlessSuperuser(permitOnGroupIfAll(WRITE_PERMISSIONS)), async (req, res) => {
    const envelope = readEnvelope(req, res)
    if (!envelope) return
    const { rows, options } = envelope
    const groupId = req.params.group

    try {
      // Read, merge and write as one step per list: two imports that both read before either wrote
      // would otherwise each write their own merge, and the second would erase the first's rows.
      const outcome = await withListLock(groupId, undefined, async () => {
        const locationList = await readList(groupId)
        if (!locationList || !(locationList.locationsLevels || []).length) return { noLevels: true }
        const { locationList: merged, report, changed } = mergeLocationList({ locationList, rows, options })
        const refused = shouldRefuse(report, options)
        const apply = !options.dryRun && !refused && changed
        if (apply) await writeList(groupId, merged, { tangyModules })
        return { report, changed, refused, applied: apply }
      })
      if (outcome.noLevels) {
        return res.status(400).send({ ok: false, code: 'NO_LOCATION_LEVELS', message: NO_LEVELS_MESSAGE })
      }
      const { report, changed, refused, applied } = outcome
      addFormulaErrors(report, envelope)

      return res.send({
        ok: !refused && envelope.formulaErrors.length === 0,
        rosterSchemaVersion: SCHEMA_VERSION,
        dryRun: !!options.dryRun,
        applied,
        // Whether applying would write anything at all. A batch that is entirely `unchanged` is a
        // successful, correct import with nothing to do, and the add-on has to be able to say that
        // instead of offering an Apply button that returns silently.
        changed,
        report
      })
    } catch (error) {
      // The queue's own answers: not a fault, and their message is written for the user.
      if (error.code === 'BUSY' || error.code === 'TIMEOUT') {
        return res.status(error.status).send({ ok: false, code: error.code, message: error.message })
      }
      log.error(`roster: POST /schools failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'MERGE_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /** GET schools -- the flat export of the geographic list. Read half of the bidirectional API. */
  router.get('/schools', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      const locationList = await readList(groupId)
      if (!locationList) return res.send({ ok: true, rows: [] })

      const { flatten } = require('./services/loc-tree')
      const flat = flatten(locationList)
      const byId = new Map(flat.locations.map(node => [node.id, node]))

      // A node's ministry code is `metadata.sisId`, or the node id itself when the code became the id.
      // Earlier imports wrote a top-level `sisId`; read it so those nodes still round-trip.
      const codeOf = node => {
        const fromMetadata = node.metadata && node.metadata.sisId
        return fromMetadata || node.sisId || node.id
      }

      const rows = flat.locations.map(node => {
        const parent = byId.get(node.parent)
        const metadata = Object.assign({}, node.metadata)
        // Ours, not the ministry's: they go back out as the fields they came in as.
        delete metadata.sisId
        delete metadata.identifier
        return {
          sourcedId: codeOf(node),
          status: node.inactive === true ? 'tobedeleted' : 'active',
          name: node.label,
          type: node.level,
          identifier: (node.metadata && node.metadata.identifier) || node.identifier,
          parentSourcedId: parent ? codeOf(parent) : undefined,
          metadata
        }
      })

      return res.send({ ok: true, rosterSchemaVersion: SCHEMA_VERSION, rows })
    } catch (error) {
      log.error(`roster: GET /schools failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'EXPORT_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * Install or heal the write guard on this group's database.
   *
   * Exposed as a route as well as a `groupNew` hook because existing groups need healing and nobody
   * wants to redeploy to get it. Idempotent; returns what it did.
   */
  router.post('/guard', unlessSuperuser(permitOnGroupIfAll(WRITE_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      const outcome = await installGuard(new DB(groupId))
      return res.send({ ok: true, outcome })
    } catch (error) {
      log.error(`roster: POST /guard failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'GUARD_INSTALL_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * Install or heal the roster-import service account (idempotent). Needs the WRITE permission:
   * its document id becomes the provenance of every imported record.
   */
  router.post('/service-account', unlessSuperuser(permitOnGroupIfAll(WRITE_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      const result = await ensureServiceAccount(new DB(groupId), groupId)
      return res.send(Object.assign({ ok: true }, result))
    } catch (error) {
      log.error(`roster: POST /service-account failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'SERVICE_ACCOUNT_INSTALL_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * Store a response template the add-on generated (the server has no DOM). WRITE permission,
   * validated in `template-store`: it becomes the skeleton of every imported record.
   */
  router.put('/templates/:formId', unlessSuperuser(permitOnGroupIfAll(WRITE_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    const { formId } = req.params
    const body = req.body || {}
    try {
      const result = await putTemplate(new DB(groupId), formId, body.template, {
        formHtml: body.formHtml,
        releaseUuid: body.releaseUuid,
        options: body.options,
        actor: req.user ? { username: req.user.name || req.user.username } : undefined
      })
      return res.send(Object.assign({ ok: true }, result))
    } catch (error) {
      if (error.badRequest) {
        return res.status(400).send({ ok: false, code: error.code, message: error.message })
      }
      log.error(`roster: PUT /templates/${formId} failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'TEMPLATE_STORE_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /** Which templates a group has, so the add-on can tell the operator what is missing before importing. */
  router.get('/templates', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    const db = new DB(groupId)
    const stored = {}
    // `user-profile`, not `teacher-registration`: a teacher's identity record IS a user-profile response,
    // and `teacher-registration` does not exist in every content set (docs/roster/07-TEMPLATES.md).
    for (const formId of ['student-registration', 'student-annex', 'class-registration', 'user-profile']) {
      try {
        const doc = await db.get(templateDocId(formId))
        stored[formId] = {
          fingerprint: doc.fingerprint,
          releaseUuid: doc.releaseUuid,
          generatedAt: doc.generatedAt,
          // The names the form actually declares. The mapping screen offers THESE rather than a list
          // compiled from the default policy: forms differ per deployment, and a screen that offers a
          // field the form does not collect only teaches the operator to map into a warning.
          inputNames: eachInput(doc.template || {}).map(({ input }) => input.name),
          // Which inputs accept only fixed choices, and what they are. The mapping screen needs this to
          // translate a file's own vocabulary ("F") into the form's ("1"). Without it the only possible
          // outcome is a field left blank on every record.
          optionsByInput: doc.optionsByInput || {}
        }
      } catch (error) {
        if (!error || error.status !== 404) {
          log.error(`roster: GET /templates could not read ${formId} for ${groupId}: ${error.message}`)
        }
        stored[formId] = null
      }
    }
    return res.send({ ok: true, templates: stored })
  })

  /**
   * Import students (identity cores plus annex). `dryRun` defaults to true; hard duplicates refuse
   * the batch because merging children afterwards is unfixable.
   */
  router.post('/students', unlessSuperuser(permitOnGroupIfAll(WRITE_PERMISSIONS)), inBackground(async (req, res) => {
    const envelope = readEnvelope(req, res)
    if (!envelope) return
    const groupId = req.params.group

    try {
      const locationList = await readList(groupId)
      if (!locationList) {
        return badRequest(res, 'LOCATION_LIST_MISSING',
          'This group has no location list, so a student cannot be stamped with a place. Import the ' +
          'schools first.')
      }

      // The curriculum list is read only to validate `startingGroup`, and required only when a row
      // carries one; a group with no list must keep importing.
      const wantsStartingGroup = envelope.rows.some(row => row && row.startingGroup)
      const curriculumList = wantsStartingGroup ? await readList(groupId, CURRICULUM_LIST_NAME) : null
      if (wantsStartingGroup && !curriculumList) {
        return badRequest(res, 'CURRICULUM_LIST_MISSING',
          'Rows name a starting group, but this group has no curriculum list to check those names ' +
          'against. Import the Grade -> Group -> Subject list first, or remove the startingGroup column.')
      }

      const result = await importStudents(new DB(groupId), {
        rows: envelope.rows,
        options: envelope.options,
        locationList,
        curriculumList,
        groupId,
        actor: req.user ? { username: req.user.name || req.user.username } : undefined
      })

      const accessUpdate = result.applied
        ? startAccessUpdate(groupId, () => afterStudentImport(groupId, result))
        : undefined
      addFormulaErrors(result.report, envelope)

      return res.send(Object.assign({
        ok: result.report.errors.length === 0,
        rosterSchemaVersion: SCHEMA_VERSION,
        dryRun: !!envelope.options.dryRun
      }, result, { accessUpdate }))
    } catch (error) {
      if (error.badRequest) {
        return res.status(400).send({ ok: false, code: error.code, message: error.message })
      }
      log.error(`roster: POST /students failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'IMPORT_FAILED', message: SERVER_ERROR_MESSAGE })
    }
 }))

  /**
   * Import teachers (profile, trust record, login); the only endpoint that issues credentials.
   * `issuedCredentials[]` appears only on an apply and is the one time passwords are readable.
   * Files may set trustState only `trusted` or `unconfirmed`; a trusted teacher is never lowered.
   */
  router.post('/teachers', unlessSuperuser(permitOnGroupIfAll(TEACHER_PERMISSIONS)), inBackground(async (req, res) => {
    const envelope = readEnvelope(req, res)
    if (!envelope) return
    const groupId = req.params.group

    try {
      const locationList = await readList(groupId)
      if (!locationList) {
        return badRequest(res, 'LOCATION_LIST_MISSING',
          'This group has no location list, so a teacher cannot be placed. Import the schools first.')
      }

      const result = await importTeachers(new DB(groupId), {
        rows: envelope.rows,
        options: envelope.options,
        locationList,
        groupId,
        // Advice only: an unreadable forms.json must not fail an import that worked before the warnings existed.
        formsInfo: await readFormsInfo(groupId).catch(() => []),
        actor: req.user ? { username: req.user.name || req.user.username } : undefined
      })

      // Recompute and departure acts live in `services/after-import.js`. No capabilities are derived
      // here: import rights alone must not close doors (revoke, set-active) the caller could not close.
      const accessUpdate = result.applied
        ? startAccessUpdate(groupId, () => afterTeacherImport(groupId, result))
        : undefined
      const { departure } = result.applied ? {} : await afterTeacherImport(groupId, result)
      addFormulaErrors(result.report, envelope)

      return res.send(Object.assign({
        ok: result.report.errors.length === 0,
        rosterSchemaVersion: SCHEMA_VERSION,
        dryRun: !!envelope.options.dryRun
      }, result, { accessUpdate, departure }))
    } catch (error) {
      if (error.badRequest) {
        return res.status(400).send({ ok: false, code: error.code, message: error.message })
      }
      log.error(`roster: POST /teachers failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'TEACHER_IMPORT_FAILED', message: SERVER_ERROR_MESSAGE })
    }
 }))

  /**
   * Import assignment rows (teaching sets, teachers, stream enrollment). `year` is required from the
   * request, never the clock. `CHILD_HAS_NO_STREAM` refuses the batch unless `allowUnsafe`.
   */
  router.post('/classes', unlessSuperuser(permitOnGroupIfAll(WRITE_PERMISSIONS)), inBackground(async (req, res) => {
    const envelope = readEnvelope(req, res)
    if (!envelope) return
    const groupId = req.params.group
    const { options } = envelope

    if (options.placedPolicy !== undefined && !PLACED_POLICIES.includes(options.placedPolicy)) {
      return badRequest(res, 'PLACED_POLICY_UNKNOWN',
        `placedPolicy must be one of ${PLACED_POLICIES.join(', ')}.`, { placedPolicies: PLACED_POLICIES })
    }
    // New Year choices are checked BEFORE the import, so a bad one refuses the batch rather than arriving
    // after the classes are already written.
    const newYearChoice = options.newYear || {}
    if (options.newYear && options.placedPolicy !== 'newyear') {
      return badRequest(res, 'NEW_YEAR_NEEDS_NEWYEAR_POLICY',
        'Archiving last term\'s classes and locking teachers is part of a New Year import. Choose "Move into ' +
        'this class — New Year" or leave the New Year options out.')
    }
    if (newYearChoice.archive !== undefined && !NEW_YEAR_ARCHIVE.includes(newYearChoice.archive)) {
      return badRequest(res, 'NEW_YEAR_ARCHIVE_UNKNOWN', `newYear.archive must be one of ${NEW_YEAR_ARCHIVE.join(', ')}.`)
    }

    try {
      const locationList = await readList(groupId)
      if (!locationList) {
        return badRequest(res, 'LOCATION_LIST_MISSING',
          'This group has no location list, so a class cannot be placed at a school. Import the schools first.')
      }

      const curriculumList = await readList(groupId, CURRICULUM_LIST_NAME)
      if (!curriculumList) {
        return badRequest(res, 'CURRICULUM_LIST_MISSING',
          `This group has no locations/${CURRICULUM_LIST_NAME}.json, so there are no groups for a class to ` +
          'be. A class is a curriculum group at a school, and that list is what defines them.',
          { expectedList: CURRICULUM_LIST_NAME })
      }

      // Carries `rosterClassFieldPolicy` -- where each of a class's values goes on this group's own form.
      // Only a MISSING document may proceed without the policy. An unreadable one used to be logged and
      // the import run anyway, writing every class in the default layout and answering 200.
      let groupDoc = null
      try {
        groupDoc = await getOrNull(new DB('groups'), groupId)
      } catch (error) {
        log.error(`roster: POST /classes could not read the group document for ${groupId}: ${error.message}`)
        return res.status(503).send({ ok: false, code: 'GROUP_DOC_UNAVAILABLE',
          message: 'The group settings could not be read, so nothing was imported. Try again in a moment.' })
      }

      const result = await importClasses(new DB(groupId), {
        rows: envelope.rows,
        options,
        locationList,
        curriculumList,
        groupDoc,
        groupId,
        // Finding 76 — the import subtracts the deactivated from `accessUserIds`, and a block lives in
        // `{group}-devices`. Read here, where the route already reads it for every other reconcile, so the
        // service stays out of a database that is not its own. Answers an empty set on failure.
        userTrust: await readUserTrustSets(groupId),
        actor: req.user ? { username: req.user.name || req.user.username } : undefined
      })

      // New Year: the summary always (dry run included), the archive and lock only on an applied run, and
      // BEFORE `afterClassImport` so its access recompute already sees last term's classes archived.
      if (result.placedPolicy === 'newyear') {
        const db = new DB(groupId)
        result.newYear = planNewYear({
          classes: await readRosterClasses(db),
          sets: result.sets,
          period: periodKeyOf({ schoolYear: result.year, term: result.term }),
          archive: newYearChoice.archive || 'none',
          lockTeachers: newYearChoice.lockTeachers === true
        })
        if (result.applied) {
          result.newYear.result = await applyNewYear(db, result.newYear, {
            actor: req.user ? { username: req.user.name || req.user.username } : undefined,
            lockUser: userProfileId => lockRosterUser(groupId, userProfileId)
          })
        }
      }

      // Everything that happens after the apply -- the roster-active marker, the placement projection and
      // the access recompute -- lives in `services/after-import.js`, ORDERING AND ALL. See its header:
      // the projection has to run before the reconcile, because the union is derived from enrolment.
      const accessUpdate = result.applied
        ? startAccessUpdate(groupId, () => afterClassImport(groupId, result, { curriculumList, dryRun: options.dryRun }))
        : undefined
      addFormulaErrors(result.report, envelope)

      return res.send(Object.assign({
        // `blockers` counts as not-ok as much as an error does: it is how a bad class-name pattern reaches
        // the preview screen instead of a bare 400 with nothing to look at.
        ok: result.report.errors.length === 0 && result.blockers.length === 0,
        accessUpdate,
        rosterSchemaVersion: SCHEMA_VERSION,
        dryRun: !!options.dryRun,
        // So the Classes tab can render the name composer without a second endpoint, and so the pattern it
        // offers is the one this server will actually honour.
        nameTokens: NAME_TOKENS,
        defaultNamePattern: DEFAULT_NAME_PATTERN,
        placedPolicies: PLACED_POLICIES
      }, result))
    } catch (error) {
      if (error.badRequest) {
        return res.status(400).send({ ok: false, code: error.code, message: error.message })
      }
      log.error(`roster: POST /classes failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'CLASS_IMPORT_FAILED', message: SERVER_ERROR_MESSAGE })
    }
 }))

  /**
   * Read: the group's curriculum vocabulary (grades, groups, subjects, formIds) and any problems
   * `readGroups` sees. The list is the only authority on what a class assesses.
   */
  router.get('/curriculum', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      const curriculumList = await readList(groupId, CURRICULUM_LIST_NAME)
      if (!curriculumList) {
        return res.send({
          ok: true,
          rosterSchemaVersion: SCHEMA_VERSION,
          list: CURRICULUM_LIST_NAME,
          exists: false,
          levels: [],
          grades: [],
          problems: [{
            code: 'CURRICULUM_LIST_MISSING',
            message: `This group has no locations/${CURRICULUM_LIST_NAME}.json, so it has no grades or ` +
              'groups. A class is a curriculum group at a school, and that list is what defines them.'
          }]
        })
      }
      const groups = readGroups(curriculumList)
      return res.send({
        ok: true,
        rosterSchemaVersion: SCHEMA_VERSION,
        list: CURRICULUM_LIST_NAME,
        exists: true,
        levels: curriculumList.locationsLevels || [],
        grades: groups.grades,
        problems: groups.problems
      })
    } catch (error) {
      log.error(`roster: GET /curriculum failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'CURRICULUM_READ_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * `ACCESS_IDS_DRIFT` check: recomputes the union from the cases and compares it to each core.
   * Read-only; uses the same traversal as the reconcile below on purpose.
   */
  router.get('/checks/access-ids-drift', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      // THE CHECK MUST SEE WHAT THE FIX SEES. A blocked user is deactivated for delivery
      // (`deactivatedTeacherIds`), so a check run without them reports drift the apply then "introduces".
      const check = await accessIdsDriftCheck(new DB(groupId), {
        loadDefinitions: () => loadCaseDefinitions(groupId),
        userTrust: await readUserTrustSets(groupId)
      })
      return res.send(Object.assign({ ok: true }, check))
    } catch (error) {
      log.error(`roster: GET /checks/access-ids-drift failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'CHECK_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * Recompute every student core's `accessUserIds` (dryRun defaults true). Revoking removes the
   * record from the selector but not from her tablet; the response says so.
   */
  router.post('/reconcile-access', unlessSuperuser(permitOnGroupIfAll(WRITE_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    const dryRun = ((req.body || {}).dryRun) !== false
    try {
      const result = await reconcileGroup(new DB(groupId), {
        loadDefinitions: () => loadCaseDefinitions(groupId),
        write: !dryRun,
        userTrust: await readUserTrustSets(groupId)
      })
      return res.send(Object.assign({ ok: true, dryRun }, result, {
        revocationNote: result.drifted.some(d => d.extra.length > 0)
          ? 'Some cores lost an id. Those records stay on the affected devices until that user\'s purge nonce is bumped.'
          : undefined
      }))
    } catch (error) {
      log.error(`roster: POST /reconcile-access failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'RECONCILE_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * `GET /roster/assignments`: the read-only review tree (classes, teachers, counts, and holes),
   * scoped by `?level=&id=`; no scope returns the whole group.
   */
  router.get('/assignments', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      const locationList = await readList(groupId)
      if (!locationList) {
        return badRequest(res, 'LOCATION_LIST_MISSING',
          'This group has no location list, so there is no tree to report. Import the schools first.')
      }
      const result = await buildAssignments(new DB(groupId), {
        locationList,
        level: req.query.level,
        id: req.query.id,
        students: req.query.students === '1' || req.query.students === 'true',
        includeArchived: req.query.includeArchived === '1' || req.query.includeArchived === 'true'
      })
      return res.send(Object.assign({ ok: true, rosterSchemaVersion: SCHEMA_VERSION }, result))
    } catch (error) {
      if (error.badRequest) {
        return res.status(400).send({ ok: false, code: error.code, message: error.message })
      }
      log.error(`roster: GET /assignments failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'ASSIGNMENTS_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * `GET /roster/starting-groups`: read-only count of stored children per starting group, so the
   * split option is not chosen blind. Needs no location list.
   */
  router.get('/starting-groups', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      const counts = await startingGroupCounts(new DB(groupId))
      return res.send({ ok: true, rosterSchemaVersion: SCHEMA_VERSION, counts })
    } catch (error) {
      log.error(`roster: GET /starting-groups failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'STARTING_GROUPS_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * `GET /roster/catalog` — the flat Year/Grade/Subject/Section dimension list, each with a count.
   *
   * The picker behind the Grades & subjects tab: the non-geographic axis of the roster. A READ; never
   * writes, needs no device release, needs no location list (it counts class documents).
   */
  router.get('/catalog', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      const result = await buildCatalog(new DB(groupId), { formTitles: await readFormTitles(groupId) })
      return res.send(Object.assign({ ok: true, rosterSchemaVersion: SCHEMA_VERSION }, result))
    } catch (error) {
      log.error(`roster: GET /catalog failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'CATALOG_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * `GET /roster/export`: read-only OneRoster v1.1 CSV zip, scoped by geography and/or dimension;
   * round-trips with the import (a school's `sourcedId` is its ministry `sisId`).
   */
  router.get('/export', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      const locationList = await readList(groupId)
      if (!locationList) {
        return badRequest(res, 'LOCATION_LIST_MISSING',
          'This group has no location list, so there is nothing to export. Import the schools first.')
      }
      const { files } = await buildOneRosterFiles(new DB(groupId), {
        locationList,
        level: req.query.level,
        id: req.query.id,
        filters: {
          year: req.query.year, grade: req.query.grade, subject: req.query.subject, section: req.query.section
        },
        formTitles: await readFormTitles(groupId)
      })
      const JSZip = require('jszip')
      const zip = new JSZip()
      for (const [name, text] of Object.entries(files)) zip.file(name, text)
      const buffer = await zip.generateAsync({ type: 'nodebuffer' })
      res.setHeader('Content-Type', 'application/zip')
      res.setHeader('Content-Disposition', `attachment; filename="roster-${groupId}.zip"`)
      return res.send(buffer)
    } catch (error) {
      if (error.badRequest) return res.status(400).send({ ok: false, code: error.code, message: error.message })
      log.error(`roster: GET /export failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'EXPORT_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * `GET /roster/periods`: read-only list of school years and terms. Closing is an admin act,
   * never a clock crossing; `endDate` is data only.
   */
  router.get('/periods', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      const result = await buildPeriods(new DB(groupId))
      return res.send(Object.assign({ ok: true, rosterSchemaVersion: SCHEMA_VERSION }, result))
    } catch (error) {
      log.error(`roster: GET /periods failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'PERIODS_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * `GET /roster/periods/:period/blast-radius`: read-only view of what a close would touch.
   * Teachers also in a running term are flagged `spansOtherPeriods` and spared by default.
   */
  router.get('/periods/:period/blast-radius', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      const result = await resolveBlastRadius(new DB(groupId), req.params.period)
      return res.send(Object.assign({ ok: true, rosterSchemaVersion: SCHEMA_VERSION }, result))
    } catch (error) {
      log.error(`roster: GET /periods/${req.params.period}/blast-radius failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'BLAST_RADIUS_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * `POST /roster/periods/:period/close` (dryRun defaults true). Order matters: mark classes `closed`,
   * recompute `accessUserIds` in full, then lock teachers; spares those in an open period unless `lockSpanning`.
   */
  router.post('/periods/:period/close', unlessSuperuser(permitOnGroupIfAll(WRITE_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    const body = req.body || {}
    const dryRun = body.dryRun !== false
    try {
      const db = new DB(groupId)
      const result = await closePeriod(db, req.params.period, {
        actor: req.user ? { username: req.user.name || req.user.username } : undefined,
        lockSpanning: body.lockSpanning === true,
        lockUser: userProfileId => lockRosterUser(groupId, userProfileId),
        dryRun,
        reconcile: async () => reconcileGroup(db, {
          loadDefinitions: () => loadCaseDefinitions(groupId),
          write: true,
          userTrust: await readUserTrustSets(groupId)
        })
      })
      return res.send(Object.assign({ ok: true, dryRun, rosterSchemaVersion: SCHEMA_VERSION }, result))
    } catch (error) {
      if (error.badRequest) {
        return res.status(400).send({ ok: false, code: error.code, message: error.message })
      }
      log.error(`roster: POST /periods/${req.params.period}/close failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'PERIOD_CLOSE_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * `POST /roster/periods/:period/reopen`: undo a close. Unmarks classes, recomputes access, and
   * unlocks only the teachers that close locked.
   */
  router.post('/periods/:period/reopen', unlessSuperuser(permitOnGroupIfAll(WRITE_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      const db = new DB(groupId)
      const result = await reopenPeriod(db, req.params.period, {
        actor: req.user ? { username: req.user.name || req.user.username } : undefined,
        unlockUser: (userProfileId, restoreTo) => unlockRosterUser(groupId, userProfileId, restoreTo),
        reconcile: async () => reconcileGroup(db, {
          loadDefinitions: () => loadCaseDefinitions(groupId),
          write: true,
          userTrust: await readUserTrustSets(groupId)
        })
      })
      return res.send(Object.assign({ rosterSchemaVersion: SCHEMA_VERSION }, result))
    } catch (error) {
      log.error(`roster: POST /periods/${req.params.period}/reopen failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'PERIOD_REOPEN_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * The checks monitor, read-only: delivery, coverage, duplicates and integrity groups.
   */
  router.get('/checks', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      // The curriculum list carries the exclusive-set declarations the placement-drift check needs; a group
      // without one simply skips that one check (the coverage/duplicates/integrity checks need neither it
      // nor the case definitions).
      const curriculumList = await readList(groupId, CURRICULUM_LIST_NAME)
      const result = await runChecks(new DB(groupId), {
        userTrust: await readUserTrustSets(groupId),
        loadDefinitions: () => loadCaseDefinitions(groupId),
        curriculumList
      })
      return res.send(Object.assign({ ok: result.ok, rosterSchemaVersion: SCHEMA_VERSION }, result))
    } catch (error) {
      log.error(`roster: GET /checks failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'CHECKS_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * `PLACEMENT_DRIFT` — has the placement log been projected onto `classId`?
   *
   * A drifted core means the teachers have placed a child somewhere the server does not yet agree
   * with, so every report built on `classId` is stale. A READ; never writes.
   */
  router.get('/checks/placement-drift', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    try {
      // The list carries the exclusive-set declarations. Without it every group folds independently
      // and the check would pass a projection that enrols one child in two levels of one ladder.
      const curriculumList = await readList(groupId, CURRICULUM_LIST_NAME)
      const check = await placementDriftCheck(new DB(groupId), { curriculumList })
      return res.send(Object.assign({ ok: true }, check))
    } catch (error) {
      log.error(`roster: GET /checks/placement-drift failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'CHECK_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * Project the placement log onto every student core's `classId` (dryRun defaults true).
   * The access reconcile is chained after this; reconciling first computes the union for the old class.
   */
  router.post('/project-placements', unlessSuperuser(permitOnGroupIfAll(WRITE_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    const dryRun = ((req.body || {}).dryRun) !== false
    try {
      const curriculumList = await readList(groupId, CURRICULUM_LIST_NAME)
      const result = await projectGroup(new DB(groupId), { write: !dryRun, curriculumList })
      // Reconcile runs here, not left to the operator: a moved child without a widened union is
      // delivered to the old teacher silently. `withEnrolments` rewrites only `classId`.
      let accessReconcile
      if (!dryRun && result.written) {
        try {
          accessReconcile = await reconcileGroup(new DB(groupId), {
            loadDefinitions: () => loadCaseDefinitions(groupId),
            write: true,
            userTrust: await readUserTrustSets(groupId)
          })
        } catch (error) {
          log.error(`roster: POST /project-placements wrote enrolments but could not reconcile access for ${groupId}: ${error.message}`)
          accessReconcile = { failed: true, message: error.message }
        }
      }
      return res.send(Object.assign({ ok: true, dryRun }, result, {
        accessReconcile,
        // Only when the chained reconcile did not run or did not finish — otherwise it is done.
        nextStep: dryRun || result.written === 0 || (accessReconcile && !accessReconcile.failed)
          ? undefined
          : 'Enrolments changed and the access reconcile did not complete. Run POST /reconcile-access, or the new teachers will not receive these children.'
      }))
    } catch (error) {
      log.error(`roster: POST /project-placements failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'PROJECT_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  /**
   * Row #0 for every enrolment that predates the log, authored by the import service account.
   *
   * The roster is already correct without this — the read rule falls back to `classId` when a group
   * has no row. It exists so the history is complete rather than beginning mid-story. Idempotent.
   */
  router.post('/seed-placements', unlessSuperuser(permitOnGroupIfAll(WRITE_PERMISSIONS)), async (req, res) => {
    const groupId = req.params.group
    const dryRun = ((req.body || {}).dryRun) !== false
    try {
      const result = await seedInitialRows(new DB(groupId), {
        serviceAccountId: SERVICE_ACCOUNT_ID,
        write: !dryRun
      })
      return res.send(Object.assign({ ok: true, dryRun }, result))
    } catch (error) {
      log.error(`roster: POST /seed-placements failed for ${groupId}: ${error.message}`)
      return res.status(500).send({ ok: false, code: 'SEED_FAILED', message: SERVER_ERROR_MESSAGE })
    }
  })

  // Mounted per group behind isAuthenticated. Order is load-bearing: authenticate, throttle,
  // then parse (50mb body), then route. `/api/v1/...` is the only roster API; a v2 is a new router.
  app.use('/api/v1/:group/roster', isAuthenticated, throttle, express.json({ limit: '50mb' }), router)

  return router
}

module.exports = { register, SCHEMA_VERSION, MAX_ROWS, readEnvelope }
