const { resolveBlastRadius, closePeriod, reopenPeriod } = require('./period-close')

/**
 * A class document as the import writes one.
 *
 * Pass `year: null` / `term: null` to OMIT the field -- `undefined` takes the default instead, which is
 * how the periods helper's first version silently tested the wrong thing.
 */
const klass = ({ id, year = '2026', term = '1', teachers = ['t1'], school = 'S1', closed = false }) => {
  const doc = { _id: id, rosterClass: true, teacherProfileIds: teachers, location: { School: school } }
  if (year !== null) doc.schoolYear = year
  if (term !== null) doc.term = term
  if (closed) doc.closed = true
  return doc
}

/** A student core carrying an enrolment list, which is how a child names her classes. */
const core = (id, classIds) => ({
  _id: id,
  rosterStudentCore: true,
  items: [{ inputs: [{ name: 'classId', value: classIds }] }]
})

/** A stand-in group database over an array of docs, with the `find`/`get`/`put` this service uses. */
function fakeDb (docs) {
  const byId = new Map(docs.map(doc => [doc._id, JSON.parse(JSON.stringify(doc))]))
  return {
    docs: byId,
    async find ({ selector }) {
      const key = Object.keys(selector)[0]
      return { docs: [...byId.values()].filter(doc => doc[key] === selector[key]) }
    },
    async get (id) {
      if (!byId.has(id)) { const error = new Error('missing'); error.status = 404; throw error }
      return JSON.parse(JSON.stringify(byId.get(id)))
    },
    async put (doc) { byId.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true } },
    async allDocs () { return { rows: [...byId.values()].map(doc => ({ doc })) } }
  }
}

describe('resolveBlastRadius', () => {
  it('reports the classes, teachers and children of one period', async () => {
    const db = fakeDb([
      klass({ id: 'c1', term: '1', teachers: ['t1', 't2'] }),
      klass({ id: 'c2', term: '1', teachers: ['t1'] }),
      klass({ id: 'c3', term: '2', teachers: ['t3'] }),
      core('s1', ['c1']),
      core('s2', ['c1', 'c2']),
      core('s3', ['c3'])
    ])

    const radius = await resolveBlastRadius(db, '2026-1')

    expect(radius.exists).toBe(true)
    expect(radius.counts.classes).toBe(2)
    expect(radius.counts.teachers).toBe(2)
    // DISTINCT children: s2 sits in two classes of the period and is one child, not two.
    expect(radius.counts.students).toBe(2)
    expect(radius.students.ids).toEqual(['s1', 's2'])
  })

  it('flags a teacher who also holds an open class in another period', async () => {
    const db = fakeDb([
      klass({ id: 'c1', term: '1', teachers: ['spanning', 'only1'] }),
      klass({ id: 'c2', term: '2', teachers: ['spanning'] })
    ])

    const radius = await resolveBlastRadius(db, '2026-1')

    const spanning = radius.teachers.find(t => t.userProfileId === 'spanning')
    expect(spanning.spansOtherPeriods).toBe(true)
    expect(spanning.otherPeriods).toEqual(['2026-2'])
    expect(radius.teachers.find(t => t.userProfileId === 'only1').spansOtherPeriods).toBe(false)
    expect(radius.warnings.map(w => w.code)).toContain('TEACHERS_SPAN_OTHER_PERIODS')
  })

  it('does not count an ALREADY-CLOSED class elsewhere as a reason to spare a teacher', async () => {
    const db = fakeDb([
      klass({ id: 'c1', term: '1', teachers: ['t1'] }),
      klass({ id: 'c2', term: '2', teachers: ['t1'], closed: true })
    ])

    const radius = await resolveBlastRadius(db, '2026-1')

    // The other period is closed, so it delivers nothing and cannot be cut off twice.
    expect(radius.teachers[0].spansOtherPeriods).toBe(false)
  })

  it('counts the teachers a close would lock, sparing the ones who teach another open period', async () => {
    const db = fakeDb([
      klass({ id: 'c1', term: '1', teachers: ['t1', 'spanning'] }),
      klass({ id: 'c2', term: '2', teachers: ['spanning'] })
    ])

    const radius = await resolveBlastRadius(db, '2026-1')

    expect(radius.counts.teachersToLock).toBe(1)
    expect(radius.counts.teachersSpared).toBe(1)
    expect(radius.devices).toBeUndefined()
  })

  it('reports a period nobody names as not existing rather than as empty', async () => {
    const radius = await resolveBlastRadius(fakeDb([klass({ id: 'c1', term: '1' })]), '2029-9')

    expect(radius.exists).toBe(false)
    expect(radius.warnings.map(w => w.code)).toContain('PERIOD_NOT_FOUND')
  })
})

describe('closePeriod', () => {
  const group = () => fakeDb([
    klass({ id: 'c1', term: '1', teachers: ['t1'] }),
    klass({ id: 'c2', term: '2', teachers: ['t2'] }),
    core('s1', ['c1']),
    core('s2', ['c1', 'c2'])
  ])
  /** The route's `lockUser`: answers true when it locked her, false when she was already locked or blocked. */
  const lockRecorder = (alreadyLocked = []) => {
    const locked = []
    return { locked, lockUser: async id => { if (alreadyLocked.includes(id)) return false; locked.push(id); return true } }
  }

  it('dry-runs by writing nothing and locking nobody', async () => {
    const db = group()
    const { locked, lockUser } = lockRecorder()

    const result = await closePeriod(db, '2026-1', { dryRun: true, lockUser })

    expect(result.dryRun).toBe(true)
    expect(result.planned).toEqual({ classesToClose: 1, usersToLock: 1, usersSpared: 0 })
    expect((await db.get('c1')).closed).toBeUndefined()
    expect(locked).toEqual([])
  })

  it('marks the classes CLOSED and deletes nothing', async () => {
    const db = group()

    await closePeriod(db, '2026-1', { dryRun: false, actor: { username: 'admin' } })

    const closedClass = await db.get('c1')
    expect(closedClass.closed).toBe(true)
    expect(closedClass.closedBy).toBe('admin')
    // Every field it had is still there, and so is every child.
    expect(closedClass.teacherProfileIds).toEqual(['t1'])
    expect(await db.get('s1')).toBeTruthy()
    expect(await db.get('s2')).toBeTruthy()
  })

  it('reconciles AFTER marking, so access is recomputed against the closed classes', async () => {
    const db = group()
    const seen = []
    await closePeriod(db, '2026-1', {
      dryRun: false,
      reconcile: async () => { seen.push((await db.get('c1')).closed); return { written: 2 } }
    })

    // If this were `undefined`, the reconcile ran before the mark and would have recomputed the OLD union.
    expect(seen).toEqual([true])
  })

  it('LOCKS THE TEACHER, the same lock as the Devices screen, so she cannot sign in anywhere', async () => {
    const { locked, lockUser } = lockRecorder()

    const result = await closePeriod(group(), '2026-1', { dryRun: false, lockUser })

    expect(locked).toEqual(['t1'])
    expect(result.lockedUsers).toEqual(['t1'])
    expect(result.counts.usersLocked).toBe(1)
  })

  it('spares a teacher who also teaches an open period, and names her', async () => {
    const db = fakeDb([
      klass({ id: 'c1', term: '1', teachers: ['t1', 'only1'] }),
      klass({ id: 'c2', term: '2', teachers: ['t1'] })
    ])
    const { locked, lockUser } = lockRecorder()

    const result = await closePeriod(db, '2026-1', { dryRun: false, lockUser })

    expect(locked).toEqual(['only1'])
    expect(result.sparedUsers).toEqual(['t1'])
  })

  it('locks a spanning teacher only when explicitly told to', async () => {
    const db = fakeDb([
      klass({ id: 'c1', term: '1', teachers: ['t1'] }),
      klass({ id: 'c2', term: '2', teachers: ['t1'] })
    ])
    const { locked, lockUser } = lockRecorder()

    await closePeriod(db, '2026-1', { dryRun: false, lockSpanning: true, lockUser })

    expect(locked).toEqual(['t1'])
  })

  it('reports a teacher who was already locked or blocked, and does not count her as locked by this close', async () => {
    const { lockUser } = lockRecorder(['t1'])

    const result = await closePeriod(group(), '2026-1', { dryRun: false, lockUser })

    expect(result.lockedUsers).toEqual([])
    expect(result.alreadyLocked).toEqual(['t1'])
  })

  it('keeps going when one lock fails, and reports it', async () => {
    const db = fakeDb([klass({ id: 'c1', term: '1', teachers: ['bad', 'good'] })])
    const lockUser = async id => { if (id === 'bad') throw new Error('trust store down'); return true }

    const result = await closePeriod(db, '2026-1', { dryRun: false, lockUser })

    expect(result.lockedUsers).toEqual(['good'])
    expect(result.ok).toBe(false)
    expect(result.errors).toEqual([{ userProfileId: 'bad', message: 'trust store down' }])
  })

  it('writes an audit doc recording what actually happened', async () => {
    const db = group()
    const { lockUser } = lockRecorder()

    const result = await closePeriod(db, '2026-1', { dryRun: false, actor: { username: 'admin' }, lockUser })

    const run = await db.get(`roster-run:${result.runId}`)
    expect(run.entity).toBe('period-close')
    expect(run.status).toBe('completed')
    expect(run.touched.classes).toEqual(['c1'])
    expect(run.touched.users).toEqual(['t1'])
  })

  it('does not lock a teacher whose class did not close, and says so', async () => {
    // Review 2026-11-06 finding 2: a locked teacher with an open class is never unlocked by a reopen,
    // because a reopen only looks at closed classes.
    const db = fakeDb([
      klass({ id: 'c1', term: '1', teachers: ['t1'] }),
      klass({ id: 'c2', term: '1', teachers: ['t2', 'both'] }),
      klass({ id: 'c3', term: '1', teachers: ['both'] })
    ])
    const put = db.put
    db.put = async doc => { if (doc._id === 'c2') throw new Error('conflict'); return put(doc) }
    const { locked, lockUser } = lockRecorder()

    const result = await closePeriod(db, '2026-1', { dryRun: false, lockUser })

    expect(locked).toEqual(['t1'])
    expect(result.lockedUsers).toEqual(['t1'])
    expect(result.ok).toBe(false)
    expect(result.errors).toEqual(expect.arrayContaining([
      { classId: 'c2', message: 'conflict' },
      expect.objectContaining({ userProfileId: 't2', code: 'CLASS_NOT_CLOSED' }),
      expect.objectContaining({ userProfileId: 'both', code: 'CLASS_NOT_CLOSED' })
    ]))
  })

  it('a repeated close does not erase who the first close locked', async () => {
    // Review 2026-11-06 finding 1: both runs used one run doc, and the second (which locks nobody, she is
    // already locked) overwrote the first's record -- so the reopen unlocked nobody.
    const db = fakeDb([klass({ id: 'c1', term: '1', teachers: ['t1'] })])
    const trust = { t1: 'trusted' }
    const lockUser = async id => {
      if (trust[id] === 'locked') return false
      const previous = trust[id]
      trust[id] = 'locked'
      return { previous }
    }
    const actor = { username: 'admin' }

    await closePeriod(db, '2026-1', { dryRun: false, actor, lockUser })
    await closePeriod(db, '2026-1', { dryRun: false, actor, lockUser })
    const calls = []
    const reopened = await reopenPeriod(db, '2026-1', { actor, unlockUser: async (id, restoreTo) => { calls.push([id, restoreTo]); return true } })

    expect(calls).toEqual([['t1', 'trusted']])
    expect(reopened.unlockedUsers).toEqual(['t1'])
  })

  it('refuses a period no class names', async () => {
    await expect(closePeriod(group(), '2029-9', { dryRun: false }))
      .rejects.toMatchObject({ code: 'PERIOD_NOT_FOUND', badRequest: true })
  })
})

describe('reopenPeriod', () => {
  it('unmarks the classes and recomputes, restoring delivery', async () => {
    const db = fakeDb([
      klass({ id: 'c1', term: '1', closed: true }),
      klass({ id: 'c2', term: '2' })
    ])
    let reconciled = false

    const result = await reopenPeriod(db, '2026-1', { actor: { username: 'admin' }, reconcile: async () => { reconciled = true } })

    expect(result.reopenedClassIds).toEqual(['c1'])
    expect((await db.get('c1')).closed).toBeUndefined()
    expect((await db.get('c1')).reopenedBy).toBe('admin')
    expect(reconciled).toBe(true)
  })

  it('unlocks only teachers of the reopened classes, whatever the run doc names', async () => {
    const db = fakeDb([
      Object.assign(klass({ id: 'c1', term: '1', teachers: ['t1'], closed: true }), { closeRunId: 'r1' }),
      { _id: 'roster-run:r1', touched: { users: ['t1', 'intruder'], trustBefore: { t1: 'trusted', intruder: 'trusted' } } }
    ])
    const calls = []

    const result = await reopenPeriod(db, '2026-1', { unlockUser: async (id, restoreTo) => { calls.push([id, restoreTo]); return true } })

    expect(calls).toEqual([['t1', 'trusted']])
    expect(result.unlockedUsers).toEqual(['t1'])
  })

  it('the close run doc is roster-owned, so no device can rewrite who it locked', async () => {
    const db = fakeDb([klass({ id: 'c1', term: '1', teachers: ['t1'] })])

    const result = await closePeriod(db, '2026-1', { dryRun: false, lockUser: async () => ({ previous: 'unconfirmed' }) })

    const run = await db.get(`roster-run:${result.runId}`)
    expect(run.rosterOwned).toBe(true)
    expect(run.touched.trustBefore).toEqual({ t1: 'unconfirmed' })
  })

  it('the roster guard refuses a device that rewrites who the close run locked', async () => {
    // Review 2026-11-06 test gap: the flag alone proved nothing; this runs the real run doc through the
    // real validator.
    const validate = require('../../../security/validate-doc-update.js').validateDocUpdateSource()
    const db = fakeDb([klass({ id: 'c1', term: '1', teachers: ['t1'] })])
    const result = await closePeriod(db, '2026-1', { dryRun: false, lockUser: async () => ({ previous: 'trusted' }) })
    const run = await db.get(`roster-run:${result.runId}`)
    const rewritten = Object.assign({}, run, { touched: Object.assign({}, run.touched, { users: ['someone-else'] }) })

    expect(() => validate(rewritten, run, { name: 'teacher-1', roles: [] }))
      .toThrow(expect.objectContaining({ forbidden: expect.any(String) }))
    // Admit case: the server, which writes the run doc, still may.
    expect(() => validate(rewritten, run, { name: 'admin', roles: ['_admin'] })).not.toThrow()
  })

  it('does nothing to a period that was never closed', async () => {
    const db = fakeDb([klass({ id: 'c1', term: '1' })])

    const result = await reopenPeriod(db, '2026-1', {})

    expect(result.reopenedClassIds).toEqual([])
  })
})

describe('close archives the assignments it closes', () => {
  const group = () => fakeDb([
    klass({ id: 'c1', term: '1', teachers: ['t1'] }),
    core('s1', ['c1'])
  ])

  it('sets both archive flags on a class it closes', async () => {
    const db = group()

    await closePeriod(db, '2026-1', { dryRun: false, actor: { username: 'admin' } })

    const closedClass = await db.get('c1')
    expect(closedClass.archive).toBe(true)
    expect(closedClass.archived).toBe(true)
  })

  it('records that the close is what archived the class', async () => {
    const db = group()

    await closePeriod(db, '2026-1', { dryRun: false, actor: { username: 'admin' } })

    expect((await db.get('c1')).closeArchived).toBe(true)
  })

  it('leaves a class archived before the close unmarked', async () => {
    const already = klass({ id: 'c1', term: '1', teachers: ['t1'] })
    already.archived = true
    const db = fakeDb([already, core('s1', ['c1'])])

    await closePeriod(db, '2026-1', { dryRun: false, actor: { username: 'admin' } })

    expect((await db.get('c1')).closeArchived).toBeUndefined()
  })

  it('writes no archive flag on a dry run', async () => {
    const db = group()

    await closePeriod(db, '2026-1', { dryRun: true, lockUser: async () => true })

    expect((await db.get('c1')).archived).toBeUndefined()
  })
})

describe('reopen un-archives only what the close archived', () => {
  it('removes both archive flags from a class the close archived', async () => {
    const db = fakeDb([klass({ id: 'c1', term: '1', teachers: ['t1'] }), core('s1', ['c1'])])
    await closePeriod(db, '2026-1', { dryRun: false, actor: { username: 'admin' } })

    await reopenPeriod(db, '2026-1', { actor: { username: 'admin' } })

    const reopened = await db.get('c1')
    expect(reopened.archive).toBeUndefined()
    expect(reopened.archived).toBeUndefined()
    expect(reopened.closeArchived).toBeUndefined()
  })

  it('keeps the archive flags of a class archived before the close', async () => {
    const already = klass({ id: 'c1', term: '1', teachers: ['t1'] })
    already.archive = true
    already.archived = true
    const db = fakeDb([already, core('s1', ['c1'])])
    await closePeriod(db, '2026-1', { dryRun: false, actor: { username: 'admin' } })

    await reopenPeriod(db, '2026-1', { actor: { username: 'admin' } })

    const reopened = await db.get('c1')
    expect(reopened.archive).toBe(true)
    expect(reopened.archived).toBe(true)
  })
})
