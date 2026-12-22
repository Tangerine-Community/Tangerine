/**
 * Period close: end a term as an admin act (never a clock crossing). Nothing is deleted, classes are marked `closed`.
 * Access is removed by full reconciler recompute, never by subtraction; teachers wholly inside the period get the per-user lock.
 * Spanning teachers (also in an open period) lose the closed classes but are not locked by default.
 */

const crypto = require('crypto')
const { periodKeyOf, UNIDENTIFIED } = require('./periods')
const { declaredEnrolmentsOf } = require('./classes')
const { readStudentCores, readRosterClasses } = require('./roster-repository')

function normalise (value) {
  return String(value === undefined || value === null ? '' : value).trim()
}

function periodOf (klass) {
  const key = periodKeyOf(klass)
  return key === null ? UNIDENTIFIED : key
}

function teachersOf (klass) {
  return (Array.isArray(klass.teacherProfileIds) ? klass.teacherProfileIds : []).filter(id => normalise(id) !== '')
}

/** A class still delivering access. A closed one is inert but still present. */
function isOpen (klass) {
  return klass.closed !== true
}

const readClasses = readRosterClasses
const readCores = readStudentCores

/**
 * Who and what a close of `period` would touch, and what it would touch BEYOND that period.
 *
 * Read-only. This is the "read before you act" half, and it is meant to be inspected on its own: the counts
 * exist so that ending teachers' access to their data is never a blind act.
 *
 * @param {object} db - the group database
 * @param {string} period - a period key as `GET /roster/periods` reports it, e.g. `2026-1`
 */
async function resolveBlastRadius (db, period) {
  const key = normalise(period)
  const allClasses = await readClasses(db)
  const cores = await readCores(db)

  const inPeriod = allClasses.filter(klass => periodOf(klass) === key)
  const inPeriodIds = new Set(inPeriod.map(klass => klass._id))

  // What each teacher and each child ALSO holds elsewhere. Built from the classes that are still open:
  // a class in an already-closed period delivers nothing, so it cannot be a reason to spare a teacher.
  const otherPeriodsByTeacher = new Map()
  const openClassIdsToPeriod = new Map()
  for (const klass of allClasses) {
    const klassPeriod = periodOf(klass)
    if (klassPeriod === key || !isOpen(klass)) continue
    openClassIdsToPeriod.set(klass._id, klassPeriod)
    for (const teacherId of teachersOf(klass)) {
      if (!otherPeriodsByTeacher.has(teacherId)) otherPeriodsByTeacher.set(teacherId, new Set())
      otherPeriodsByTeacher.get(teacherId).add(klassPeriod)
    }
  }

  const classesByTeacher = new Map()
  for (const klass of inPeriod) {
    for (const teacherId of teachersOf(klass)) {
      if (!classesByTeacher.has(teacherId)) classesByTeacher.set(teacherId, [])
      classesByTeacher.get(teacherId).push(klass._id)
    }
  }

  const studentIds = new Set()
  const studentsSpanning = new Set()
  const studentCountByClassId = new Map()
  for (const core of cores) {
    const enrolments = declaredEnrolmentsOf(core) || []
    let touched = false
    const otherPeriods = new Set()
    for (const classId of enrolments) {
      if (inPeriodIds.has(classId)) {
        touched = true
        studentCountByClassId.set(classId, (studentCountByClassId.get(classId) || 0) + 1)
      } else if (openClassIdsToPeriod.has(classId)) {
        otherPeriods.add(openClassIdsToPeriod.get(classId))
      }
    }
    if (!touched) continue
    studentIds.add(core._id)
    if (otherPeriods.size > 0) studentsSpanning.add(core._id)
  }

  const teachers = [...classesByTeacher.entries()]
    .map(([userProfileId, classIds]) => {
      const otherPeriods = [...(otherPeriodsByTeacher.get(userProfileId) || [])].sort()
      return {
        userProfileId,
        classes: classIds,
        spansOtherPeriods: otherPeriods.length > 0,
        otherPeriods
      }
    })
    .sort((a, b) => a.userProfileId.localeCompare(b.userProfileId))
  const warnings = []
  const spanningTeachers = teachers.filter(teacher => teacher.spansOtherPeriods)
  if (spanningTeachers.length > 0) {
    warnings.push({
      code: 'TEACHERS_SPAN_OTHER_PERIODS',
      message: `${spanningTeachers.length} of ${teachers.length} teachers also hold classes in another ` +
        'open period. They are NOT locked by default -- locking them would cut them out of the period ' +
        'that is still running, which looks identical to a clean close from here.',
      userProfileIds: spanningTeachers.map(teacher => teacher.userProfileId)
    })
  }
  if (studentsSpanning.size > 0) {
    warnings.push({
      code: 'STUDENTS_SPAN_OTHER_PERIODS',
      message: `${studentsSpanning.size} children are also enrolled in an open period and therefore keep ` +
        'reaching the teachers of those classes. They are not deactivated by this act.',
      count: studentsSpanning.size
    })
  }
  if (inPeriod.length === 0) {
    warnings.push({
      code: 'PERIOD_NOT_FOUND',
      message: `No class in this group names the period "${key}". Nothing would be closed.`
    })
  }

  const alreadyClosed = inPeriod.filter(klass => !isOpen(klass)).length

  return {
    period: key,
    exists: inPeriod.length > 0,
    classes: inPeriod.map(klass => ({
      _id: klass._id,
      name: klass.className || klass.name,
      school: (klass.location || {}).School || klass.schoolCode,
      teacherProfileIds: teachersOf(klass),
      students: studentCountByClassId.get(klass._id) || 0,
      closed: klass.closed === true
    })).sort((a, b) => String(a._id).localeCompare(String(b._id))),
    teachers,
    students: {
      count: studentIds.size,
      spanningOtherPeriods: studentsSpanning.size,
      ids: [...studentIds].sort()
    },
    counts: {
      classes: inPeriod.length,
      classesAlreadyClosed: alreadyClosed,
      teachers: teachers.length,
      teachersSpanningOtherPeriods: spanningTeachers.length,
      students: studentIds.size,
      teachersToLock: teachers.length - spanningTeachers.length,
      teachersSpared: spanningTeachers.length
    },
    warnings
  }
}

/** A close run id from what it acts on, so a retry of the same close is recognisable in the audit trail. */
function closeRunIdFor (period, classIds, actor) {
  return crypto.createHash('sha256')
    .update(JSON.stringify({ entity: 'period-close', period, classIds: [...classIds].sort(), actor: actor && actor.username }))
    .digest('hex').slice(0, 16)
}

/**
 * Close a period: mark its classes, recompute access, then lock teachers wholly inside it (mark and reconcile first). Writes an audit document; deletes nothing.
 *
 * @param {object} options.reconcile - called after marking, to recompute `accessUserIds` in full
 * @param {(userProfileId: string) => Promise<boolean>} options.lockUser - the per-user lock; false when already locked or blocked
 * @param {boolean} [options.lockSpanning=false] - lock teachers who also teach an open period
 * @param {boolean} [options.dryRun=false] - resolve and report, write nothing
 */
async function closePeriod (db, period, {
  actor, reconcile, lockUser, lockSpanning = false, dryRun = false, now = Date.now()
} = {}) {
  const radius = await resolveBlastRadius(db, period)
  if (!radius.exists) {
    const error = new Error(`No class in this group names the period "${radius.period}".`)
    error.badRequest = true
    error.code = 'PERIOD_NOT_FOUND'
    throw error
  }

  const toClose = radius.classes.filter(klass => !klass.closed).map(klass => klass._id)
  const toLock = radius.teachers.filter(teacher => lockSpanning || !teacher.spansOtherPeriods).map(teacher => teacher.userProfileId)
  const spared = radius.teachers.map(teacher => teacher.userProfileId).filter(id => !toLock.includes(id))
  // One run doc PER RUN (review 2026-11-06): with the bare hash a repeat of the same close reused the doc and
  // overwrote `touched` with the users IT locked -- none, they were already locked -- so a reopen unlocked
  // nobody. The hash stays as the prefix, so a retry of the same close is still recognisable.
  const runId = `${closeRunIdFor(radius.period, radius.classes.map(klass => klass._id), actor)}-${crypto.randomBytes(4).toString('hex')}`

  if (dryRun) {
    return {
      dryRun: true,
      runId,
      period: radius.period,
      radius,
      planned: { classesToClose: toClose.length, usersToLock: toLock.length, usersSpared: spared.length }
    }
  }

  const runDocId = `roster-run:${runId}`
  async function putRun (fields) {
    const doc = Object.assign({
      _id: runDocId,
      type: 'roster-run',
      entity: 'period-close',
      // Behind the write guard: a reopen unlocks from `touched`, so no device may rewrite it.
      rosterOwned: true,
      period: radius.period,
      startedAt: now,
      actor
    }, fields)
    try { doc._rev = (await db.get(runDocId))._rev } catch (error) { if (error.status !== 404) throw error }
    await db.put(doc)
  }

  // Written BEFORE the writes, so a run that dies halfway is still traceable to who ran it and what it
  // meant to do -- the same two-pass audit discipline the class import uses.
  await putRun({
    status: 'started',
    plannedCounts: { classes: toClose.length, users: toLock.length, teachers: radius.counts.teachers, students: radius.counts.students }
  })

  // 1. Mark the classes. The document keeps every field it had; `closed` is additive and reversible.
  // Both archive flags go on too, so a tablet that knows only `archive`/`archived` hides a closed class.
  // `closeArchived` marks the ones THIS close archived, so a reopen leaves an earlier archive alone.
  const closedClassIds = []
  const errors = []
  for (const classId of toClose) {
    try {
      const doc = await db.get(classId)
      doc.closed = true
      doc.closedAt = now
      doc.closedBy = actor && actor.username
      doc.closeRunId = runId
      if (doc.archive !== true && doc.archived !== true) { doc.closeArchived = true }
      doc.archive = true
      doc.archived = true
      await db.put(doc)
      closedClassIds.push(classId)
    } catch (error) {
      errors.push({ classId, message: error.message })
    }
  }

  // 2. Remove access. Full recompute -- the closed classes stop contributing and every child's union is
  // rebuilt from scratch, so nothing is subtracted by hand and nothing drifts from the next sync's pass.
  let reconciled = null
  if (typeof reconcile === 'function') {
    try {
      reconciled = await reconcile()
    } catch (error) {
      errors.push({ stage: 'reconcile', message: error.message })
    }
  }

  // 3. Lock the teachers, and only now.
  // Only a teacher whose classes in this period are ALL closed (review 2026-11-06): a reopen looks at closed
  // classes only, so one locked while a class of hers stayed open would never be unlocked by it.
  const closedNow = new Set([...closedClassIds, ...radius.classes.filter(klass => klass.closed).map(klass => klass._id)])
  const stillOpen = new Set(radius.classes.filter(klass => !closedNow.has(klass._id)).flatMap(klass => klass.teacherProfileIds || []))
  for (const userProfileId of toLock.filter(id => stillOpen.has(id))) {
    errors.push({
      userProfileId,
      code: 'CLASS_NOT_CLOSED',
      message: 'Not locked: a class of hers in this period did not close. Close the period again to finish.'
    })
  }
  const { locked: lockedUsers, alreadyLocked, errors: lockErrors, trustBefore } =
    await lockEach(toLock.filter(id => !stillOpen.has(id)), lockUser)
  errors.push(...lockErrors)

  const result = {
    ok: errors.length === 0,
    runId,
    period: radius.period,
    closedClassIds,
    lockedUsers,
    alreadyLocked,
    // Named rather than merely absent from `lockedUsers`: a teacher left signed in because she still
    // teaches an open term is a DECISION, and it has to be visible as one.
    sparedUsers: spared,
    reconciled,
    errors,
    counts: {
      classesClosed: closedClassIds.length,
      usersLocked: lockedUsers.length,
      teachers: radius.counts.teachers,
      students: radius.counts.students
    },
    warnings: radius.warnings,
    nextStep: lockedUsers.length > 0
      ? 'The locked teachers cannot sync or sign in on any tablet. Unlock a teacher on the Devices screen to let her back in.'
      : 'Nobody was locked.'
  }

  await putRun({
    status: errors.length === 0 ? 'completed' : 'completed_with_errors',
    finishedAt: Date.now(),
    // What ACTUALLY happened, as opposed to what was planned above.
    touched: { classes: closedClassIds, users: lockedUsers, trustBefore },
    counts: result.counts,
    errors
  })

  return result
}

/**
 * Lock each of `userProfileIds` through the caller's `lockUser`. Best-effort per teacher: one failure never
 * stops the rest. Shared with the New Year import (`new-year.js`), so both lock in exactly one way.
 */
async function lockEach (userProfileIds, lockUser) {
  const locked = []
  const alreadyLocked = []
  const errors = []
  // What each teacher was before this lock, when `lockUser` says (`{ previous }`), so a reopen restores
  // exactly that rather than promoting an unconfirmed teacher to trusted.
  const trustBefore = {}
  if (typeof lockUser !== 'function') return { locked, alreadyLocked, errors, trustBefore }
  for (const userProfileId of userProfileIds) {
    try {
      const outcome = await lockUser(userProfileId)
      if (!outcome) { alreadyLocked.push(userProfileId); continue }
      locked.push(userProfileId)
      if (typeof outcome === 'object') trustBefore[userProfileId] = outcome.previous || null
    } catch (error) {
      errors.push({ userProfileId, message: error.message })
    }
  }
  return { locked, alreadyLocked, errors, trustBefore }
}

/**
 * Undo a close: unmark the classes, recompute access, then unlock only the teachers the close locked (`touched.users`).
 *
 * @param {(userProfileId: string, restoreTo: string|null) => Promise<boolean>} options.unlockUser - restores
 *   the state the close found (`touched.trustBefore`); answers true when it unlocked her
 */
async function reopenPeriod (db, period, { actor, reconcile, unlockUser, now = Date.now() } = {}) {
  const key = normalise(period)
  const classes = (await readClasses(db)).filter(klass => periodOf(klass) === key && klass.closed === true)
  const closeRunIds = [...new Set(classes.map(klass => klass.closeRunId).filter(Boolean))]

  const reopenedClassIds = []
  const errors = []
  for (const klass of classes) {
    try {
      const doc = await db.get(klass._id)
      delete doc.closed
      delete doc.closedAt
      delete doc.closedBy
      delete doc.closeRunId
      if (doc.closeArchived === true) {
        delete doc.archive
        delete doc.archived
        delete doc.closeArchived
      }
      doc.reopenedAt = now
      doc.reopenedBy = actor && actor.username
      await db.put(doc)
      reopenedClassIds.push(klass._id)
    } catch (error) {
      errors.push({ classId: klass._id, message: error.message })
    }
  }

  let reconciled = null
  if (typeof reconcile === 'function') {
    try {
      reconciled = await reconcile()
    } catch (error) {
      errors.push({ stage: 'reconcile', message: error.message })
    }
  }

  // Only a teacher of a class being reopened, read from the guarded class docs, whatever the run doc names.
  const classTeachers = new Set(classes.flatMap(klass => klass.teacherProfileIds || []))
  const restoreTo = new Map()
  for (const runId of closeRunIds) {
    try {
      const touched = (await db.get(`roster-run:${runId}`)).touched || {}
      for (const id of touched.users || []) {
        if (classTeachers.has(id)) restoreTo.set(id, (touched.trustBefore || {})[id] || null)
      }
    } catch (error) {
      if (error.status !== 404) errors.push({ stage: 'unlock', runId, message: error.message })
    }
  }
  const unlockedUsers = []
  const notUnlocked = []
  if (typeof unlockUser === 'function') {
    for (const [userProfileId, before] of restoreTo) {
      try {
        if (await unlockUser(userProfileId, before)) unlockedUsers.push(userProfileId)
        else notUnlocked.push(userProfileId)
      } catch (error) {
        errors.push({ userProfileId, message: error.message })
      }
    }
  }

  return {
    ok: errors.length === 0,
    period: key,
    reopenedClassIds,
    unlockedUsers,
    notUnlocked,
    reconciled,
    errors,
    nextStep: notUnlocked.length > 0
      ? 'Access is restored. A teacher no longer locked (for example blocked since the close) was left as she is.'
      : 'Access is restored, and the teachers the close locked are unlocked.'
  }
}

module.exports = { resolveBlastRadius, closePeriod, reopenPeriod, lockEach }
