const {
  accessGrantingRoleIds,
  isActiveParticipant,
  accessUserIdsForCase,
  accessUserIdsForStudent,
  accessUserIdsByStudent,
  compareAccessUserIds
} = require('./index')

const DEFINITION = {
  id: 'class-group',
  caseRoles: [
    { id: 'student', label: 'Student', access: 'none' },
    { id: 'teacher', label: 'Teacher', access: 'edit' },
    { id: 'reviewer', label: 'Reviewer', access: 'read' },
    { id: 'guardian', label: 'Guardian' }
  ]
}
const DEFINITIONS = new Map([[DEFINITION.id, DEFINITION]])

const student = (studentId, over = {}) =>
  Object.assign({ id: `p-${studentId}`, caseRoleId: 'student', inactive: false, data: { studentId } }, over)
const teacher = (userId, over = {}) =>
  Object.assign({ id: `p-${userId}`, caseRoleId: 'teacher', inactive: false, data: { userId } }, over)

const caseDoc = (id, participants, over = {}) =>
  Object.assign({ _id: id, type: 'case', caseDefinitionId: 'class-group', participants }, over)

describe('accessGrantingRoleIds', () => {
  it('grants on edit and read, never on none', () => {
    expect([...accessGrantingRoleIds(DEFINITION)].sort()).toEqual(['reviewer', 'teacher'])
  })

  it('grants nothing when a definition predates the access field', () => {
    // `access` is an addition to the stock CaseRole. An upgraded definition that declares nothing must
    // not hand a cohort's records to whoever happens to be on a case.
    expect(accessGrantingRoleIds({ caseRoles: [{ id: 'teacher', label: 'Teacher' }] }).size).toBe(0)
  })

  it('survives a missing or roleless definition', () => {
    expect(accessGrantingRoleIds(undefined).size).toBe(0)
    expect(accessGrantingRoleIds({}).size).toBe(0)
  })
})

describe('isActiveParticipant', () => {
  it('treats an absent status as active, so absence never revokes', () => {
    expect(isActiveParticipant({ data: {} })).toBe(true)
  })

  it('is inactive when flagged, or when the enrolment is closed', () => {
    expect(isActiveParticipant({ inactive: true, data: {} })).toBe(false)
    expect(isActiveParticipant({ data: { status: 'transferred' } })).toBe(false)
    expect(isActiveParticipant({ data: { status: 'withdrawn' } })).toBe(false)
    expect(isActiveParticipant({ data: { status: 'completed' } })).toBe(false)
    expect(isActiveParticipant({ data: { status: 'active' } })).toBe(true)
  })
})

describe('accessUserIdsForCase', () => {
  it('collects the access-granting participants only', () => {
    const kase = caseDoc('c1', [student('s1'), teacher('t1'), { id: 'g', caseRoleId: 'guardian', data: { userId: 'g1' } }])
    expect(accessUserIdsForCase(kase, DEFINITION)).toEqual(['t1'])
  })

  it('includes a read-only role -- assignment is not the same as editing', () => {
    const kase = caseDoc('c1', [teacher('t1'), { id: 'r', caseRoleId: 'reviewer', data: { userId: 'r1' } }])
    expect(accessUserIdsForCase(kase, DEFINITION)).toEqual(['r1', 't1'])
  })

  it('drops an inactive teacher', () => {
    const kase = caseDoc('c1', [teacher('t1'), teacher('t2', { inactive: true })])
    expect(accessUserIdsForCase(kase, DEFINITION)).toEqual(['t1'])
  })

  it('ignores a participant with no login rather than emitting undefined', () => {
    const kase = caseDoc('c1', [teacher('t1'), { id: 'x', caseRoleId: 'teacher', data: {} }])
    expect(accessUserIdsForCase(kase, DEFINITION)).toEqual(['t1'])
  })

  it('is sorted and de-duplicated, so a recompute is comparable', () => {
    const kase = caseDoc('c1', [teacher('t2'), teacher('t1'), teacher('t1', { id: 'dup' })])
    expect(accessUserIdsForCase(kase, DEFINITION)).toEqual(['t1', 't2'])
  })
})

describe('accessUserIdsForStudent -- the union rule', () => {
  // The rule that the whole design rests on: dropping her from Mathematics must remove the Mathematics
  // teacher ONLY if he does not also teach her Kiswahili.
  it('keeps a teacher who also teaches her another subject', () => {
    const maths = caseDoc('c-maths', [student('s1'), teacher('shared'), teacher('maths-only')])
    const kiswahili = caseDoc('c-kisw', [student('s1'), teacher('shared')])
    expect(accessUserIdsForStudent('s1', [maths, kiswahili], DEFINITIONS)).toEqual(['maths-only', 'shared'])

    // Now she leaves Mathematics. `shared` must survive; `maths-only` must not.
    const mathsClosed = caseDoc('c-maths', [student('s1', { data: { studentId: 's1', status: 'transferred' } }), teacher('shared'), teacher('maths-only')])
    expect(accessUserIdsForStudent('s1', [mathsClosed, kiswahili], DEFINITIONS)).toEqual(['shared'])
  })

  it('ignores cases she is not enrolled in', () => {
    const hers = caseDoc('c1', [student('s1'), teacher('t1')])
    const someone_elses = caseDoc('c2', [student('s2'), teacher('t2')])
    expect(accessUserIdsForStudent('s1', [hers, someone_elses], DEFINITIONS)).toEqual(['t1'])
  })

  it('ignores an inactive enrolment of hers', () => {
    const closed = caseDoc('c1', [student('s1', { inactive: true }), teacher('t1')])
    expect(accessUserIdsForStudent('s1', [closed], DEFINITIONS)).toEqual([])
  })

  it('returns empty for a student enrolled only in a teacherless case', () => {
    expect(accessUserIdsForStudent('s1', [caseDoc('c1', [student('s1')])], DEFINITIONS)).toEqual([])
  })

  it('grants nothing when the definition is unknown', () => {
    // A case naming a definition the group does not have must fail closed.
    const kase = caseDoc('c1', [student('s1'), teacher('t1')], { caseDefinitionId: 'not-installed' })
    expect(accessUserIdsForStudent('s1', [kase], DEFINITIONS)).toEqual([])
  })

  it('accepts definitions as a plain object as well as a Map', () => {
    const kase = caseDoc('c1', [student('s1'), teacher('t1')])
    expect(accessUserIdsForStudent('s1', [kase], { 'class-group': DEFINITION })).toEqual(['t1'])
  })
})

describe('accessUserIdsByStudent -- the bulk pass', () => {
  const cases = [
    caseDoc('c-maths', [student('s1'), student('s2'), teacher('shared'), teacher('maths-only')]),
    caseDoc('c-kisw', [student('s1'), teacher('shared')]),
    caseDoc('c-empty', [student('s3')])
  ]

  it('agrees with the per-student function for every student', () => {
    const bulk = accessUserIdsByStudent(cases, DEFINITIONS)
    for (const studentId of ['s1', 's2', 's3']) {
      expect(bulk.get(studentId)).toEqual(accessUserIdsForStudent(studentId, cases, DEFINITIONS))
    }
  })

  it('includes a student whose only case has no teacher, with an empty union', () => {
    // Leaving her out of the map would let a reconcile skip her and keep a stale array alive.
    expect(accessUserIdsByStudent(cases, DEFINITIONS).has('s3')).toBe(true)
    expect(accessUserIdsByStudent(cases, DEFINITIONS).get('s3')).toEqual([])
  })

  it('does not leak one student\'s teachers to another', () => {
    expect(accessUserIdsByStudent(cases, DEFINITIONS).get('s2')).toEqual(['maths-only', 'shared'])
  })
})

describe('compareAccessUserIds', () => {
  it('reports no drift on an equal set regardless of order', () => {
    expect(compareAccessUserIds(['b', 'a'], ['a', 'b'])).toMatchObject({ drifted: false })
  })

  it('separates a stranded teacher from a stale one', () => {
    // missing = an assigned teacher never receives the record. extra = the revocation hole.
    expect(compareAccessUserIds(['stale'], ['assigned'])).toEqual({
      drifted: true, missing: ['assigned'], extra: ['stale']
    })
  })

  it('treats an absent array as empty rather than throwing', () => {
    expect(compareAccessUserIds(undefined, ['t1'])).toMatchObject({ drifted: true, missing: ['t1'], extra: [] })
    expect(compareAccessUserIds(undefined, [])).toMatchObject({ drifted: false })
  })
})
