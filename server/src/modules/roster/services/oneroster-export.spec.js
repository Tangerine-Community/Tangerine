const { buildOneRosterFiles, buildOneRosterRows, ENTITY_COLUMNS } = require('./oneroster-export')

/**
 * OneRoster CSV bulk export. Asserts the files exist, the entities are scoped (geo + dimension), teacher and
 * student enrollments both land, and a school's `sourcedId` is its ministry sisId so an export round-trips.
 */

const LOCATIONS = () => ({
  locationsLevels: ['District', 'School'],
  locations: {
    d1: {
      id: 'd1',
      label: 'Wete',
      children: {
        S1: { id: 'S1', label: 'Ambasha', metadata: { sisId: '12210518' }, children: {} },
        S2: { id: 'S2', label: 'Bopwe', metadata: { sisId: '12210519' }, children: {} }
      }
    },
    d2: { id: 'd2', label: 'Micheweni', children: { S3: { id: 'S3', label: 'Konde', children: {} } } }
  }
})

const klass = ({ id, school, year = '2026', grade = 'grade2', stream = 'A', curriculum = ['math'], teachers = ['t1'] }) => ({
  _id: id,
  rosterClass: true,
  rosterClassKey: `key-${id}`,
  location: { District: 'd1', School: school },
  schoolYear: year,
  gradeNodeId: grade,
  stream,
  teacherProfileIds: teachers,
  items: [{ id: 'class-registration', inputs: [{ name: 'class_name', value: `Class ${id}` }, { name: 'curriculum', value: curriculum }] }]
})

const core = ({ id, sisId, school, classId, name = 'Asha Juma', grade = '2' }) => ({
  _id: id,
  rosterStudentCore: true,
  sisId,
  location: { District: 'd1', School: school },
  items: [{ id: 'student-registration', inputs: [
    { name: 'classId', value: classId === undefined ? '' : classId },
    { name: 'name', value: name },
    { name: 'grade', value: grade },
    { name: 'student_num', value: `num-${sisId}` }
  ] }]
})

const teacherProfile = (id, sisId, name) => ({
  _id: id,
  rosterTeacher: true,
  sisId,
  location: { District: 'd1', School: 'S1' },
  items: [{ inputs: [{ name: 'name', value: name }, { name: 'username', value: `user-${sisId}` }] }]
})

const fakeDb = (docs) => ({
  async find ({ selector }) {
    const key = Object.keys(selector)[0]
    return { docs: docs.filter(d => d[key] === selector[key]) }
  }
})

/** An eval-log row as Teach writes it: TangyFormResponse, type student-log, one per subtask. */
const logRow = ({ studentId, classId, curriculumId, itemId, percent, title = 'Kusoma', at = '2026-05-01T00:00:00.000Z' }) => ({
  _id: `student-log_${studentId}_${curriculumId}_${itemId}`,
  type: 'student-log',
  collection: 'TangyFormResponse',
  form: { id: 'student-log' },
  studentId, classId, curriculumId, itemId, tangerineModifiedOn: at,
  items: [{ id: 'item1', inputs: [
    { name: 'itemTitle', value: title },
    { name: 'percentage', value: percent }
  ] }]
})

/** Parse a CSV string into an array of row objects. */
const parse = (text) => {
  const lines = text.trim().split('\n')
  const header = lines[0].split(',')
  return lines.slice(1).map(line => {
    const cells = line.split(',')
    return Object.fromEntries(header.map((h, i) => [h, cells[i]]))
  })
}

const run = (docs, opts = {}) => buildOneRosterFiles(fakeDb(docs), Object.assign({ locationList: LOCATIONS() }, opts))

describe('buildOneRosterFiles', () => {
  it('emits the OneRoster bulk set with a manifest', async () => {
    const { files } = await run([teacherProfile('t1', 'T1', 'Mwl Ali'), klass({ id: 'c1', school: 'S1' })])
    expect(Object.keys(files).sort()).toEqual(
      ['academicSessions.csv', 'classes.csv', 'courses.csv', 'demographics.csv', 'enrollments.csv', 'lineItems.csv', 'manifest.csv', 'orgs.csv', 'results.csv', 'users.csv'])
    expect(files['manifest.csv']).toContain('oneroster.version,1.1')
    expect(files['manifest.csv']).toContain('file.demographics,bulk')
  })

  it('courses carry the form title as the human subject name, keep the form-id as the code, and derive the year', async () => {
    const { files } = await run(
      [klass({ id: 'c1', school: 'S1', year: '2026', curriculum: ['form-5dec4a81'] })],
      { formTitles: new Map([['form-5dec4a81', '4 Kusimbua']]) })
    const course = parse(files['courses.csv'])[0]
    expect(course.sourcedId).toBe('form-5dec4a81')
    expect(course.title).toBe('4 Kusimbua')
    expect(course.subjects).toBe('4 Kusimbua')
    expect(course.courseCode).toBe('form-5dec4a81')
    expect(course.schoolYearSourcedId).toBe('year-2026')
  })

  it('emits demographics for enrolled students from the core', async () => {
    const withSex = core({ id: 's1', sisId: 'A1', school: 'S1', classId: 'c1' })
    withSex.items[0].inputs.push({ name: 'sex', value: 'F' }, { name: 'birthDate', value: '2015-03-01' })
    const { files } = await run([klass({ id: 'c1', school: 'S1' }), withSex])
    const demo = parse(files['demographics.csv'])
    expect(demo).toHaveLength(1)
    expect(demo[0].sourcedId).toBe('A1')
    expect(demo[0].sex).toBe('female')
    expect(demo[0].birthDate).toBe('2015-03-01')
  })

  it('writes teacher AND student enrollments, and both as users', async () => {
    const { files, counts } = await run([
      teacherProfile('t1', 'T1', 'Mwl Ali'),
      klass({ id: 'c1', school: 'S1', teachers: ['t1'] }),
      core({ id: 's1', sisId: 'A1', school: 'S1', classId: 'c1' })
    ])
    const enr = parse(files['enrollments.csv'])
    expect(enr.find(e => e.role === 'student').userSourcedId).toBe('A1')
    expect(enr.find(e => e.role === 'teacher').userSourcedId).toBe('T1')
    const users = parse(files['users.csv'])
    expect(users.map(u => u.role).sort()).toEqual(['student', 'teacher'])
    expect(users.find(u => u.role === 'student').familyName).toBe('Juma')  // name split
    expect(counts.enrollments).toBe(2)
    expect(counts.users).toBe(2)
  })

  it('uses the ministry sisId as an org sourcedId so an export round-trips', async () => {
    const { files } = await run([klass({ id: 'c1', school: 'S1' })])
    const orgs = parse(files['orgs.csv'])
    const school = orgs.find(o => o.name === 'Ambasha')
    expect(school.sourcedId).toBe('12210518')   // metadata.sisId, not the node id
  })

  it('scopes by geography — another district is excluded', async () => {
    const { files } = await run([
      klass({ id: 'c1', school: 'S1' }),
      klass({ id: 'c3', school: 'S3' })
    ], { id: 'd1' })
    const classes = parse(files['classes.csv'])
    expect(classes.map(c => c.sourcedId)).toEqual(['key-c1'])   // not key-c3
  })

  it('scopes by dimension filter — only the matching grade exports', async () => {
    const { files, counts } = await run([
      klass({ id: 'c1', school: 'S1', grade: 'grade2' }),
      klass({ id: 'c2', school: 'S1', grade: 'grade3' })
    ], { filters: { grade: 'grade2' } })
    const classes = parse(files['classes.csv'])
    expect(classes.map(c => c.sourcedId)).toEqual(['key-c1'])
    expect(counts.classes).toBe(1)
  })

  it('a multi-curriculum class becomes one class row per subject, each linking its own course, with enrollments fanned out', async () => {
    const { files, counts } = await run([
      teacherProfile('t1', 'T1', 'Mwl Ali'),
      klass({ id: 'c1', school: 'S1', curriculum: ['math', 'sci'], teachers: ['t1'] }),
      core({ id: 's1', sisId: 'A1', school: 'S1', classId: 'c1' })
    ], { formTitles: new Map([['math', 'Hisabati'], ['sci', 'Sayansi']]) })
    const classes = parse(files['classes.csv'])
    expect(classes.map(c => c.sourcedId).sort()).toEqual(['key-c1::math', 'key-c1::sci'])
    expect(classes.map(c => c.courseSourcedId).sort()).toEqual(['math', 'sci'])
    expect(counts.classes).toBe(2)
    // one student + one teacher, each enrolled in both sections
    const enr = parse(files['enrollments.csv'])
    expect(enr.filter(e => e.role === 'student').map(e => e.classSourcedId).sort()).toEqual(['key-c1::math', 'key-c1::sci'])
    expect(enr.filter(e => e.role === 'teacher').map(e => e.classSourcedId).sort()).toEqual(['key-c1::math', 'key-c1::sci'])
  })

  it('a single-curriculum class keeps its plain sourcedId so exports round-trip', async () => {
    const { files } = await run([klass({ id: 'c1', school: 'S1', curriculum: ['math'] })])
    expect(parse(files['classes.csv']).map(c => c.sourcedId)).toEqual(['key-c1'])
  })

  it('emits lineItems + results from the eval log, one result per enrolled student per subtask', async () => {
    const { files, counts } = await run([
      klass({ id: 'c1', school: 'S1', curriculum: ['math'] }),
      core({ id: 's1', sisId: 'A1', school: 'S1', classId: 'c1' }),
      logRow({ studentId: 's1', classId: 'c1', curriculumId: 'math', itemId: 'count', percent: 80, title: 'Counting' })
    ])
    const items = parse(files['lineItems.csv'])
    expect(items).toHaveLength(1)
    expect(items[0].sourcedId).toBe('key-c1::count')
    expect(items[0].title).toBe('Counting')
    expect(items[0].classSourcedId).toBe('key-c1')
    const results = parse(files['results.csv'])
    expect(results).toHaveLength(1)
    expect(results[0].sourcedId).toBe('key-c1::count::A1')     // student sisId, not doc id
    expect(results[0].lineItemSourcedId).toBe('key-c1::count')
    expect(results[0].studentSourcedId).toBe('A1')
    expect(results[0].score).toBe('80')
    expect(files['manifest.csv']).toContain('file.results,bulk')
    expect(counts.results).toBe(1)
  })

  it('a log row for a student NOT enrolled in scope is skipped', async () => {
    const { files } = await run([
      klass({ id: 'c1', school: 'S1', curriculum: ['math'] }),
      // no core for s9, so s9 is not in studentIds
      logRow({ studentId: 's9', classId: 'c1', curriculumId: 'math', itemId: 'count', percent: 50 })
    ])
    expect(parse(files['results.csv'])).toHaveLength(0)
    expect(files['manifest.csv']).toContain('file.results,absent')
  })

  it('a multi-curriculum class puts each subject\'s subtask under its own section', async () => {
    const { files } = await run([
      klass({ id: 'c1', school: 'S1', curriculum: ['math', 'sci'] }),
      core({ id: 's1', sisId: 'A1', school: 'S1', classId: 'c1' }),
      logRow({ studentId: 's1', classId: 'c1', curriculumId: 'sci', itemId: 'atoms', percent: 60 })
    ])
    const items = parse(files['lineItems.csv'])
    expect(items.map(i => i.sourcedId)).toEqual(['key-c1::sci::atoms'])
    expect(items[0].classSourcedId).toBe('key-c1::sci')
  })

  it('refuses an unknown scope node', async () => {
    await expect(run([], { id: 'GHOST' })).rejects.toMatchObject({ badRequest: true, code: 'SCOPE_NOT_FOUND' })
  })
})

describe('status derives from archive, never from a hardcoded word', () => {
  const setup = (over = {}) => {
    const t = teacherProfile('t1', 'T1', 'Mwl Ali')
    const k = klass({ id: 'c1', school: 'S1', teachers: ['t1'] })
    const s = core({ id: 's1', sisId: 'A1', school: 'S1', classId: 'c1' })
    Object.assign(t, over.teacher || {})
    Object.assign(k, over.klass || {})
    Object.assign(s, over.core || {})
    return [t, k, s]
  }

  it('exports everything active when nothing is archived', async () => {
    const { files } = await run(setup())
    expect(parse(files['users.csv']).every(u => u.status === 'active')).toBe(true)
    expect(parse(files['classes.csv'])[0].status).toBe('active')
    expect(parse(files['enrollments.csv']).every(e => e.status === 'active')).toBe(true)
  })

  it('marks an archived student tobedeleted, in users, demographics and her enrolment', async () => {
    const { files } = await run(setup({ core: { archive: true } }))

    expect(parse(files['users.csv']).find(u => u.role === 'student').status).toBe('tobedeleted')
    expect(parse(files['demographics.csv'])[0].status).toBe('tobedeleted')
    expect(parse(files['enrollments.csv']).find(e => e.role === 'student').status).toBe('tobedeleted')
    // Her teacher is untouched: archiving a child is not archiving her class.
    expect(parse(files['users.csv']).find(u => u.role === 'teacher').status).toBe('active')
    expect(parse(files['classes.csv'])[0].status).toBe('active')
  })

  it('marks an archived teacher tobedeleted without touching the children', async () => {
    const { files } = await run(setup({ teacher: { archive: true } }))

    expect(parse(files['users.csv']).find(u => u.role === 'teacher').status).toBe('tobedeleted')
    expect(parse(files['users.csv']).find(u => u.role === 'student').status).toBe('active')
  })

  // A relationship is only as active as its weakest end -- a live child in a retired class is not a live
  // enrolment, and exporting it as one is how another system re-imports a class you retired.
  it('an archived CLASS makes every enrolment in it tobedeleted, both roles', async () => {
    const { files } = await run(setup({ klass: { archive: true } }))

    expect(parse(files['classes.csv'])[0].status).toBe('tobedeleted')
    expect(parse(files['enrollments.csv']).every(e => e.status === 'tobedeleted')).toBe(true)
    // The people themselves are still active -- they exist, they are just not in this class.
    expect(parse(files['users.csv']).every(u => u.status === 'active')).toBe(true)
  })

  it('still EXPORTS archived records -- archive hides on a tablet, it does not delete', async () => {
    const { files, counts } = await run(setup({ core: { archive: true }, klass: { archive: true } }))

    expect(counts.users).toBe(2)
    expect(parse(files['classes.csv'])).toHaveLength(1)
  })

  it('a result of an archived student is tobedeleted; the lineItem her class still sits is not', async () => {
    const docs = setup({ core: { archive: true } })
    docs.push(logRow({ studentId: 's1', classId: 'c1', curriculumId: 'math', itemId: 'i1', percent: '67' }))

    const { files } = await run(docs)

    expect(parse(files['lineItems.csv'])[0].status).toBe('active')
    expect(parse(files['results.csv'])[0].status).toBe('tobedeleted')
  })
})

/**
 * The rows builder is the SINGLE derivation every binding reads from -- the CSV bulk set here, and the
 * JSON the OneRoster REST endpoints will serve. A second binding that derives its own rows is how two
 * readers of the same roster come to disagree, with nothing to tell you which one is lying.
 */
describe('buildOneRosterRows -- one derivation, many bindings', () => {
  const ENTITIES = ['orgs', 'academicSessions', 'courses', 'classes', 'users', 'enrollments', 'demographics', 'lineItems', 'results']

  /** Every entity non-empty on purpose: a parity assertion over empty arrays proves nothing. */
  const fixture = () => [
    teacherProfile('t1', 'T1', 'Mwl Ali'),
    klass({ id: 'c1', school: 'S1', curriculum: ['math'], teachers: ['t1'] }),
    core({ id: 's1', sisId: 'A1', school: 'S1', classId: 'c1' }),
    logRow({ studentId: 's1', classId: 'c1', curriculumId: 'math', itemId: 'count', percent: 80, title: 'Counting' })
  ]

  const rowsOf = (docs, opts = {}) =>
    buildOneRosterRows(fakeDb(docs), Object.assign({ locationList: LOCATIONS() }, opts))

  it('returns row OBJECTS per entity -- serveable as JSON without going through CSV', async () => {
    const rows = await rowsOf(fixture())

    for (const entity of ENTITIES) {
      expect(Array.isArray(rows[entity])).toBe(true)
      expect(rows[entity].length).toBeGreaterThan(0)      // the admit case
    }
    expect(rows.enrollments.find(e => e.role === 'student')).toMatchObject({
      classSourcedId: 'key-c1', userSourcedId: 'A1', schoolSourcedId: '12210518', role: 'student'
    })
    expect(rows.results[0]).toMatchObject({ studentSourcedId: 'A1', score: '80', scoreStatus: 'fully graded' })
  })

  it('every CSV file carries exactly the rows the builder derived, in order', async () => {
    const docs = fixture()
    const rows = await rowsOf(docs)
    const { files, counts } = await run(docs)

    for (const entity of ENTITIES) {
      const fromCsv = parse(files[entity + '.csv'])
      expect(fromCsv.length).toBe(rows[entity].length)
      expect(counts[entity]).toBe(rows[entity].length)
      expect(fromCsv.map(r => r.sourcedId)).toEqual(rows[entity].map(r => String(r.sourcedId)))
    }
  })

  it('names its columns per entity, so a JSON binding serves the same fields the CSV does', async () => {
    const rows = await rowsOf(fixture())

    for (const entity of ENTITIES) {
      expect(Array.isArray(ENTITY_COLUMNS[entity])).toBe(true)
      expect(ENTITY_COLUMNS[entity][0]).toBe('sourcedId')
      // A column the rows never carry would export a permanently blank field.
      expect(Object.keys(rows[entity][0]).sort()).toEqual([...ENTITY_COLUMNS[entity]].sort())
    }
  })

  it('scopes rows the same way the files are scoped -- another district is excluded', async () => {
    const rows = await rowsOf([klass({ id: 'c1', school: 'S1' }), klass({ id: 'c3', school: 'S3' })], { id: 'd1' })

    expect(rows.classes.map(c => c.sourcedId)).toEqual(['key-c1'])
  })

  it('refuses an unknown scope node before reading anything', async () => {
    await expect(rowsOf([], { id: 'GHOST' })).rejects.toMatchObject({ badRequest: true, code: 'SCOPE_NOT_FOUND' })
  })

  // --- boundaries ------------------------------------------------------------------------------------

  it('a group with no roster docs yields orgs from geography alone and every other entity empty', async () => {
    const rows = await rowsOf([])

    expect(rows.orgs.length).toBeGreaterThan(0)          // the location list IS the org tree
    for (const entity of ENTITIES.filter(e => e !== 'orgs')) expect(rows[entity]).toEqual([])

    const { files } = await run([])
    // A header-only file, not a missing one: the reader distinguishes "no classes" from "no classes file".
    expect(files['classes.csv'].trim().split('\n')).toHaveLength(1)
    expect(files['manifest.csv']).toContain('file.lineItems,absent')
    expect(files['manifest.csv']).toContain('file.results,absent')
  })

  it('a filter matching nothing empties the roster without failing', async () => {
    const rows = await rowsOf(fixture(), { filters: { grade: 'grade9' } })

    for (const entity of ['classes', 'users', 'enrollments', 'demographics', 'courses', 'academicSessions', 'lineItems', 'results']) {
      expect(rows[entity]).toEqual([])
    }
  })

  /**
   * Escaping belongs to the CSV binding, NOT to the derivation. A row must carry the raw value so a JSON
   * binding serves the text a human typed; only the CSV file quotes it. Getting this backwards
   * double-escapes every quote the moment a second binding exists.
   */
  it('a comma, a quote and a newline survive raw in the row and are escaped only in the CSV', async () => {
    const k = klass({ id: 'c1', school: 'S1' })
    k.items[0].inputs[0].value = 'Darasa "A", Juu\nmpya'

    const rows = await rowsOf([k])
    expect(rows.classes[0].title).toBe('Darasa "A", Juu\nmpya')

    const { files } = await run([k])
    expect(files['classes.csv']).toContain('"Darasa ""A"", Juu\nmpya"')
  })

  it('a score of 0 exports as 0, not as blank -- and a blank percentage is still a graded row', async () => {
    const docs = [
      klass({ id: 'c1', school: 'S1', curriculum: ['math'] }),
      core({ id: 's1', sisId: 'A1', school: 'S1', classId: 'c1' }),
      logRow({ studentId: 's1', classId: 'c1', curriculumId: 'math', itemId: 'zero', percent: 0 }),
      logRow({ studentId: 's1', classId: 'c1', curriculumId: 'math', itemId: 'blank', percent: '' })
    ]

    const rows = await rowsOf(docs)

    const byItem = new Map(rows.results.map(r => [r.lineItemSourcedId, r]))
    expect(byItem.get('key-c1::zero').score).toBe('0')      // falsy, but a real mark
    expect(byItem.get('key-c1::blank').score).toBe('')
    expect(rows.results.every(r => r.scoreStatus === 'fully graded')).toBe(true)
  })

  it('one subtask sat by two children is ONE lineItem and two results', async () => {
    const rows = await rowsOf([
      klass({ id: 'c1', school: 'S1', curriculum: ['math'] }),
      core({ id: 's1', sisId: 'A1', school: 'S1', classId: 'c1' }),
      core({ id: 's2', sisId: 'A2', school: 'S1', classId: 'c1' }),
      logRow({ studentId: 's1', classId: 'c1', curriculumId: 'math', itemId: 'count', percent: 80 }),
      logRow({ studentId: 's2', classId: 'c1', curriculumId: 'math', itemId: 'count', percent: 40 })
    ])

    expect(rows.lineItems).toHaveLength(1)
    expect(rows.results.map(r => r.studentSourcedId).sort()).toEqual(['A1', 'A2'])
  })

  // A re-sit of a section is its own eval-log line (`..._r2`). OneRoster allows one result per student
  // per lineItem and its sourcedId must be unique, so the export keeps the LATEST sitting -- the same
  // "one latest row per subtask" it always exported.
  it('a re-sat subtask is still ONE result per child: the latest sitting', async () => {
    const resit = Object.assign(logRow({ studentId: 's1', classId: 'c1', curriculumId: 'math', itemId: 'count', percent: 90, at: '2026-06-01T00:00:00.000Z' }),
      { _id: 'student-log_s1_math_count_r2' })
    const first = logRow({ studentId: 's1', classId: 'c1', curriculumId: 'math', itemId: 'count', percent: 40 })
    for (const order of [[first, resit], [resit, first]]) {
      const rows = await rowsOf([
        klass({ id: 'c1', school: 'S1', curriculum: ['math'] }),
        core({ id: 's1', sisId: 'A1', school: 'S1', classId: 'c1' }),
        ...order
      ])
      expect(rows.results.map(r => [r.sourcedId, r.score])).toEqual([['key-c1::count::A1', '90']])
    }
  })

  it('a class with no curriculum and no teachers still exports, as one section with no course', async () => {
    const rows = await rowsOf([
      klass({ id: 'c1', school: 'S1', curriculum: [], teachers: [] }),
      core({ id: 's1', sisId: 'A1', school: 'S1', classId: 'c1' })
    ])

    expect(rows.classes).toHaveLength(1)
    expect(rows.classes[0].courseSourcedId).toBe('')
    expect(rows.courses).toEqual([])
    expect(rows.enrollments.map(e => e.role)).toEqual(['student'])
    expect(rows.users.map(u => u.role)).toEqual(['student'])
  })

  it('a student with no sisId and a school with no sisId fall back to their ids, never to blank', async () => {
    const rows = await rowsOf([
      klass({ id: 'c3', school: 'S3' }),                         // S3 (Konde) carries no metadata.sisId
      core({ id: 's1', sisId: undefined, school: 'S3', classId: 'c3' })
    ])

    expect(rows.users.find(u => u.role === 'student').sourcedId).toBe('s1')
    expect(rows.orgs.find(o => o.name === 'Konde').sourcedId).toBe('S3')
    expect(rows.enrollments[0].schoolSourcedId).toBe('S3')
  })

  it('a subject taught across two years carries no single school year; one taught in one year keeps it', async () => {
    const rows = await rowsOf([
      klass({ id: 'c1', school: 'S1', year: '2026', curriculum: ['math', 'sci'] }),
      klass({ id: 'c2', school: 'S1', year: '2027', curriculum: ['math'] })
    ])

    const bySubject = new Map(rows.courses.map(c => [c.sourcedId, c]))
    expect(bySubject.get('math').schoolYearSourcedId).toBe('')          // 2026 AND 2027 -- no one session
    expect(bySubject.get('sci').schoolYearSourcedId).toBe('year-2026')
    expect(rows.academicSessions.map(s => s.sourcedId).sort()).toEqual(['year-2026', 'year-2027'])
  })
})

// Run-5 #16: a device user writes their own teacher profile and the student-log rows, and roster admins open
// this export in a spreadsheet. A value that starts like a formula must reach the file as text.
describe('formula neutralisation', () => {
  const formulaCell = /(^|,)"?[=+@]/m

  it('writes a device-edited teacher name and log title as text, and leaves ordinary values alone', async () => {
    const { files } = await run([
      teacherProfile('t1', 'T1', '=HYPERLINK("http://x.invalid","Ali")'),
      klass({ id: 'c1', school: 'S1', teachers: ['t1'] }),
      core({ id: 's1', sisId: 'A1', school: 'S1', classId: 'c1' }),
      logRow({ studentId: 's1', classId: 'c1', curriculumId: 'math', itemId: 'i1', percent: 80, title: '@SUM(A1:A9)' })
    ])
    for (const [name, text] of Object.entries(files)) {
      expect({ name, formula: formulaCell.test(text) }).toEqual({ name, formula: false })
    }
    expect(files['users.csv']).toContain(`'=HYPERLINK(`)
    expect(files['lineItems.csv']).toContain(`'@SUM(A1:A9)`)
    expect(files['users.csv']).toContain('A1')
    expect(files['users.csv']).not.toContain(`'A1`)
  })
})
