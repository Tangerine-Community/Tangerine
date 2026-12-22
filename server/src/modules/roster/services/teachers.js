/**
 * The teacher import: canonical rows in, `user-profile` documents (plus logins when `accountMode: 'create'`) out; the only import that issues credentials.
 * Guarantees: the dry run lists every account name; a username is never invented past a collision or changed; trust never regresses (default `trusted`); nothing is silently dropped. Gate: `can_import_roster`.
 * Modes: `accountMode` 'none' (default, no logins, teacher claims her profile), `usernameSource` 'file' (default) or 'derive' (reported, unsafe to adopt), `passwordFrom` a column. Matching never by name: `sourcedId` to `sisId`, then username to an existing login (derived usernames skipped unless allowed), else create.
 */

const crypto = require('crypto')

const { requireTemplate } = require('./template-store')
const { requireServiceAccountId } = require('./service-account')
const { eachInput } = require('./student-core')
const {
  indexLocations, resolvePath, noteSchoolNameMismatch, reportSchoolNameMismatches
} = require('./students')
const { parseStatus, statusDiff, applyStatus, statusOf, INACTIVE } = require('./record-status')
const { readTeacherProfiles, readRosterClasses } = require('./roster-repository')
const {
  deriveUsername, generatePassword, usernameOf, USERNAME_PATTERN,
  buildTeacherProfile, diffTeacherProfile, applyToExistingProfile
} = require('./teacher-identity')
const {
  ensureTrust, ensureAccount, existingAccountFor, profileForUsername, readTrust, scopeEntryFrom,
  DEFAULT_TRUST_STATE, IMPORTABLE_TRUST_STATES, importLiftsTrust
} = require('./teacher-credentials')
const { nextScope, SYNC_MODES } = require('./teacher-scope')
const { hasSchoolList, withSchoolList, schoolListOf } = require('./school-list')
const { formsSyncWarnings } = require('./forms-sync-warnings')
const { sanitizeScope, userTrustFromDoc, trustStateNeedsRepair } = require('../../../routes/device-credential-issue-doc-readers.js')
const {
  createReport, count, addError, addWarning, addUnsafe, addDiff, finalize, mergePersonRows, OUTCOME
} = require('./report')

const TEACHER_FORM_ID = 'user-profile'

/** The shortest a first password taken from the file may be. A 4-digit cell is not a password. */
const MIN_SUPPLIED_PASSWORD = 6

/** Row keys that address the row or drive the import, rather than being profile data. */
const STRUCTURAL_KEYS = [
  'sourcedId', 'status', 'type', 'parentSourcedId', 'metadata', 'identifier',
  // `password` is here so that a column of that name can never reach a profile document, whether it was
  // declared as the password source or refused as a stray.
  'username', 'password', 'school', 'schoolName', '_sourceSheet', '_sourceLine'
]

/** The only keys on which one person's rows may differ: each row is one of her schools. */
const PER_SCHOOL_KEYS = ['school', 'schoolName', '_sourceSheet', '_sourceLine']

/** The exact preview line for a scope change that re-onboards the tablet (owner wording, 2026-11-04). */
const REDOWNLOAD_MESSAGE = 'This user will re-download due to a scope change'

const SCHOOL_LIST_MISSING_MESSAGE = 'The user profile form needs a repeating school input named assigned_schools ' +
  'to give a person more than one school.'
const pathKey = paths => paths.map(path => path.map(node => node.value).join('>')).join('|')
const pathLabels = paths => paths.map(path => leafOf(path).label || leafOf(path).value).join(', ')

const cellText = value => (value === undefined || value === null) ? '' : String(value)
const leafOf = path => path[path.length - 1] || {}
const scopeLabels = entries => entries.map(entry => leafOf(entry.path).label || leafOf(entry.path).value).join(', ')

/** The school ids a stored profile names: its location input and every school on its school list. */
function storedSchoolIds (doc) {
  const inputs = (doc.items || []).flatMap(item => item.inputs || [])
  const location = inputs.find(input => input.name === 'location')
  const paths = [Array.isArray(location && location.value) ? location.value : [], ...schoolListOf(doc)]
  return paths.map(path => String(leafOf(path).value || leafOf(path).id || '')).filter(Boolean)
}

/**
 * The classes a school move takes her off: only classes at a school she had that this row no longer gives her.
 * A move is not a deactivation, or the next recompute would put the old school's children back on her tablet.
 */
function classesLeftByMove (classes, profile, locationPaths) {
  const newIds = new Set(locationPaths.map(path => String(leafOf(path).id)))
  const leftIds = storedSchoolIds(profile).filter(id => !newIds.has(id))
  if (!leftIds.length) return []
  return classes.filter(klass => Array.isArray(klass.teacherProfileIds) && klass.teacherProfileIds.includes(profile._id)
    && Object.values(klass.location || {}).some(id => leftIds.includes(String(id))))
}

const classLabel = klass => {
  const input = (klass.items || []).flatMap(item => item.inputs || []).find(i => i.name === 'class_name')
  return (input && input.value) || klass._id
}

function describeRows (rows, total) {
  return rows >= total ? `every row (${total})` : `${rows} of ${total} rows`
}

/**
 * Field-level warning text, by code (a map, so each kind of problem gets its own explanation).
 */
const FIELD_PROBLEM_MESSAGE = {
  FIELD_NOT_IN_TEMPLATE: (field, rows, total) =>
    `The user-profile form has no input named "${field}", so the value was not written in ` +
    `${describeRows(rows, total)}. Either the column is not one this form collects, or the template is stale.`,
  STATUS_ARCHIVED: (field, rows, total) =>
    `${describeRows(rows, total)} are marked inactive in the file, so those teacher records were ARCHIVED ` +
    'and stop appearing in listings. ⚠️ THIS DOES NOT TAKE A LOGIN AWAY: an archived teacher can still sign ' +
    'in and still syncs the pupils she holds. Removing a teacher is a separate, deliberate act -- drop her ' +
    'classes, reconcile access, then disable her account and revoke her registration token.',
  STATUS_RESTORED: (field, rows, total) =>
    `${describeRows(rows, total)} are archived in the roster but ACTIVE in the file, so those teacher ` +
    'records were UN-ARCHIVED and appear in listings again. The file is the register of record. A row with ' +
    'no status cell counts as active.',
  TRUST_LIFTED: (field, rows, total) =>
    `${describeRows(rows, total)} are locked or blocked but ACTIVE in the file, so those teachers will be ` +
    'UNLOCKED on all devices and can sign in and sync again. The file is the register of record.'
}

function countFieldProblem (problems, code, field) {
  const existing = problems.get(`${code}::${field}`)
  if (existing) { existing.rows++; return }
  problems.set(`${code}::${field}`, { code, field, rows: 1 })
}

/**
 * How many rows this run flipped between active and archived, derived from the field tally.
 * The route gates the access reconcile on this: archiving revokes delivery, so a computed but unwritten revocation would leave tablets receiving the record.
 */
function statusChangeTally (fieldProblems) {
  const rowsFor = code => ((fieldProblems.get(`${code}::status`) || {}).rows) || 0
  const archived = rowsFor('STATUS_ARCHIVED')
  const restored = rowsFor('STATUS_RESTORED')
  return { archived, restored, total: archived + restored }
}

/** A run id derived from its own contents. Deliberately excludes anything credential-shaped. */
function runIdFor (rows, actor, entity) {
  // No clock in the hash: an identical re-run gives the same id; `entity` keeps teacher and class runs apart.
  return crypto.createHash('sha256')
    .update(JSON.stringify({ entity, rows, actor: actor && actor.username }))
    .digest('hex').slice(0, 16)
}

/**
 * Import teachers.
 * @param {object} db - the group database
 * @param {object} args
 * @param {object[]} args.rows
 * @param {object} args.options - `{dryRun, allowUnsafe, trustState, accountMode, usernameSource, passwordFrom, syncMode, addLocations}`; see teacher-scope.js
 * @param {object} args.locationList
 * @param {string} args.groupId
 * @param {object} [args.actor]
 * @param {object} [args.credentials] - injectable `{ensureTrust, ensureAccount, existingAccountFor}`,
 *   so the orchestration is testable without a CouchDB
 * @param {() => string} [args.newPassword]
 * @param {Array} [args.formsInfo] - the group's forms.json entries, for the form sync warnings
 */
async function importTeachers (db, {
  rows = [], options = {}, locationList, groupId, actor, formsInfo = [],
  credentials = { ensureTrust, ensureAccount, existingAccountFor, profileForUsername, readTrust },
  newPassword = generatePassword
} = {}) {
  const report = createReport()
  const trustState = options.trustState || DEFAULT_TRUST_STATE
  const usernameSource = options.usernameSource === 'derive' ? 'derive' : 'file'
  // DEFAULT IS NO LOGINS. Issuing credentials in bulk has to be asked for, not arrived at: a mode that
  // is on unless you turn it off is one an operator can reach by not reading the screen.
  const createAccounts = options.accountMode === 'create'
  const passwordFrom = createAccounts && options.passwordFrom ? String(options.passwordFrom) : ''

  if (!IMPORTABLE_TRUST_STATES.includes(trustState)) {
    const error = new Error(
      `An import may set trust to ${IMPORTABLE_TRUST_STATES.join(' or ')}, not "${trustState}". Blocking a ` +
      'user is a decision about a named person, not something a spreadsheet cell should be able to do.')
    error.badRequest = true
    error.code = 'TRUST_STATE_NOT_IMPORTABLE'
    throw error
  }

  const syncMode = options.syncMode === undefined ? 'default' : options.syncMode
  // A real `true` only: a JSON string "false" must not add schools to anyone.
  const addLocations = options.addLocations === true
  if (!SYNC_MODES.includes(syncMode)) {
    const error = new Error(`Sync must be one of ${SYNC_MODES.join(', ')}, not "${syncMode}".`)
    error.badRequest = true
    error.code = 'SYNC_MODE_UNKNOWN'
    throw error
  }

  // Fail before touching anything if the group cannot attribute a record or shape one.
  const createdBy = await requireServiceAccountId(db)
  const template = (await requireTemplate(db, TEACHER_FORM_ID)).template

  const inputNames = new Set(eachInput({ items: template.items }).map(({ input }) => input.name))
  const index = indexLocations(locationList)
  let rosterClasses = null
  const allClasses = async () => rosterClasses || (rosterClasses = await readRosterClasses(db))

  // The profile's school list (school-list.js). Add locations only makes sense on a form that can hold
  // more than one school, so without the group the whole import is refused before anything is planned.
  const schoolListOn = hasSchoolList(inputNames)
  if (addLocations && !schoolListOn) {
    const error = new Error(SCHOOL_LIST_MISSING_MESSAGE)
    error.badRequest = true
    error.code = 'SCHOOL_LIST_INPUT_MISSING'
    throw error
  }

  // Every profile this import has ever written, by `sisId`. Only these are matched on an id: a profile a
  // device created has no `sisId`, and inventing one for it from a name is the thing the contract forbids.
  const importedTeachers = await readTeacherProfiles(db)
  const bySisId = new Map(importedTeachers.filter(doc => doc.sisId).map(doc => [doc.sisId, doc]))

  // Resolve every username first, before any write: a collision is a property of the whole file.
  const resolved = rows.map((row, rowIndex) => {
    const { username, derived } = deriveUsername(row, { derive: usernameSource === 'derive' })
    return { row, rowIndex, username, derived, sourcedId: row.sourcedId }
  })

  const byUsername = new Map()
  for (const entry of resolved) {
    if (!entry.username) continue
    const seen = byUsername.get(entry.username)
    if (seen) seen.push(entry); else byUsername.set(entry.username, [entry])
  }

  const refusedRows = new Set()

  for (const entry of resolved) {
    if (!entry.sourcedId) {
      addError(report, {
        row: entry.row, rowIndex: entry.rowIndex, code: 'SOURCED_ID_REQUIRED', field: 'sourcedId',
        message: 'A teacher row needs a sourcedId. It is the only key -- names are never matched on.'
      })
      refusedRows.add(entry.rowIndex)
      continue
    }
    // A password column nobody DECLARED is a mistake -- refused rather than ignored, because ignoring it
    // hands out passwords that do not work. One named in `passwordFrom` is a decision, and is used.
    if (entry.row.password !== undefined && passwordFrom !== 'password') {
      addError(report, {
        row: entry.row, rowIndex: entry.rowIndex, code: 'PASSWORD_IN_FILE', field: 'password',
        message: 'This file has a password column that this import was not told to use. Either choose it ' +
          'as the password source deliberately, or remove it -- a password in a spreadsheet is a password ' +
          'in every copy of that file.'
      })
      refusedRows.add(entry.rowIndex)
      continue
    }
    // A password taken from a column has to actually be there and be usable. A blank or two-character cell
    // would otherwise become an account nobody can sign into, discovered one teacher at a time.
    if (passwordFrom) {
      const supplied = String(entry.row[passwordFrom] === undefined ? '' : entry.row[passwordFrom]).trim()
      if (!supplied) {
        addError(report, {
          row: entry.row, rowIndex: entry.rowIndex, code: 'PASSWORD_SOURCE_MISSING', field: passwordFrom,
          message: `The first password is taken from "${passwordFrom}" and this row has none. Fill it in, ` +
            'or let the server generate passwords instead.'
        })
        refusedRows.add(entry.rowIndex)
        continue
      }
      if (supplied.length < MIN_SUPPLIED_PASSWORD) {
        addError(report, {
          row: entry.row, rowIndex: entry.rowIndex, code: 'PASSWORD_SOURCE_WEAK', field: passwordFrom,
          message: `"${passwordFrom}" is ${supplied.length} characters on this row, and a first password ` +
            `needs at least ${MIN_SUPPLIED_PASSWORD}.`
        })
        refusedRows.add(entry.rowIndex)
        continue
      }
      entry.password = supplied
    }

    if (!entry.username) {
      // Not an error when this run issues no logins: a profile waiting to be claimed is the whole point of
      // that mode, and the teacher picks her own name on the tablet.
      if (!createAccounts) continue
      addError(report, {
        row: entry.row, rowIndex: entry.rowIndex,
        code: usernameSource === 'file' ? 'USERNAME_NOT_SUPPLIED' : 'USERNAME_UNRESOLVABLE', field: 'username',
        message: usernameSource === 'file'
          ? 'This row has no username. Add a username column: the import will not invent a login name for ' +
            'a real person, because nothing in the file says which of two similar names is whose.'
          : 'This row has no username and no name to derive one from. Add a username column.'
      })
      refusedRows.add(entry.rowIndex)
      continue
    }
    if (!USERNAME_PATTERN.test(entry.username)) {
      addError(report, {
        row: entry.row, rowIndex: entry.rowIndex, code: 'USERNAME_INVALID', field: 'username',
        value: entry.username,
        message: `"${entry.username}" cannot be a username. Use 3-64 characters: letters, digits, dot, ` +
          'dash or underscore, starting with a letter or digit. It has to be typed on a tablet by somebody ' +
          'who was told it out loud.'
      })
      refusedRows.add(entry.rowIndex)
      continue
    }

    // A collision inside the file. Never auto-resolved -- appending a digit decides for the operator which
    // of two real people gets which login, and the answer moves as rows are added.
    // Rows sharing one sourcedId are ONE person (a row per school), so they share her username by design.
    const sharing = (byUsername.get(entry.username) || []).filter(other => other.sourcedId !== entry.sourcedId)
    if (sharing.length > 0) {
      const others = sharing.map(other => other.sourcedId || `row ${other.rowIndex + 1}`)
      addError(report, {
        row: entry.row, rowIndex: entry.rowIndex, code: 'USERNAME_COLLISION', field: 'username',
        value: entry.username,
        message: `"${entry.username}" is the username for more than one row in this file ` +
          `(also ${others.join(', ')}). Add a username column and decide who gets which -- the importer ` +
          'will not choose for you.'
      })
      refusedRows.add(entry.rowIndex)
    }
  }

  // One person per sourcedId: rows (one per school) must agree on everything but the school, and a refused row refuses her whole.
  const people = new Map()
  for (const entry of resolved) {
    if (!entry.sourcedId) continue
    const rowsOf = people.get(entry.sourcedId)
    if (rowsOf) rowsOf.push(entry); else people.set(entry.sourcedId, [entry])
  }
  for (const [sourcedId, personRows] of people) {
    if (personRows.length < 2) continue
    const first = personRows[0].row
    const keys = [...new Set(personRows.flatMap(entry => Object.keys(entry.row)))]
    const differing = keys.filter(key => !PER_SCHOOL_KEYS.includes(key))
      .find(key => personRows.some(entry => cellText(entry.row[key]) !== cellText(first[key])))
    if (differing === undefined) continue
    for (const entry of personRows) {
      addError(report, {
        row: entry.row, rowIndex: entry.rowIndex, code: 'PERSON_ROWS_DISAGREE', field: differing,
        value: cellText(entry.row[differing]),
        message: `The rows for ${sourcedId} disagree on "${differing}". One person's rows may differ only in ` +
          'the school -- make every other column the same on all of them.'
      })
      refusedRows.add(entry.rowIndex)
    }
  }
  for (const personRows of people.values()) {
    if (personRows.some(entry => refusedRows.has(entry.rowIndex))) personRows.forEach(entry => refusedRows.add(entry.rowIndex))
  }

  // --- apply -----------------------------------------------------------------------------------------
  const fieldProblems = new Map()
  const statusProblems = new Map()
  const schoolNameProblems = new Map()
  const runId = runIdFor(rows, actor, 'teachers')
  const planned = []
  const accounts = []

  // What the scope rule makes of this person's stored scope -- the same call `ensureTrust` makes at apply.
  const scopePreview = (trust, locationPaths) => {
    const stored = (trust && trust.syncScope) || []
    const fileEntries = locationPaths.map(path => scopeEntryFrom(path, locationList && locationList.id)).filter(Boolean)
    const next = nextScope({ existing: stored, fileEntries, syncMode, addLocations })
    const change = next.changed
      ? { field: 'syncScope', from: scopeLabels(sanitizeScope(stored)) || 'none', to: scopeLabels(next.scope) || 'none' }
      : null
    return { next, change }
  }
  const noteRedownload = (next, row, rowIndex) => {
    if (next.redownload) addWarning(report, { row, rowIndex, code: 'REDOWNLOAD', message: REDOWNLOAD_MESSAGE })
  }
  const outcomeTotal = () => report.created + report.updated + report.unchanged + report.skipped
  // The profile's school list becomes the scope's schools; null when the form has no list or it already matches.
  const listChangeFor = (doc, next) => {
    if (!schoolListOn) return null
    const wanted = next.scope.map(entry => entry.path)
    const stored = schoolListOf(doc)
    if (pathKey(wanted) === pathKey(stored)) return null
    return { change: { field: 'assigned_schools', from: pathLabels(stored) || 'none', to: pathLabels(wanted) || 'none' }, paths: wanted }
  }

  for (const personRows of people.values()) {
    const entry = personRows[0]
    const { row, rowIndex, username, derived, sourcedId } = entry
    const outcomesBefore = outcomeTotal()
    // `finally`, because every branch below leaves with `continue`. A person is ONE outcome (or her
    // errors); her other rows are accounted as merged into it, so `finalize` still reconciles every row.
    try {
      if (refusedRows.has(rowIndex)) continue

      // Profile data is everything the row carries that the FORM declares. The template is the authority, as
      // it is for students: a field the form does not collect is reported once, never invented.
      const fields = {}
      for (const [key, value] of Object.entries(row)) {
        if (STRUCTURAL_KEYS.includes(key)) continue
        if (value === undefined || value === null || value === '') continue
        if (!inputNames.has(key)) { countFieldProblem(fieldProblems, 'FIELD_NOT_IN_TEMPLATE', key); continue }
        fields[key] = value
      }

      // Archiving hides her record but leaves login, trust and `accessUserIds` untouched; revoking is a separate act.
      const { wanted: wantedStatus, unrecognised } = parseStatus(row)
      if (unrecognised !== null) {
        countFieldProblem(statusProblems, 'STATUS_UNRECOGNISED', unrecognised)
        addError(report, {
          row, rowIndex, code: 'STATUS_UNRECOGNISED', field: 'status', value: unrecognised,
          message: `"${unrecognised}" is not a status this import understands. Use "active" or "tobedeleted" ` +
            '(a blank cell means active). It was NOT read as active.'
        })
        continue
      }

      // Every school she is given, one per row, in file order. One that does not resolve refuses her whole.
      const locationPaths = []
      let schoolMissing = false
      for (const { row: schoolRow, rowIndex: schoolRowIndex } of personRows) {
        if (!schoolRow.school) continue
        const resolvedPath = resolvePath(index, schoolRow.school)
        if (!resolvedPath) {
          addError(report, {
            row: schoolRow, rowIndex: schoolRowIndex, code: 'SCHOOL_NOT_FOUND', field: 'school', value: schoolRow.school,
            message: `No school in the location list matches "${schoolRow.school}". Import the schools first.`
          })
          schoolMissing = true
          continue
        }
        noteSchoolNameMismatch(schoolNameProblems, {
          row: schoolRow, rowIndex: schoolRowIndex, code: schoolRow.school, path: resolvedPath, schoolName: schoolRow.schoolName
        })
        if (!locationPaths.some(path => leafOf(path).id === leafOf(resolvedPath).id)) locationPaths.push(resolvedPath)
      }
      if (schoolMissing) continue
      if (!schoolListOn && locationPaths.length > 1) {
        for (const { row: schoolRow, rowIndex: schoolRowIndex } of personRows) {
          addError(report, { row: schoolRow, rowIndex: schoolRowIndex, code: 'SCHOOL_LIST_INPUT_MISSING', field: 'school', message: SCHOOL_LIST_MISSING_MESSAGE })
        }
        continue
      }
      if (!addLocations && locationPaths.length > 1) {
        addWarning(report, {
          row, rowIndex, code: 'SEVERAL_SCHOOLS_REPLACE',
          message: `${row.name || sourcedId} will have exactly these schools: ` +
            `${locationPaths.map(path => leafOf(path).label || leafOf(path).id).join(', ')}. Other schools are removed.`
        })
      }
      // The profile keeps ONE location, so every existing reader keeps working: her first school -- except
      // that Add locations never moves a profile that already has one.
      const locationPath = locationPaths[0] || []
      const profilePathFor = doc => (addLocations && doc.location && Object.keys(doc.location).length > 0) ? [] : locationPath

      const existing = bySisId.get(sourcedId)

      if (existing) {
        const storedUsername = usernameOf(existing)
        if (storedUsername && storedUsername !== username) {
          // Refused, not applied. The account document's id is keyed on the username, so a rename is a
          // remove-and-write across two databases, and the half-completed version of that is the orphaned row
          // nobody can diagnose.
          addError(report, {
            row, rowIndex, code: 'USERNAME_WOULD_CHANGE', field: 'username', value: username,
            message: `${sourcedId} already signs in as "${storedUsername}" and this file says ` +
              `"${username}". A username is a login and the import will not rebind one. Change it ` +
              'deliberately from the user\'s own screen, or put the existing name in the file.'
          })
          continue
        }

        const changes = diffTeacherProfile(existing, fields, { locationPath: profilePathFor(existing), template, username })
        const statusChange = statusDiff(existing, wantedStatus)
        if (statusChange) {
          changes.push(statusChange)
          countFieldProblem(fieldProblems, statusChange.to === INACTIVE ? 'STATUS_ARCHIVED' : 'STATUS_RESTORED', 'status')
        }
        // Not even READ in self-registration mode: `accountsDb()` creates the store on contact, and a group
        // that issues no logins should not acquire a database of password hashes as a side effect of a
        // dry run (`teacher-credentials.js`).
        const account = createAccounts ? await credentials.existingAccountFor(groupId, existing._id) : null
        const needsAccount = createAccounts && !(account && account.passwordHash && account.active !== false)

        // A row is unchanged only when every document it owns is: the trust store is invisible to a profile diff.
        const trust = await credentials.readTrust(groupId, existing._id)
        const settledTrust = userTrustFromDoc(trust)
        const needsTrust = !settledTrust
        const repairTrust = trustStateNeedsRepair(trust)
        // A blocked (or locked/unconfirmed) teacher the file says is active is not an unchanged row: `ensureTrust` unblocks her in the apply loop.
        // Not redundant with `needsAccount`: self-registration mode has no account, so without this term unblock-by-import is dead there.
        const blockedButActive = importLiftsTrust(settledTrust, trustState) && statusOf(existing) !== INACTIVE
        const { next, change: scopeChange } = scopePreview(trust, locationPaths)
        const listChange = listChangeFor(existing, next)
        if (listChange) changes.push(listChange.change)

        if (changes.length === 0 && !needsAccount && !needsTrust && !repairTrust && !next.changed && !blockedButActive) {
          count(report, OUTCOME.UNCHANGED)
          accounts.push({
            sourcedId, username: (account && account.username) || username, profileId: existing._id,
            action: createAccounts ? 'exists' : 'self-registers'
          })
          continue
        }

        // Captured BEFORE the credential findings are appended: they are reasons to run the apply loop, not
        // reasons to rewrite the profile. Writing it anyway would spend 48 revisions and a sync payload to
        // change nothing, which is the cost of the blunt "import anyway" this replaces.
        const profileDirty = changes.length > 0

        // Named in the diff so the operator sees WHY a row they expected to be unchanged is being touched.
        // A count of "1 updated" over an unexplained row is the thing the dry run exists to prevent.
        if (needsTrust) changes.push({ field: 'syncTrustState', from: 'missing', to: trustState })
        if (blockedButActive) changes.push({ field: 'syncTrustState', from: repairTrust ? trust.syncTrustState : settledTrust, to: trustState })
        else if (repairTrust) changes.push({ field: 'syncTrustState', from: trust.syncTrustState, to: settledTrust })
        if (blockedButActive && (settledTrust === 'locked' || settledTrust === 'blocked')) countFieldProblem(fieldProblems, 'TRUST_LIFTED', 'syncTrustState')
        if (scopeChange) changes.push(scopeChange)
        noteRedownload(next, row, rowIndex)
        addDiff(report, { row, rowIndex, kind: 'updated', sourcedId, name: row.name, changes })
        count(report, OUTCOME.UPDATED)
        const { doc: updated, findings } = applyToExistingProfile(existing, fields, { locationPath: profilePathFor(existing), template, username })
        if (listChange) withSchoolList(updated, listChange.paths, template)
        for (const finding of findings) addWarning(report, Object.assign({ row, rowIndex }, finding))
        applyStatus(updated, wantedStatus)
        updated.importRunId = runId
        // Add locations never moves anyone, and a row with no school says nothing about where she is.
        const leaveClasses = (!addLocations && locationPaths.length)
          ? classesLeftByMove(await allClasses(), existing, locationPaths) : []
        if (leaveClasses.length) {
          addWarning(report, {
            row, rowIndex, code: 'LEAVES_OLD_SCHOOL_CLASSES', field: 'school', value: row.school,
            message: `${row.name || sourcedId} moves school and is taken off ${leaveClasses.length} class(es) at ` +
              `the school she leaves: ${leaveClasses.map(classLabel).join(', ')}.`
          })
        }
        planned.push({
          rowIndex, sourcedId, username, password: entry.password, profile: updated, locationPath, locationPaths,
          // A status flip is a profile change like any other -- without this the write is skipped as "the
          // credentials needed work but the profile did not" and the flag never lands.
          isNew: false, needsAccount, profileDirty: profileDirty || !!statusChange, name: row.name,
          leaveClassIds: leaveClasses.map(klass => klass._id)
        })
        accounts.push({
          sourcedId, username, profileId: existing._id,
          action: needsAccount ? 'created' : (createAccounts ? 'exists' : 'self-registers')
        })
        continue
      }

      // (b) Adoption by username -- the self-registered teacher who has no `sisId`. Only possible when this
      // row names a login; in self-registration mode nobody has one yet, so there is nothing to adopt.
      const adopted = username ? await credentials.profileForUsername(db, groupId, username) : null

      // Adopt only a profile with no id yet: one with a different `sisId` is another person, and stamping over it would make her unmatchable.
      if (adopted && adopted.sisId && adopted.sisId !== sourcedId) {
        addError(report, {
          row, rowIndex, code: 'SOURCED_ID_MISMATCH', field: 'username', value: username,
          message: `"${username}" is already the login of ${adopted.sisId}, and this row is ${sourcedId}. ` +
            'Two different people cannot share one login. Give this row its own username, or correct the ' +
            'sourcedId if they are the same person.'
        })
        continue
      }

      if (adopted) {
        if (derived) {
          // A derived username matching an existing login is a GUESS that two records are one person. It may
          // well be right, and it may be two teachers who share a first and last name. Reported as unsafe so
          // the operator decides, rather than merged silently.
          addUnsafe(report, {
            row, rowIndex, code: 'ADOPTS_EXISTING_LOGIN', field: 'username', value: username,
            message: `"${username}" was worked out from the name in this row, and it is already the login of ` +
              `an existing profile (${adopted._id}). That is probably the same person -- but it is a guess. ` +
              'Put the username in the file to confirm it, or allow unsafe rows to accept the match.'
          })
          if (!options.allowUnsafe) { count(report, OUTCOME.SKIPPED); continue }
        }
        const changes = diffTeacherProfile(adopted, fields, { locationPath: profilePathFor(adopted), template, username })
        const adoptedStatusChange = statusDiff(adopted, wantedStatus)
        if (adoptedStatusChange) {
          changes.push(adoptedStatusChange)
          countFieldProblem(fieldProblems,
            adoptedStatusChange.to === INACTIVE ? 'STATUS_ARCHIVED' : 'STATUS_RESTORED', 'status')
        }
        const { next: adoptedNext, change: adoptedScopeChange } = scopePreview(await credentials.readTrust(groupId, adopted._id), locationPaths)
        const adoptedListChange = listChangeFor(adopted, adoptedNext)
        if (adoptedListChange) changes.push(adoptedListChange.change)
        if (adoptedScopeChange) changes.push(adoptedScopeChange)
        noteRedownload(adoptedNext, row, rowIndex)
        addDiff(report, { row, rowIndex, kind: 'updated', sourcedId, name: row.name, changes })
        count(report, OUTCOME.UPDATED)
        const { doc: updated, findings } = applyToExistingProfile(adopted, fields, { locationPath: profilePathFor(adopted), template, username })
        if (adoptedListChange) withSchoolList(updated, adoptedListChange.paths, template)
        for (const finding of findings) addWarning(report, Object.assign({ row, rowIndex }, finding))
        applyStatus(updated, wantedStatus)
        // The one thing adoption writes that an update does not: the id, so the next run matches on (a).
        updated.sisId = sourcedId
        updated.rosterTeacher = true
        updated.importRunId = runId
        planned.push({ rowIndex, sourcedId, username, profile: updated, locationPath, locationPaths, isNew: false, needsAccount: false, adopted: true, name: row.name })
        accounts.push({ sourcedId, username, profileId: adopted._id, action: 'exists' })
        continue
      }

      let built
      try {
        built = buildTeacherProfile({
          template, fields, sisId: sourcedId, username, createdBy, groupId, locationPath, importRunId: runId,
          requireUsername: createAccounts
        })
      } catch (error) {
        addError(report, { row, rowIndex, code: 'PROFILE_BUILD_FAILED', message: error.message })
        continue
      }
      for (const finding of built.findings) {
        if (finding.code === 'FIELD_NOT_IN_TEMPLATE') countFieldProblem(fieldProblems, finding.code, finding.field)
        else addWarning(report, Object.assign({ row, rowIndex }, finding))
      }
      if (applyStatus(built.doc, wantedStatus)) countFieldProblem(fieldProblems, 'STATUS_ARCHIVED', 'status')
      const createdList = listChangeFor(built.doc, scopePreview(null, locationPaths).next)
      if (createdList) withSchoolList(built.doc, createdList.paths, template)
      addDiff(report, { row, rowIndex, kind: 'created', sourcedId, name: row.name, changes: [] })
      count(report, OUTCOME.CREATED)
      planned.push({
        rowIndex, sourcedId, username, password: entry.password, profile: built.doc, locationPath, locationPaths, isNew: true,
        needsAccount: createAccounts, name: row.name
      })
      accounts.push({
        sourcedId, username, profileId: options.dryRun ? null : built.doc._id,
        action: createAccounts ? 'created' : 'self-registers'
      })
    } finally {
      const personIndexes = new Set(personRows.map(item => item.rowIndex))
      const erroredRows = new Set(report.errors.filter(error => personIndexes.has(error.rowIndex)).map(error => error.rowIndex)).size
      const decided = outcomeTotal() > outcomesBefore ? 1 : 0
      mergePersonRows(report, { rows: personRows.length, errored: erroredRows, decided })
    }
  }

  for (const [, problem] of fieldProblems) {
    addWarning(report, {
      code: problem.code,
      field: problem.field,
      message: (FIELD_PROBLEM_MESSAGE[problem.code] || FIELD_PROBLEM_MESSAGE.FIELD_NOT_IN_TEMPLATE)(
        problem.field, problem.rows, rows.length)
    })
  }

  reportSchoolNameMismatches(report, schoolNameProblems)

  // Once per import, never per row: these are settings of the group's forms, not of anyone in the file.
  for (const warning of formsSyncWarnings(formsInfo)) addWarning(report, warning)

  for (const [, problem] of statusProblems) {
    addWarning(report, {
      code: 'STATUS_UNRECOGNISED',
      field: 'status',
      value: problem.field,
      message: `"${problem.field}" is not a status this import understands, and it appears in ` +
        `${describeRows(problem.rows, rows.length)}. Use "active" or "tobedeleted"; a blank cell means active.`
    })
  }

  finalize(report, rows.length)

  const result = {
    report,
    importRunId: runId,
    trustState,
    // Every login this run would create or leave alone, with the profile it binds to. THE POINT OF THE DRY
    // RUN: the operator has to read these names to real people, so they see them before anything exists.
    accounts,
    wouldWrite: planned.length,
    applied: false,
    written: 0,
    statusChanges: statusChangeTally(fieldProblems),
    // Read by `wideReconcileReason`: a class that lost a teacher needs the wide pass, or her old school's
    // registers and eval-log rows keep flowing to her (finding 75, same shape).
    teacherChanges: { total: planned.reduce((sum, plan) => sum + ((plan.leaveClassIds || []).length), 0) },
    // WHO to shut out, for the departure act the route performs after the write. Read off the planned
    // profiles rather than from the status diffs, so it also covers a teacher archived by an EARLIER run,
    // before that act existed -- acting on an already-shut door is a no-op, and missing one is not.
    deactivatedProfileIds: planned
      .filter(entry => entry.profile && statusOf(entry.profile) === INACTIVE)
      .map(entry => entry.profile._id),
    usernameSource,
    accountMode: createAccounts ? 'create' : 'none',
    passwordFrom: passwordFrom || undefined,
    credentialNote: !createAccounts
      ? 'This run creates NO logins. Each teacher registers herself on the tablet and claims the profile ' +
        'imported for her, choosing her own username and password. That needs a claim field configured for ' +
        'this group -- without one there is no way for her to find her profile, and she will create a ' +
        'second one instead.'
      : planned.some(p => p.needsAccount)
        ? (passwordFrom
            ? `Applying creates logins whose first password is each row's "${passwordFrom}". That value is ` +
              'in every copy of this file, so treat the file as the credential list it now is. Each ' +
              'password must be changed at first sign-in.'
            : 'Applying creates logins. Each first password is shown ONCE in the response and is never ' +
              'stored -- copy them before closing. Every account must be changed at first sign-in.')
        : undefined,
    // Said out loud because a scope is the field an operator will assume grants something. It does not:
    // these users still sync their own records plus the students assigned to them, and nothing else.
    scopeNote: planned.some(p => (p.locationPath || []).length)
      ? 'Each teacher\'s school is recorded on her sync scope as upload-only. It grants no extra download ' +
        '-- she still receives only her own records and the students assigned to her -- and it is there so ' +
        'that an administrator promoting a head teacher or a reviewer to read the school has the right ' +
        'location already filled in. With Sync left at the group default, a school already on her scope keeps ' +
        'whatever direction an administrator gave it, and a different school replaces it.'
      : undefined,
    trustNote: trustState === 'trusted'
      ? 'These users are being trusted outright, so they reach group data as soon as they sign in. ' +
        'A teacher marked active who was unconfirmed, locked or blocked is let back in; a trusted one is never lowered.'
      : 'These users land unconfirmed: the login works and they reach NO group data until an administrator ' +
        'confirms them.'
  }

  const refuse = report.errors.length > 0 || (!options.allowUnsafe && report.unsafe.length > 0)
  if (options.dryRun || refuse || planned.length === 0) return result

  // The audit document is written in two passes without any credential: planned figures before writes, actual figures after.
  const runDocId = `roster-run:${runId}`
  const baseRunDoc = {
    _id: runDocId,
    type: 'roster-run',
    entity: 'teachers',
    startedAt: Date.now(),
    actor,
    trustState,
    // The mode is recorded, the passwords are not. "Were these logins issued by us or chosen by them?" is
    // the first question asked when an account is disputed months later.
    usernameSource,
    accountMode: createAccounts ? 'create' : 'none',
    passwordFrom: passwordFrom || undefined
  }
  // runIdFor is clock-free, so re-running the same file yields the same id — carry the current _rev so each
  // pass (and a whole retried run) overwrites its own prior audit doc rather than 409ing on a plain create.
  async function putRun (fields) {
    const doc = Object.assign({}, baseRunDoc, fields)
    try { doc._rev = (await db.get(runDocId))._rev } catch (error) { if (error.status !== 404) throw error }
    await db.put(doc)
  }

  await putRun({
    status: 'started',
    plannedCounts: {
      created: report.created, updated: report.updated, unchanged: report.unchanged, errors: report.errors.length
    }
  })

  const issued = []
  const failures = []
  // What this run actually wrote -- the trace a rollback reads. Built during the loop, so a row that failed
  // at its profile or trust is NOT recorded as touched.
  const touched = []

  // Per row, sequentially, in the order profile -> trust -> account. Not `bulkDocs`: the three documents
  // live in three databases and the ORDER is the only protection there is (`teacher-credentials.js`).
  for (const plan of planned) {
    let profileWritten = false
    // A row kept only because its trust or scope was missing has a profile that is already correct. Putting
    // it would burn a revision and push an identical document to every device that syncs it.
    if (plan.profileDirty !== false) {
      try {
        await db.put(plan.profile)
        profileWritten = true
      } catch (error) {
        failures.push({ sourcedId: plan.sourcedId, stage: 'profile', message: error.message })
        continue
      }
    }
    try {
      // The school goes onto the trust document with `direction: 'up'` (granting nothing; see `scopeEntryFrom`).
      // `archived` lets `ensureTrust` lift a block for a teacher this run leaves active.
      await credentials.ensureTrust(groupId, plan.profile._id, trustState, {
        locationPath: plan.locationPath,
        locationPaths: plan.locationPaths,
        locationListId: locationList && locationList.id,
        archived: statusOf(plan.profile) === INACTIVE,
        syncMode,
        addLocations
      })
    } catch (error) {
      // The profile exists and no login does, which is the safe half-state: nothing can sign in, and the
      // next run completes it.
      failures.push({ sourcedId: plan.sourcedId, stage: 'trust', message: error.message })
      continue
    }
    // Profile and trust are durable: record the row as touched, then take her off the old school's classes
    // (re-reading each class so a concurrent class import is not overwritten).
    for (const classId of (plan.leaveClassIds || [])) {
      try {
        const klass = await db.get(classId)
        const keep = ids => (Array.isArray(ids) ? ids : []).filter(id => id !== plan.profile._id)
        if ((klass.teacherProfileIds || []).includes(plan.profile._id) || (klass.accessUserIds || []).includes(plan.profile._id)) {
          await db.put(Object.assign({}, klass, {
            teacherProfileIds: keep(klass.teacherProfileIds), accessUserIds: keep(klass.accessUserIds)
          }))
        }
      } catch (error) {
        failures.push({ sourcedId: plan.sourcedId, stage: 'classes', classId, message: error.message })
      }
    }
    const touch = {
      _id: plan.profile._id,
      action: plan.isNew ? 'created' : (profileWritten ? 'updated' : 'credentials'),
      sisId: plan.sourcedId
    }
    if (plan.needsAccount) {
      try {
        const account = await credentials.ensureAccount(
          groupId, plan.profile._id, plan.username, plan.password || newPassword())
        if (account.password) {
          issued.push({ sourcedId: plan.sourcedId, username: account.username, password: account.password })
        }
      } catch (error) {
        failures.push({ sourcedId: plan.sourcedId, stage: 'account', code: error.code, message: error.message })
        touch.accountFailed = true
      }
    }
    touched.push(touch)
  }

  // The second pass: what actually happened.
  await putRun({
    status: failures.length ? 'partial' : 'completed',
    counts: {
      written: touched.length,
      failed: failures.length,
      accountsFailed: failures.filter(failure => failure.stage === 'account').length
    },
    touched,
    failures: failures.length ? failures : undefined
  })

  result.applied = true
  result.written = planned.length - failures.length
  // Shown ONCE. Not in the audit document, not in a log, not recoverable -- a reset is a deliberate act.
  result.issuedCredentials = issued
  if (failures.length) {
    result.failures = failures
    result.failureNote = 'Some rows did not complete. A row that failed before its account was created has ' +
      'no login and can be re-imported safely; re-importing never rotates a password that already works.'
  }
  return result
}

module.exports = { TEACHER_FORM_ID, STRUCTURAL_KEYS, importTeachers }
