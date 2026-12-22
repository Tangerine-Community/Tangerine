const {
  enrolmentsOf,
  winnersByStudentGroup,
  projectEnrolments,
  withEnrolments,
  projectGroup,
  seedInitialRows
} = require('./placement')
const { readGroups, exclusiveSetIndex } = require('./curriculum-groups')

const core = (id, classId) => ({
  _id: id,
  rosterStudentCore: true,
  items: [{ id: 'item1', inputs: [{ name: 'classId', value: classId }] }]
})

const row = (id, studentId, groupNodeId, toClassId, at, fromClassId = '') => ({
  _id: id, type: 'placement-log', studentId, groupNodeId, toClassId, fromClassId, at
})

/** A db stub over fixed document sets, enough for `find` by the three selectors used. */
function fakeDb (docs) {
  const put = jest.fn(async doc => { fakeDb.last = doc; return { ok: true } })
  return {
    put,
    find: async ({ selector }) => {
      if (selector.type) return { docs: docs.filter(d => d.type === selector.type) }
      if (selector.rosterStudentCore) return { docs: docs.filter(d => d.rosterStudentCore) }
      if (selector.rosterClass) return { docs: docs.filter(d => d.rosterClass) }
      return { docs: [] }
    }
  }
}

const klass = (id, groupNodeId) => ({ _id: id, rosterClass: true, groupNodeId })

describe('enrolmentsOf', () => {
  it('reads a scalar and a list alike, and an unenrolled core as empty', () => {
    expect(enrolmentsOf(core('s1', 'c1'))).toEqual(['c1'])
    expect(enrolmentsOf(core('s1', ['c1', 'c2']))).toEqual(['c1', 'c2'])
    expect(enrolmentsOf(core('s1', ''))).toEqual([])
    expect(enrolmentsOf({ _id: 's1', items: [] })).toEqual([])
  })
})

describe('winnersByStudentGroup', () => {
  it('takes the latest row per student and group', () => {
    const winners = winnersByStudentGroup([
      row('a', 's1', 'g-awali', 'c-awali', 100),
      row('b', 's1', 'g-awali', 'c-herufi', 200)
    ])
    expect(winners.get('s1::g-awali').toClassId).toBe('c-herufi')
  })

  it('keeps groups independent for the same student', () => {
    const winners = winnersByStudentGroup([
      row('a', 's1', 'g-maths', 'c-m2', 200),
      row('b', 's1', 'g-science', 'c-s1', 100)
    ])
    expect(winners.size).toBe(2)
    expect(winners.get('s1::g-maths').toClassId).toBe('c-m2')
    expect(winners.get('s1::g-science').toClassId).toBe('c-s1')
  })

  it('breaks a same-millisecond tie on _id, so the device and the server agree', () => {
    const winners = winnersByStudentGroup([
      row('placement-log_s1_500_2', 's1', 'g', 'c-second', 500),
      row('placement-log_s1_500_1', 's1', 'g', 'c-first', 500)
    ])
    expect(winners.get('s1::g').toClassId).toBe('c-second')
  })

  it('ignores a row missing the group, which cannot say what it replaces', () => {
    expect(winnersByStudentGroup([row('a', 's1', '', 'c1', 100)]).size).toBe(0)
  })
})

describe('projectEnrolments', () => {
  const groups = new Map([
    ['c-awali', 'g-awali'], ['c-herufi', 'g-herufi'],
    ['c-maths', 'g-maths'], ['c-science', 'g-science']
  ])

  it('is a no-op with no rows', () => {
    expect(projectEnrolments(core('s1', 'c-awali'), new Map(), groups)).toEqual(['c-awali'])
  })

  it('moves the child within her group', () => {
    const winners = winnersByStudentGroup([row('a', 's1', 'g-awali', 'c-herufi', 100)])
    expect(projectEnrolments(core('s1', 'c-awali'), winners, groups)).toEqual(['c-herufi'])
  })

  it('⚠️ leaves every OTHER subject enrolled when one group moves', () => {
    const winners = winnersByStudentGroup([row('a', 's1', 'g-maths', 'c-maths', 100)])
    const out = projectEnrolments(core('s1', ['c-science']), winners, groups)
    expect(out).toContain('c-science')
    expect(out).toContain('c-maths')
    expect(out).toHaveLength(2)
  })

  it('a blank destination is a child LEAVING, not a re-enrolment', () => {
    const winners = winnersByStudentGroup([row('a', 's1', 'g-awali', '', 100)])
    // toClassId '' is dropped by winnersByStudentGroup's caller only if it also drops the row; it does
    // not, so the group's old class is removed and nothing is added.
    expect(projectEnrolments(core('s1', 'c-awali'), winners, groups)).toEqual([])
  })

  it('never supersedes a class that carries no groupNodeId', () => {
    const winners = winnersByStudentGroup([row('a', 's1', 'g-awali', 'c-herufi', 100)])
    const out = projectEnrolments(core('s1', ['legacy-class', 'c-awali']), winners, groups)
    expect(out).toContain('legacy-class')
    expect(out).not.toContain('c-awali')
  })

  it('⚠️ vacates the group the child came FROM, which the destination group cannot express', () => {
    // The ladder promotion Awali -> 1Herufi. The row names g-herufi, so superseding by group
    // only ever ADDS: without fromClassId she reads as enrolled in both, which is the bug the
    // teachers saw on the device.
    const winners = winnersByStudentGroup([row('a', 's1', 'g-herufi', 'c-herufi', 100, 'c-awali')])
    expect(projectEnrolments(core('s1', 'c-awali'), winners, groups)).toEqual(['c-herufi'])
  })

  it('vacates an origin that carries no groupNodeId', () => {
    const winners = winnersByStudentGroup([row('a', 's1', 'g-herufi', 'c-herufi', 100, 'legacy-class')])
    expect(projectEnrolments(core('s1', ['legacy-class']), winners, groups)).toEqual(['c-herufi'])
  })

  it('a later move BACK wins, because removal is applied before addition', () => {
    const winners = winnersByStudentGroup([
      row('a', 's1', 'g-herufi', 'c-herufi', 100, 'c-awali'),
      row('b', 's1', 'g-awali', 'c-awali', 200, 'c-herufi')
    ])
    const out = projectEnrolments(core('s1', 'c-awali'), winners, groups)
    expect(out).toEqual(['c-awali'])
  })

  it('⚠️ vacates by GROUP, so a duplicate-registered origin variant still empties', () => {
    // The teacher moved the child from the class variant she had open, which is not the variant
    // her core names. This is the shape of the first live move, and matching ids exactly missed it.
    const groupsWithVariant = new Map([...groups, ['c-awali-variant', 'g-awali']])
    const winners = winnersByStudentGroup([
      row('a', 's1', 'g-herufi', 'c-herufi', 100, 'c-awali-variant')
    ])
    expect(projectEnrolments(core('s1', 'c-awali'), winners, groupsWithVariant)).toEqual(['c-herufi'])
  })

  it('does not duplicate a destination the core already names', () => {
    const winners = winnersByStudentGroup([row('a', 's1', 'g-herufi', 'c-herufi', 100)])
    expect(projectEnrolments(core('s1', 'c-herufi'), winners, groups)).toEqual(['c-herufi'])
  })
})

describe('withEnrolments', () => {
  it('keeps a single enrolment scalar and leaves the rest of the doc alone', () => {
    const next = withEnrolments(Object.assign(core('s1', 'c-awali'), { sisId: 'X' }), ['c-herufi'])
    expect(next.items[0].inputs[0].value).toBe('c-herufi')
    expect(next.sisId).toBe('X')
  })

  it('writes a list when there is more than one', () => {
    expect(withEnrolments(core('s1', 'c1'), ['c1', 'c2']).items[0].inputs[0].value).toEqual(['c1', 'c2'])
  })
})

describe('projectEnrolments with an exclusive set', () => {
  // Grade 2's seven assessment levels; Grade 3 declares a set of the same NAME on purpose.
  const list = {
    locationsLevels: ['Grade', 'Group', 'Subject'],
    locations: {
      grade2: {
        id: 'grade2', label: 'Grade 2', level: 'Grade', parent: 'root',
        children: {
          'g-awali': { id: 'g-awali', label: 'Awali', level: 'Group', parent: 'grade2', order: 10, exclusiveSet: 'levels', children: {} },
          'g-1herufi': { id: 'g-1herufi', label: '1 Herufi', level: 'Group', parent: 'grade2', order: 20, exclusiveSet: 'levels', children: {} },
          'g-2herufi': { id: 'g-2herufi', label: '2 Herufi', level: 'Group', parent: 'grade2', order: 30, exclusiveSet: 'levels', children: {} },
          'g-maths': { id: 'g-maths', label: 'Maths', level: 'Group', parent: 'grade2', order: 40, children: {} }
        }
      },
      grade3: {
        id: 'grade3', label: 'Grade 3', level: 'Grade', parent: 'root',
        children: {
          'g3-2herufi': { id: 'g3-2herufi', label: '2 Herufi', level: 'Group', parent: 'grade3', order: 30, exclusiveSet: 'levels', children: {} }
        }
      }
    }
  }
  const sets = exclusiveSetIndex(readGroups(list))
  const groups = new Map([
    ['c-awali', 'g-awali'], ['c-1herufi', 'g-1herufi'], ['c-2herufi', 'g-2herufi'],
    ['c-maths', 'g-maths'], ['c3-2herufi', 'g3-2herufi']
  ])

  // THE LIVE BUG. Two teachers, five seconds apart, neither having seen the other's move, both
  // naming Awali as the origin. Before the set she projected into 1 Herufi AND 2 Herufi.
  it('two blind moves from one origin resolve to the higher level, not both', () => {
    const winners = winnersByStudentGroup([
      row('a', 's1', 'g-1herufi', 'c-1herufi', 1000, 'c-awali'),
      row('b', 's1', 'g-2herufi', 'c-2herufi', 1005, 'c-awali')
    ])
    expect(projectEnrolments(core('s1', 'c-awali'), winners, groups, sets)).toEqual(['c-2herufi'])
  })

  it('order beats the clock — a later row for a lower level does not pull her back', () => {
    const winners = winnersByStudentGroup([
      row('a', 's1', 'g-2herufi', 'c-2herufi', 1000, 'c-awali'),
      row('b', 's1', 'g-1herufi', 'c-1herufi', 9999, 'c-awali')
    ])
    expect(projectEnrolments(core('s1', 'c-awali'), winners, groups, sets)).toEqual(['c-2herufi'])
  })

  it('a stale enrolment in another level of the set is vacated even with no row naming it', () => {
    const winners = winnersByStudentGroup([row('a', 's1', 'g-2herufi', 'c-2herufi', 1000)])
    expect(projectEnrolments(core('s1', ['c-1herufi']), winners, groups, sets)).toEqual(['c-2herufi'])
  })

  it('a group outside the set is untouched — she keeps Maths while moving level', () => {
    const winners = winnersByStudentGroup([row('a', 's1', 'g-2herufi', 'c-2herufi', 1000, 'c-awali')])
    const out = projectEnrolments(core('s1', ['c-awali', 'c-maths']), winners, groups, sets)
    expect(out.sort()).toEqual(['c-2herufi', 'c-maths'])
  })

  // Both grades declare a set called `levels`. Keying on the name alone would vacate the Grade 2
  // enrolment when a Grade 3 child moved.
  it('the set is scoped to its grade', () => {
    const winners = winnersByStudentGroup([row('a', 's1', 'g3-2herufi', 'c3-2herufi', 1000)])
    const out = projectEnrolments(core('s1', ['c-1herufi']), winners, groups, sets)
    expect(out.sort()).toEqual(['c-1herufi', 'c3-2herufi'])
  })

  it('declaring no sets is byte-for-byte the old answer', () => {
    const winners = winnersByStudentGroup([
      row('a', 's1', 'g-1herufi', 'c-1herufi', 1000, 'c-awali'),
      row('b', 's1', 'g-2herufi', 'c-2herufi', 1005, 'c-awali')
    ])
    const withSets = projectEnrolments(core('s1', 'c-awali'), winners, groups, new Map())
    expect(withSets.sort()).toEqual(['c-1herufi', 'c-2herufi'])
  })
})

describe('projectGroup', () => {
  it('reports drift and writes nothing by default', async () => {
    const db = fakeDb([
      core('s1', 'c-awali'), klass('c-awali', 'g-awali'), klass('c-herufi', 'g-herufi'),
      row('a', 's1', 'g-awali', 'c-herufi', 100)
    ])
    const result = await projectGroup(db)
    expect(result.written).toBe(0)
    expect(db.put).not.toHaveBeenCalled()
    expect(result.drifted).toHaveLength(1)
    expect(result.drifted[0]).toMatchObject({ _id: 's1', stored: ['c-awali'], computed: ['c-herufi'] })
  })

  it('writes when asked, and re-running is then clean', async () => {
    const docs = [
      core('s1', 'c-awali'), klass('c-awali', 'g-awali'), klass('c-herufi', 'g-herufi'),
      row('a', 's1', 'g-awali', 'c-herufi', 100)
    ]
    const db = fakeDb(docs)
    const first = await projectGroup(db, { write: true })
    expect(first.written).toBe(1)

    docs[0] = db.put.mock.calls[0][0]
    const second = await projectGroup(fakeDb(docs), { write: true })
    expect(second.written).toBe(0)
    expect(second.drifted).toHaveLength(0)
  })

  it('a group with no rows drifts on nothing, and returns before scanning the cores', async () => {
    const db = fakeDb([core('s1', 'c-awali'), klass('c-awali', 'g-awali')])
    const result = await projectGroup(db, { write: true })
    expect(result.drifted).toHaveLength(0)
    expect(result.written).toBe(0)
    // `checked: 0` is the tell that the early return fired: the full path sets `checked` to the number
    // of cores it examined (1 here). Skipping the scan is what makes this safe to call after every apply.
    expect(result.checked).toBe(0)
    expect(db.put).not.toHaveBeenCalled()
  })

  it('reports a row naming a student who is not here', async () => {
    const db = fakeDb([klass('c1', 'g1'), row('a', 'ghost', 'g1', 'c1', 100)])
    expect((await projectGroup(db)).unknownStudents).toEqual(['ghost'])
  })
})

describe('seedInitialRows', () => {
  it('plans one row per enrolment and writes nothing by default', async () => {
    const db = fakeDb([core('s1', ['c-maths', 'c-science']), klass('c-maths', 'g-m'), klass('c-science', 'g-s')])
    const result = await seedInitialRows(db, { serviceAccountId: 'svc' })
    expect(result.planned).toBe(2)
    expect(result.written).toBe(0)
    expect(db.put).not.toHaveBeenCalled()
  })

  it('is idempotent — an existing row for the pair is left alone', async () => {
    const db = fakeDb([
      core('s1', 'c-awali'), klass('c-awali', 'g-awali'),
      row('a', 's1', 'g-awali', 'c-awali', 100)
    ])
    expect((await seedInitialRows(db, { serviceAccountId: 'svc' })).planned).toBe(0)
  })

  it('refuses without a service account, rather than authoring rows to nobody', async () => {
    await expect(seedInitialRows(fakeDb([]), {})).rejects.toThrow('serviceAccountId')
  })

  it('reports, never invents, an enrolment whose class has no group', async () => {
    const db = fakeDb([core('s1', 'legacy'), klass('legacy', '')])
    const result = await seedInitialRows(db, { serviceAccountId: 'svc' })
    expect(result.planned).toBe(0)
    expect(result.skipped).toHaveLength(1)
    expect(result.skipped[0].skipped).toBe('NO_GROUP_NODE')
  })

  it('seeds at 0 so row #0 sorts before every real move', async () => {
    const db = fakeDb([core('s1', 'c-awali'), klass('c-awali', 'g-awali')])
    await seedInitialRows(db, { serviceAccountId: 'svc', write: true })
    const doc = db.put.mock.calls[0][0]
    expect(doc.at).toBe(0)
    expect(doc.createdBy).toBe('svc')
    expect(doc.toClassId).toBe('c-awali')
    expect(doc.fromClassId).toBe('')
  })

  /**
   * A seeded row never passes the device stamper, so it gets the child's own location here
   * (already resolved from the school picked on the import screen).
   */
  it('gives the row the child’s location, since nothing else ever will', async () => {
    const child = core('s1', 'c-awali')
    child.location = { Region: 'TZ54', District: 'TZ540112', School: '12210518' }
    await seedInitialRows(fakeDb([child, klass('c-awali', 'g-awali')]), { serviceAccountId: 'svc', write: true })
    expect(fakeDb.last.location).toEqual({ Region: 'TZ54', District: 'TZ540112', School: '12210518' })
  })

  /** A copy, not the core's own object — a shared reference would let one edit rewrite the other. */
  it('copies the location rather than sharing the core’s object', async () => {
    const child = core('s1', 'c-awali')
    child.location = { School: '12210518' }
    await seedInitialRows(fakeDb([child, klass('c-awali', 'g-awali')]), { serviceAccountId: 'svc', write: true })
    expect(fakeDb.last.location).not.toBe(child.location)
    expect(fakeDb.last.location).toEqual({ School: '12210518' })
  })

  /** `{}` is a claim about where the child is, and it matches no location clause anyway. */
  it('omits location entirely when the core has none', async () => {
    await seedInitialRows(fakeDb([core('s1', 'c-awali'), klass('c-awali', 'g-awali')]), { serviceAccountId: 'svc', write: true })
    expect('location' in fakeDb.last).toBe(false)
  })
})
