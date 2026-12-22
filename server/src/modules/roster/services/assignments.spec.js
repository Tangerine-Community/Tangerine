const { buildAssignments, scopeSchools } = require('./assignments')
const { flatten } = require('./loc-tree')

/**
 * The assignments read tree (D2). Its worth is the holes, so the tests assert the holes as hard as the tree:
 * a class with no teacher, no children or no curriculum; a school with no classes; a child in no class.
 */

const LOCATIONS = () => ({
  locationsLevels: ['District', 'School'],
  locations: {
    d1: {
      id: 'd1',
      label: 'Wete',
      children: {
        S1: { id: 'S1', label: 'Ambasha', children: {} },
        S2: { id: 'S2', label: 'Bopwe', children: {} }
      }
    },
    d2: {
      id: 'd2',
      label: 'Micheweni',
      children: { S3: { id: 'S3', label: 'Konde', children: {} } }
    }
  }
})

const klass = ({ id, school, name = 'Grade 2 Awali', teachers = ['t1'], curriculum = ['form-1'], grade = 'grade2', stream = 'A' }) => ({
  _id: id,
  rosterClass: true,
  rosterClassKey: `key-${id}`,
  location: { District: 'd1', School: school },
  schoolCode: school,
  schoolYear: '2026',
  gradeNodeId: grade,
  stream,
  groupNodeId: 'grade2-awali',
  teacherProfileIds: teachers,
  items: [{ id: 'class-registration', inputs: [{ name: 'class_name', value: name }, { name: 'curriculum', value: curriculum }] }]
})

const core = ({ id, sisId, school, classId }) => ({
  _id: id,
  rosterStudentCore: true,
  sisId,
  location: { District: 'd1', School: school },
  items: [{ id: 'student-registration', inputs: [{ name: 'classId', value: classId === undefined ? '' : classId }] }]
})

const teacherProfile = (id, name) => ({ _id: id, rosterTeacher: true, items: [{ inputs: [{ name: 'name', value: name }] }] })

const fakeDb = (docs) => ({
  async find ({ selector }) {
    const key = Object.keys(selector)[0]
    return { docs: docs.filter(d => d[key] === true) }
  }
})

const run = (docs, opts = {}) => buildAssignments(fakeDb(docs), Object.assign({ locationList: LOCATIONS() }, opts))

describe('scopeSchools', () => {
  it('returns every school beneath a district', () => {
    const scope = scopeSchools(flatten(LOCATIONS()), 'd1')
    expect(scope.schools.map(s => s.id).sort()).toEqual(['S1', 'S2'])
  })
  it('returns just the one when the scope IS a school', () => {
    expect(scopeSchools(flatten(LOCATIONS()), 'S3').schools.map(s => s.id)).toEqual(['S3'])
  })
  it('returns every school when no scope is given', () => {
    expect(scopeSchools(flatten(LOCATIONS())).schools.map(s => s.id).sort()).toEqual(['S1', 'S2', 'S3'])
  })
  it('flags an unknown scope node', () => {
    expect(scopeSchools(flatten(LOCATIONS()), 'NOPE').unknownScope).toBe(true)
  })
})

describe('buildAssignments', () => {
  it('builds the tree with teacher names and child counts', async () => {
    const result = await run([
      teacherProfile('t1', 'Mwajuma Ali'),
      klass({ id: 'c1', school: 'S1' }),
      core({ id: 's1', sisId: 'A', school: 'S1', classId: 'c1' }),
      core({ id: 's2', sisId: 'B', school: 'S1', classId: 'c1' })
    ], { level: 'District', id: 'd1' })

    const s1 = result.schools.find(s => s.id === 'S1')
    const c1 = s1.classes.find(c => c.classId === 'c1')
    expect(c1.children).toBe(2)
    expect(c1.teachers).toEqual([{ profileId: 't1', name: 'Mwajuma Ali' }])
    expect(c1.className).toBe('Grade 2 Awali')
    expect(result.counts.classes).toBe(1)
    expect(result.counts.children).toBe(2)
  })

  it('reports a class with no teacher, no children, or no curriculum as holes', async () => {
    const result = await run([
      klass({ id: 'c1', school: 'S1', teachers: [], curriculum: [] })   // no teacher AND no curriculum AND no children
    ], { id: 'd1' })
    const codes = result.holes.map(h => h.code)
    expect(codes).toContain('CLASS_HAS_NO_TEACHER')
    expect(codes).toContain('CLASS_HAS_NO_CHILDREN')
    expect(codes).toContain('CLASS_NO_CURRICULUM')
    // S2 has no classes at all.
    expect(codes).toContain('SCHOOL_HAS_NO_CLASSES')
    expect(result.holes.find(h => h.code === 'SCHOOL_HAS_NO_CLASSES').school).toBe('S2')
  })

  it('reports a child enrolled in nothing, once, at the top', async () => {
    const result = await run([
      klass({ id: 'c1', school: 'S1' }),
      core({ id: 's1', sisId: 'A', school: 'S1', classId: '' })          // in no class
    ], { id: 'd1' })
    const hole = result.holes.find(h => h.code === 'STUDENT_IN_NO_CLASS')
    expect(hole).toBeDefined()
    expect(hole.student).toBe('s1')
  })

  it('scopes out schools in another district', async () => {
    const result = await run([
      klass({ id: 'c1', school: 'S1' }),
      klass({ id: 'c3', school: 'S3' })
    ], { id: 'd1' })
    expect(result.schools.map(s => s.id).sort()).toEqual(['S1', 'S2'])   // not S3
    expect(result.schools.some(s => s.classes.some(c => c.classId === 'c3'))).toBe(false)
  })

  it('refuses an unknown scope node with a 400-shaped error', async () => {
    await expect(run([], { id: 'GHOST' })).rejects.toMatchObject({ badRequest: true, code: 'SCOPE_NOT_FOUND' })
  })

  it('omits the per-class student list unless asked', async () => {
    const result = await run([klass({ id: 'c1', school: 'S1' }), core({ id: 's1', sisId: 'A', school: 'S1', classId: 'c1' })], { id: 'd1' })
    expect(result.schools.find(s => s.id === 'S1').classes[0].students).toBeUndefined()
  })

  it('lists each class\'s children when students:true', async () => {
    const withName = { _id: 's1', rosterStudentCore: true, sisId: 'A', location: { District: 'd1', School: 'S1' }, items: [{ inputs: [{ name: 'classId', value: 'c1' }, { name: 'name', value: 'Asha Juma' }] }] }
    const result = await run([klass({ id: 'c1', school: 'S1' }), withName], { id: 'd1', students: true })
    const c1 = result.schools.find(s => s.id === 'S1').classes[0]
    expect(c1.students).toEqual([{ id: 's1', sisId: 'A', name: 'Asha Juma', status: 'active' }])
  })
})

describe('archived records', () => {
  const CHILD = () => core({ id: 's1', sisId: 'A', school: 'S1', classId: 'c1' })
  const at = (result, school = 'S1') => result.schools.find(s => s.id === school)

  it('hides an archived class by default', async () => {
    const archived = Object.assign(klass({ id: 'c1', school: 'S1' }), { archive: true })

    const result = await run([archived, CHILD()], { id: 'd1' })

    expect(at(result).classes).toHaveLength(0)
  })

  // THE REASON THE DEFAULT IS "HIDE": a retired class counted here would read as a hole -- nobody
  // teaches it, nobody is in it -- and bury the gaps that are real.
  it('does not invent a CLASS_HAS_NO_TEACHER hole out of a class it excluded', async () => {
    const archived = Object.assign(klass({ id: 'c1', school: 'S1', teachers: [] }), { archive: true })

    const result = await run([archived], { id: 'd1' })

    expect(result.holes.some(h => h.code === 'CLASS_HAS_NO_TEACHER')).toBe(false)
  })

  it('shows it, marked tobedeleted, when includeArchived is asked for', async () => {
    const archived = Object.assign(klass({ id: 'c1', school: 'S1' }), { archive: true })

    const result = await run([archived, CHILD()], { id: 'd1', includeArchived: true })

    expect(at(result).classes[0].status).toBe('tobedeleted')
  })

  it('always carries a status, so a caller need not know which mode built the tree', async () => {
    const result = await run([klass({ id: 'c1', school: 'S1' })], { id: 'd1' })

    expect(at(result).classes[0].status).toBe('active')
  })

  it('an archived CHILD is not counted as enrolled, and is not reported as a child in no class', async () => {
    const hidden = Object.assign(CHILD(), { archive: true })

    const result = await run([klass({ id: 'c1', school: 'S1' }), hidden], { id: 'd1' })

    expect(at(result).classes[0].children).toBe(0)
    expect(result.holes.some(h => h.code === 'STUDENT_IN_NO_CLASS')).toBe(false)
  })
})
