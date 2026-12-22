const {
  runChecks, classHasNoChildren, classHasNoTeacher, studentInNoClass,
  duplicateSisId, duplicateClassKey, orphanEnrolment, classNoCurriculum
} = require('./checks')

/**
 * The checks registry (D4) is a set of PURE functions over already-loaded docs plus a runner that loads
 * cores and classes once. These tests hit the pure checks directly, then the runner through a fake db, so
 * the two delivery checks (which reuse the reconcilers) are exercised only for their skip behaviour.
 */

const core = ({ id, sisId, classId, name = 'A Child' }) => ({
  _id: id,
  rosterStudentCore: true,
  sisId,
  items: [{
    id: 'student-registration',
    inputs: [
      { name: 'student_name', value: name },
      // A core with classId === undefined has NO enrolment input at all; pass classId to give it one.
      ...(classId === undefined ? [] : [{ name: 'classId', value: classId }])
    ]
  }]
})

const klass = ({ id, key, teachers = ['t1'], curriculum = ['form-1'], school = 'S1' }) => ({
  _id: id,
  rosterClass: true,
  rosterClassKey: key,
  schoolCode: school,
  schoolYear: '2026',
  teacherProfileIds: teachers,
  items: [{ id: 'class-registration', inputs: [{ name: 'curriculum', value: curriculum }] }]
})

const fakeDb = (docs) => ({
  async find ({ selector }) {
    const key = Object.keys(selector)[0]
    return { docs: docs.filter(d => d[key] === true) }
  }
})

// Everyone is trusted unless a test says otherwise; the trust cases pass their own sets.
const ANYONE = { trusted: { has: () => true }, blocked: new Set(), stated: { has: () => true } }

describe('coverage checks', () => {
  it('flags a class nobody is enrolled in', () => {
    const classes = [klass({ id: 'c1', key: 'k1' }), klass({ id: 'c2', key: 'k2' })]
    const enrolled = new Set(['c1'])
    const check = classHasNoChildren(classes, enrolled)
    expect(check.ok).toBe(false)
    expect(check.count).toBe(1)
    expect(check.findings[0]._id).toBe('c2')
    expect(check.group).toBe('coverage')
  })

  it('flags a class with no teacher assigned', () => {
    const check = classHasNoTeacher([klass({ id: 'c1', key: 'k1', teachers: [] }), klass({ id: 'c2', key: 'k2' })])
    expect(check.count).toBe(1)
    expect(check.findings[0]._id).toBe('c1')
  })

  it('flags a child enrolled in nothing, but NOT one whose form has no classId input', () => {
    const check = studentInNoClass([
      core({ id: 's1', sisId: 'A', classId: '' }),        // enrolled in nothing -> flagged
      core({ id: 's2', sisId: 'B', classId: 'c1' }),      // fine
      core({ id: 's3', sisId: 'C', classId: undefined })  // no enrolment field at all -> ignored
    ])
    expect(check.count).toBe(1)
    expect(check.findings[0]._id).toBe('s1')
  })
})

describe('duplicate checks', () => {
  it('flags two cores sharing one sisId (blocking)', () => {
    const check = duplicateSisId([
      core({ id: 's1', sisId: 'DUP', classId: 'c1' }),
      core({ id: 's2', sisId: 'DUP', classId: 'c1' }),
      core({ id: 's3', sisId: 'UNIQUE', classId: 'c1' })
    ])
    expect(check.severity).toBe('blocking')
    expect(check.count).toBe(1)
    expect(check.findings[0]).toEqual({ sisId: 'DUP', ids: ['s1', 's2'] })
  })

  it('flags two classes sharing one key', () => {
    const check = duplicateClassKey([
      klass({ id: 'c1', key: 'SAME' }), klass({ id: 'c2', key: 'SAME' }), klass({ id: 'c3', key: 'OTHER' })
    ])
    expect(check.count).toBe(1)
    expect(check.findings[0]).toEqual({ classKey: 'SAME', ids: ['c1', 'c2'] })
  })
})

describe('integrity checks', () => {
  it('flags a child enrolled in a class that does not exist', () => {
    const classIds = new Set(['c1'])
    const check = orphanEnrolment([
      core({ id: 's1', sisId: 'A', classId: 'c1' }),      // fine
      core({ id: 's2', sisId: 'B', classId: 'GONE' })     // orphan
    ], classIds)
    expect(check.severity).toBe('blocking')
    expect(check.count).toBe(1)
    expect(check.findings[0]).toMatchObject({ _id: 's2', missing: ['GONE'] })
  })

  it('flags a class binding no curriculum', () => {
    const check = classNoCurriculum([
      klass({ id: 'c1', key: 'k1', curriculum: ['form-1'] }),
      klass({ id: 'c2', key: 'k2', curriculum: [] })
    ])
    expect(check.count).toBe(1)
    expect(check.findings[0]._id).toBe('c2')
  })
})

describe('runChecks -- the whole registry', () => {
  it('loads once and reports every group, skipping delivery when definitions are absent', async () => {
    const db = fakeDb([
      core({ id: 's1', sisId: 'A', classId: 'c1' }),
      core({ id: 's2', sisId: 'A', classId: 'GONE' }),   // duplicate sisId AND orphan enrolment
      klass({ id: 'c1', key: 'k1' })
    ])
    const result = await runChecks(db, { userTrust: ANYONE })                    // no loadDefinitions -> the two that need them skip
    expect(result.counts).toEqual({ cores: 2, classes: 1 })
    // PLACEMENT_ACCESS_DRIFT is in the list even here: it needs neither the case definitions nor the
    // curriculum list, only the cores and the rows, so it is never one of the skipped delivery checks.
    expect(result.checks.map(c => c.code)).toEqual([
      'CLASS_HAS_NO_CHILDREN', 'CLASS_HAS_NO_TEACHER', 'STUDENT_IN_NO_CLASS',
      'DUPLICATE_SISID', 'DUPLICATE_CLASS_KEY', 'ORPHAN_ENROLMENT', 'CLASS_NO_CURRICULUM',
      'PLACEMENT_ACCESS_DRIFT'
    ])
    // A blocking finding (duplicate sisId, orphan enrolment) makes the roster unsound.
    expect(result.ok).toBe(false)
    expect(result.groups.duplicates.ok).toBe(false)
    expect(result.groups.integrity.ok).toBe(false)
  })

  it('is ok when only warning-level findings exist', async () => {
    const db = fakeDb([
      klass({ id: 'c1', key: 'k1' })                      // no children -> a WARNING, not blocking
    ])
    const result = await runChecks(db, { userTrust: ANYONE })
    expect(result.groups.coverage.ok).toBe(false)         // the warning is surfaced
    expect(result.ok).toBe(true)                          // ...but it does not make the roster unsound
  })
})
