const { planNewYear, applyNewYear, NEW_YEAR_ARCHIVE } = require('./new-year')

/** A class document as the import writes one. */
const klass = ({ id, year = '2026', term = '1', teachers = ['t1'], school = 'S1', archived = false }) => {
  const doc = { _id: id, rosterClass: true, schoolYear: year, term, schoolCode: school, teacherProfileIds: teachers }
  if (archived) { doc.archive = true; doc.archived = true }
  return doc
}

/** A set as `importClasses` reports one: the class this file creates or matches. */
const set = ({ classId, school = 'S1', teachers = ['t1'] }) => ({ classId, school, teacherProfileIds: teachers })

function fakeDb (docs) {
  const byId = new Map(docs.map(doc => [doc._id, JSON.parse(JSON.stringify(doc))]))
  return {
    docs: byId,
    async get (id) {
      if (!byId.has(id)) { const error = new Error('missing'); error.status = 404; throw error }
      return JSON.parse(JSON.stringify(byId.get(id)))
    },
    async put (doc) { byId.set(doc._id, JSON.parse(JSON.stringify(doc))); return { ok: true } }
  }
}

// Last term (2026-1) at two schools, and the file for this term (2026-2) at S1 only.
const lastTerm = () => [
  klass({ id: 'old-s1-a', term: '1', school: 'S1', teachers: ['amina'] }),
  klass({ id: 'old-s1-b', term: '1', school: 'S1', teachers: ['leaver'] }),
  klass({ id: 'old-s2', term: '1', school: 'S2', teachers: ['other-school'] }),
  klass({ id: 'older', year: '2025', term: '2', school: 'S1', teachers: ['amina'] })
]
const thisFile = () => [set({ classId: 'new-s1', school: 'S1', teachers: ['amina'] })]

describe('planNewYear — the summary', () => {
  it('counts last terms classes and teachers, at the schools in the file and in the whole group', () => {
    const plan = planNewYear({ classes: lastTerm(), sets: thisFile(), period: '2026-2' })

    expect(plan.previous.schools).toEqual({ classes: 3, teachers: 2, teachersNotThisYear: 1 })
    expect(plan.previous.all).toEqual({ classes: 4, teachers: 3, teachersNotThisYear: 2 })
    expect(plan.byPeriod).toEqual([{ period: '2025-2', classes: 1 }, { period: '2026-1', classes: 3 }])
    expect(plan.teachersThisYear).toBe(1)
  })

  it('archives and locks nothing unless asked', () => {
    const plan = planNewYear({ classes: lastTerm(), sets: thisFile(), period: '2026-2' })

    expect(plan.toArchive).toEqual([])
    expect(plan.toLock).toEqual([])
  })

  it('never counts the files own classes, this periods classes, or a class already archived', () => {
    const classes = [
      ...lastTerm(),
      klass({ id: 'new-s1', term: '2', school: 'S1', teachers: ['amina'] }),
      klass({ id: 'same-term-other-batch', term: '2', school: 'S1', teachers: ['batch2'] }),
      klass({ id: 'gone', term: '1', school: 'S1', teachers: ['x'], archived: true })
    ]

    const plan = planNewYear({ classes, sets: thisFile(), period: '2026-2', archive: 'all' })

    expect(plan.toArchive).toEqual(['old-s1-a', 'old-s1-b', 'old-s2', 'older'])
  })
})

describe('planNewYear — archive choice', () => {
  it('"schools": only old classes at the schools this file covers', () => {
    const plan = planNewYear({ classes: lastTerm(), sets: thisFile(), period: '2026-2', archive: 'schools' })

    expect(plan.toArchive).toEqual(['old-s1-a', 'old-s1-b', 'older'])
  })

  it('"all": every other class in the group', () => {
    const plan = planNewYear({ classes: lastTerm(), sets: thisFile(), period: '2026-2', archive: 'all' })

    expect(plan.toArchive).toEqual(['old-s1-a', 'old-s1-b', 'old-s2', 'older'])
  })

  it('refuses an archive choice it does not know', () => {
    expect(() => planNewYear({ classes: [], sets: [], period: '2026-2', archive: 'everything' }))
      .toThrow(expect.objectContaining({ code: 'NEW_YEAR_ARCHIVE_UNKNOWN', badRequest: true }))
    expect(NEW_YEAR_ARCHIVE).toEqual(['none', 'schools', 'all'])
  })
})

describe('planNewYear — locking teachers not on this years list', () => {
  it('locks the teachers of the old classes in scope who teach nothing this period', () => {
    const plan = planNewYear({ classes: lastTerm(), sets: thisFile(), period: '2026-2', archive: 'schools', lockTeachers: true })

    // amina is in the file; leaver is not; other-school is outside the chosen scope.
    expect(plan.toLock).toEqual(['leaver'])
  })

  it('takes the whole group when the archive choice is "all"', () => {
    const plan = planNewYear({ classes: lastTerm(), sets: thisFile(), period: '2026-2', archive: 'all', lockTeachers: true })

    expect(plan.toLock).toEqual(['leaver', 'other-school'])
  })

  it('does not lock a teacher who already has a class this period from an earlier import', () => {
    const classes = [...lastTerm(), klass({ id: 'earlier-batch', term: '2', school: 'S1', teachers: ['leaver'] })]

    const plan = planNewYear({ classes, sets: thisFile(), period: '2026-2', archive: 'schools', lockTeachers: true })

    expect(plan.toLock).toEqual([])
  })
})

describe('applyNewYear', () => {
  it('archives the classes with BOTH flags and locks the teachers', async () => {
    const db = fakeDb(lastTerm())
    const locked = []
    const plan = planNewYear({ classes: lastTerm(), sets: thisFile(), period: '2026-2', archive: 'schools', lockTeachers: true })

    const result = await applyNewYear(db, plan, {
      actor: { username: 'admin' }, lockUser: async id => { locked.push(id); return true }
    })

    expect(result.archived).toEqual(['old-s1-a', 'old-s1-b', 'older'])
    const doc = await db.get('old-s1-a')
    expect(doc.archive).toBe(true)
    expect(doc.archived).toBe(true)
    expect(doc.archivedBy).toBe('admin')
    expect((await db.get('old-s2')).archive).toBeUndefined()
    expect(locked).toEqual(['leaver'])
    expect(result.locked).toEqual(['leaver'])
    expect(result.ok).toBe(true)
  })

  it('reports a teacher already locked or blocked, and a failure, without stopping', async () => {
    const plan = { toArchive: ['missing-class'], toLock: ['already', 'bad', 'good'] }
    const lockUser = async id => {
      if (id === 'bad') throw new Error('trust store down')
      return id !== 'already'
    }

    const result = await applyNewYear(fakeDb([]), plan, { lockUser })

    expect(result.locked).toEqual(['good'])
    expect(result.alreadyLocked).toEqual(['already'])
    expect(result.ok).toBe(false)
    expect(result.errors.map(e => e.classId || e.userProfileId)).toEqual(['missing-class', 'bad'])
  })
})
