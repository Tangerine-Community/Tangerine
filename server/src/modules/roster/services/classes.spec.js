const {
  classKeyFor, checkNamePattern, composeClassName, setCurriculum, declaredEnrolmentsOf, importClasses,
  DEFAULT_NAME_PATTERN
} = require('./classes')

/**
 * The class import folds rows into sets, where a row can be silently lost: `finalize` and the fold are tested hardest,
 * plus the findings for a set with no children and a child with no stream.
 */

const CURRICULUM = () => ({
  locationsLevels: ['Grade', 'Group', 'Subject'],
  locations: {
    grade2: {
      id: 'grade2',
      label: 'Grade 2',
      children: {
        'grade2-awali': {
          id: 'grade2-awali',
          label: 'Awali',
          children: {
            a: { id: 'a', label: 'Awali Silabi', formId: 'form-silabi', children: {} },
            b: { id: 'b', label: 'Awali Maneno', formId: 'form-maneno', children: {} }
          }
        },
        'grade2-herufi': {
          id: 'grade2-herufi',
          label: '1 Herufi',
          children: { c: { id: 'c', label: '1 Herufi', formId: 'form-h1', children: {} } }
        }
      }
    }
  }
})

const LOCATIONS = () => ({
  locationsLevels: ['District', 'School'],
  locations: {
    d1: {
      id: 'd1',
      label: 'Wete',
      children: {
        S1: { id: 'S1', label: 'Ambasha', children: {} },
        S2: { id: 'S2', label: 'Bopwe 2', children: {} }
      }
    }
  }
})

/** A class-registration template shaped like the real one: on-open inputs present but EMPTY. */
const CLASS_TEMPLATE = () => ({
  _id: 'roster-template:class-registration',
  form: { id: 'class-registration' },
  items: [{
    id: 'class-registration',
    inputs: [
      { name: 'class_name', value: '', tagName: 'TANGY-INPUT' },
      { name: 'section', value: '', tagName: 'TANGY-INPUT' },
      { name: 'grade', value: '', tagName: 'TANGY-RADIO-BUTTONS' },
      // Empty, exactly as a headless generation leaves it -- the options come from on-open.
      { name: 'curriculum', value: [], tagName: 'TANGY-CHECKBOXES' },
      { name: 'grade_number', value: '', tagName: 'TANGY-SELECT' },
      { name: 'school_code', value: '', tagName: 'TANGY-INPUT' },
      { name: 'school_names', value: '', tagName: 'TANGY-INPUT' },
      { name: 'school_year', value: '', tagName: 'TANGY-INPUT' },
      { name: 'location', value: [], tagName: 'TANGY-LOCATION' }
    ]
  }]
})

const core = ({ id, school, grade, section, classId = '', name = 'A Child' }) => ({
  _id: id,
  rosterStudentCore: true,
  sisId: `sis-${id}`,
  location: { District: 'd1', School: school },
  items: [{
    id: 'student-registration',
    inputs: [
      { name: 'student_name', value: name },
      { name: 'grade', value: grade },
      ...(section === undefined ? [] : [{ name: 'section', value: section }]),
      { name: 'classId', value: classId }
    ]
  }]
})

/** A fake group database: `find` by the one selector key each caller uses, plus put/get. */
function fakeDb (docs = []) {
  const store = new Map(docs.map(doc => [doc._id, JSON.parse(JSON.stringify(doc))]))
  return {
    store,
    puts: [],
    async get (id) {
      if (!store.has(id)) { const error = new Error('missing'); error.status = 404; throw error }
      return JSON.parse(JSON.stringify(store.get(id)))
    },
    async put (doc) {
      this.puts.push(JSON.parse(JSON.stringify(doc)))
      store.set(doc._id, JSON.parse(JSON.stringify(doc)))
      return { ok: true, id: doc._id, rev: '1' }
    },
    async find ({ selector }) {
      const key = Object.keys(selector)[0]
      return { docs: [...store.values()].filter(doc => doc[key] === selector[key]).map(d => JSON.parse(JSON.stringify(d))) }
    }
  }
}

const SERVICE_ACCOUNT = {
  _id: 'roster-import-service-account',
  rosterServiceAccount: true
}

const teacher = (sisId, id) => ({ _id: id, rosterTeacher: true, sisId, items: [] })

function baseDocs (extra = []) {
  return [
    SERVICE_ACCOUNT,
    // The stored template document: `requireTemplate` returns the DOC and the shape lives under
    // `.template`. Getting this wrong in the fake produced class documents with no inputs at all, which
    // then read back as "class_name changed" on every re-run -- so the fake shape is load-bearing.
    { _id: 'roster-template:class-registration', fingerprint: 'x', template: CLASS_TEMPLATE() },
    teacher('280885', 'prof-jamila'),
    teacher('123456', 'prof-ali'),
    ...extra
  ]
}

let ids = 0
const run = (db, rows, options = {}) => importClasses(db, { userTrust: ANYONE,
  rows,
  options: Object.assign({ dryRun: true, year: '2026' }, options),
  locationList: LOCATIONS(),
  curriculumList: CURRICULUM(),
  groupId: 'g1',
  actor: { username: 'importer' },
  now: 1700000000000,
  newId: () => `class-${++ids}`
})

beforeEach(() => { ids = 0 })

// Everyone is trusted unless a test says otherwise; the trust cases pass their own sets.
const ANYONE = { trusted: { has: () => true }, blocked: new Set(), stated: { has: () => true } }

describe('classKeyFor', () => {
  it('is stable and ignores key order', () => {
    const a = classKeyFor({ school: 'S1', gradeId: 'grade2', stream: 'A', groupNodeId: 'g', year: '2026', term: '' })
    const b = classKeyFor({ groupNodeId: 'g', year: '2026', gradeId: 'grade2', school: 'S1', term: '', stream: 'A' })
    expect(a).toBe(b)
  })

  it('separates every part that identifies a set', () => {
    const base = { school: 'S1', gradeId: 'grade2', stream: 'A', groupNodeId: 'g', year: '2026', term: '' }
    const keys = new Set([
      classKeyFor(base),
      classKeyFor({ ...base, school: 'S2' }),
      classKeyFor({ ...base, stream: 'B' }),
      classKeyFor({ ...base, groupNodeId: 'h' }),
      classKeyFor({ ...base, year: '2027' }),
      classKeyFor({ ...base, term: '1' })
    ])
    expect(keys.size).toBe(6)
  })

  it('does not collide when a part contains the separator', () => {
    // Why the key is hashed from an array rather than joined: a stream may legitimately be called 'A|B'.
    const a = classKeyFor({ school: 'S1', gradeId: 'g', stream: 'A|B', groupNodeId: 'x', year: '2026', term: '' })
    const b = classKeyFor({ school: 'S1', gradeId: 'g', stream: 'A', groupNodeId: 'B|x', year: '2026', term: '' })
    expect(a).not.toBe(b)
  })
})

describe('composeClassName', () => {
  it('uses the stored token order', () => {
    const parts = { gradeLabel: 'Grade 2', stream: 'A', groupLabel: 'Awali' }
    expect(composeClassName({ tokens: ['grade', 'group', 'stream'], separators: [' ', '-'] }, parts)).toBe('Grade 2 Awali-A')
    expect(composeClassName({ tokens: ['group', 'grade'], separators: [' '] }, parts)).toBe('Awali Grade 2')
    expect(composeClassName({ tokens: ['group'], separators: [] }, parts)).toBe('Awali')
  })

  it('drops a token with nothing behind it, and its separator with it', () => {
    // An unnamed stream must not leave a trailing '-'. This is the whole reason separators are positional
    // rather than baked into a template string.
    expect(composeClassName(DEFAULT_NAME_PATTERN, { gradeLabel: 'Grade 2', stream: '', groupLabel: 'Awali' }))
      .toBe('Grade 2 Awali')
  })

  it('defaults when NO pattern was expressed, which is not the same as an empty one', () => {
    // Absent means "no preference". An empty token list means the operator deselected every chip, which is a
    // different thing and is blocked -- it would name every class ''.
    const parts = { gradeLabel: 'Grade 2', stream: 'A', groupLabel: 'Awali' }
    expect(composeClassName(undefined, parts)).toBe('Grade 2 Awali-A')
    expect(composeClassName({}, parts)).toBe('Grade 2 Awali-A')
    expect(composeClassName({ tokens: [] }, parts)).toBe('')
  })

  it('renders an unknown token honestly rather than hiding it behind a default', () => {
    // The renderer must NOT paper over this: `checkNamePattern` refuses it and the preview shows it. A silent
    // fallback here would conceal the one mistake the preview exists to reveal.
    const parts = { gradeLabel: 'Grade 2', stream: 'A', groupLabel: 'Awali' }
    expect(composeClassName({ tokens: ['nonsense'] }, parts)).toBe('')
    expect(composeClassName({ tokens: ['grade', 'nonsense'] }, parts)).toBe('Grade 2')
  })
})

describe('checkNamePattern', () => {
  it('treats an absent pattern as no preference, not as a mistake', () => {
    expect(checkNamePattern(undefined)).toEqual({ tokens: DEFAULT_NAME_PATTERN.tokens, unknown: [] })
    expect(checkNamePattern({}).unknown).toEqual([])
  })

  it('names every unknown token', () => {
    expect(checkNamePattern({ tokens: ['grade', 'subject', 'teacher'] }))
      .toEqual({ tokens: ['grade'], unknown: ['subject', 'teacher'] })
  })

  it('is reproducible -- the same pattern and parts give a byte-identical name', () => {
    const parts = { gradeLabel: 'Grade 2', stream: 'A', groupLabel: 'Awali' }
    expect(composeClassName(DEFAULT_NAME_PATTERN, parts)).toBe(composeClassName(DEFAULT_NAME_PATTERN, parts))
  })
})

/**
 * The form is the authority on its own shape: the writer fills what the template declares (per the class
 * field policy) and reports no absence; no input names are hardcoded.
 */
describe('a class form that declares fewer inputs', () => {
  const ROW = { school: 'S1', teacher: '280885', grade: 'Grade 2', stream: 'A', group: 'Awali' }

  const sefShapedTemplate = () => {
    const template = CLASS_TEMPLATE()
    const drop = ['section', 'grade_number', 'school_code']
    template.items[0].inputs = template.items[0].inputs.filter(input => !drop.includes(input.name))
    return template
  }

  const withTemplate = template => fakeDb([
    SERVICE_ACCOUNT,
    { _id: 'roster-template:class-registration', fingerprint: 'x', template },
    teacher('280885', 'prof-jamila'),
    core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })
  ])

  it('says NOTHING about the fields it has no home for', async () => {
    const result = await run(withTemplate(sefShapedTemplate()), [ROW])

    // The two codes that used to fire here. A form is allowed to be shaped this way.
    expect(result.report.warnings.map(w => w.code)).not.toContain('FIELDS_NOT_ON_THIS_FORM')
    expect(result.report.warnings.map(w => w.code)).not.toContain('FIELD_NOT_IN_TEMPLATE')
  })

  // The reason no absence is reported: the school is carried by the location, exactly as on `user-profile`.
  // `school_code` was never a field a class needs -- it was a duplicate of where the record already sits.
  it('places the class by LOCATION, whether or not the form shows a school field', async () => {
    const db = withTemplate(sefShapedTemplate())
    await run(db, [ROW], { dryRun: false })
    const doc = db.puts.find(written => written.rosterClass)

    expect(doc.location).toMatchObject({ School: 'S1' })
  })

  // A form spelling the stream `stream` rather than `section` is filled, with no configuration: the policy
  // lists candidates and the first one the form declares wins. A fixed name would have written nothing.
  it('fills whichever spelling of a field the form actually declares', async () => {
    const template = CLASS_TEMPLATE()
    const section = template.items[0].inputs.find(input => input.name === 'section')
    section.name = 'stream'
    const db = withTemplate(template)
    await run(db, [ROW], { dryRun: false })
    const doc = db.puts.find(written => written.rosterClass)

    expect(doc.items[0].inputs.find(input => input.name === 'stream').value).toBe('A')
  })

  it('honours a group’s own class field policy over the default', async () => {
    const template = CLASS_TEMPLATE()
    template.items[0].inputs.find(input => input.name === 'section').name = 'mkondo'
    const db = withTemplate(template)
    await importClasses(db, { userTrust: ANYONE,
      rows: [ROW],
      options: { dryRun: false, year: '2026' },
      locationList: LOCATIONS(),
      curriculumList: CURRICULUM(),
      groupId: 'g1',
      groupDoc: { rosterClassFieldPolicy: { stream: ['mkondo'] } },
      now: 1700000000000,
      newId: () => 'class-policy'
    })
    const doc = db.puts.find(written => written.rosterClass)

    expect(doc.items[0].inputs.find(input => input.name === 'mkondo').value).toBe('A')
  })

  // The reason the absence is harmless: the document carries all of it, and the document is what every
  // query, the mover and the reconciliation view select on. If this ever stops being true the finding above
  // is lying to the operator.
  it('still stamps every one of those values on the DOCUMENT', async () => {
    const db = withTemplate(sefShapedTemplate())
    await run(db, [ROW], { dryRun: false })
    const doc = db.puts.find(written => written.rosterClass)

    expect(doc).toMatchObject({
      stream: 'A', schoolCode: 'S1', gradeNodeId: 'grade2', groupNodeId: 'grade2-awali', schoolYear: '2026'
    })
  })

  /**
   * The one case worth reporting: a template with nowhere to put anything (an empty or wrong form).
   */
  it('reports a template it can fill NOTHING on, and says every class would be blank', async () => {
    const template = CLASS_TEMPLATE()
    template.items[0].inputs = template.items[0].inputs.filter(input =>
      ['curriculum', 'location'].includes(input.name))
    const result = await run(withTemplate(template), [ROW])
    const findings = result.report.warnings.filter(w => w.code === 'CLASS_TEMPLATE_HAS_NO_FIELDS')

    expect(findings).toHaveLength(1)
    expect(findings[0].message).toContain('Regenerate it on the Templates tab')
    expect(findings[0].message).toContain('created blank')
  })
})

/**
 * The multi-subject class: `group: '*'` means every group of the grade, as ONE class carrying several
 * curricula rather than one class per subject.
 */
describe('all groups of a grade (group: "*")', () => {
  const ALL = { school: 'S1', teacher: '280885', grade: 'Grade 2', stream: 'A', group: '*' }

  it('creates ONE class per stream, carrying every group’s curriculum', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    const result = await run(db, [ALL])

    expect(result.sets).toHaveLength(1)
    // The fixture's Grade 2 binds these across its groups; the union, de-duplicated.
    expect(result.sets[0].curriculum.length).toBeGreaterThan(1)
    expect(new Set(result.sets[0].curriculum).size).toBe(result.sets[0].curriculum.length)
    expect(result.sets[0].allGroups).toBe(true)
  })

  // The whole point: the child gets ONE classId, not one per subject.
  it('enrols each child ONCE, with a scalar classId', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    await run(db, [ALL], { dryRun: false })
    const kid = db.puts.find(doc => doc._id === 'kid1')
    const classId = kid.items[0].inputs.find(input => input.name === 'classId').value

    expect(Array.isArray(classId)).toBe(false)
    expect(classId).toBe(db.puts.find(doc => doc.rosterClass)._id)
  })

  // The synthetic id matches no node in the curriculum list, so the groups it covers are stamped as well --
  // otherwise the mover would look up `grade2:all`, find nothing, and read a deleted group.
  it('stamps the groups it covers, because its own groupNodeId is synthetic', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    await run(db, [ALL], { dryRun: false })
    const doc = db.puts.find(written => written.rosterClass)

    expect(doc.groupNodeId).toBe('grade2:all')
    expect(doc.groupNodeIds.length).toBeGreaterThan(1)
  })

  it('is a DIFFERENT class from a single-group one, so the two never collide', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    const result = await run(db, [ALL, { ...ALL, group: 'Awali' }])

    expect(result.sets).toHaveLength(2)
    expect(new Set(result.sets.map(set => set.key)).size).toBe(2)
  })

  it('leaves the group token out of the name, so it reads "Grade 2 A"', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    const result = await run(db, [ALL])

    expect(result.sets[0].className).toBe('Grade 2 A')
  })

  it('refuses an unknown grade rather than silently covering nothing', async () => {
    const db = fakeDb(baseDocs())
    const result = await run(db, [{ ...ALL, grade: 'Standard Iin' }])

    expect(result.report.errors.map(error => error.code)).toEqual(['GRADE_NOT_FOUND'])
  })
})

describe('setCurriculum', () => {
  it('BUILDS the options when the template has none -- the on-open case', () => {
    const doc = CLASS_TEMPLATE()
    const result = setCurriculum(doc, ['form-silabi', 'form-maneno'])
    const value = doc.items[0].inputs.find(i => i.name === 'curriculum').value
    expect(result.built).toBe(true)
    expect(result.missing).toEqual([])
    expect(value.map(o => [o.name, o.value])).toEqual([['form-silabi', 'on'], ['form-maneno', 'on']])
  })

  it('⚠️ REPLACES whatever the template declares -- the list is the only authority', () => {
    // A stored template's options are a snapshot of some earlier run of the form's on-open. Honouring them
    // would pin a class to what the curriculum list said THEN instead of what it says now, so they are
    // replaced outright rather than merged.
    const doc = CLASS_TEMPLATE()
    doc.items[0].inputs.find(i => i.name === 'curriculum').value = [
      { name: 'form-stale', value: 'on', tagName: 'TANGY-CHECKBOX' },
      { name: 'form-h1', value: 'on', tagName: 'TANGY-CHECKBOX' }
    ]
    setCurriculum(doc, ['form-silabi'])
    const value = doc.items[0].inputs.find(i => i.name === 'curriculum').value
    expect(value.map(o => o.name)).toEqual(['form-silabi'])
    expect(value[0].value).toBe('on')
  })

  it('resolves a group to its formIds from the list alone, never from the form', async () => {
    // "Give me group X of grade 2 and I go to the location list for the formId" -- the class form's on-open is
    // never read, so a class is bound to what the list says at import time.
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    const result = await run(db, [{ school: 'S1', teacher: '280885', grade: 'Grade 2', stream: 'A', group: 'Awali' }],
      { dryRun: false })
    const klass = db.puts.find(doc => doc.rosterClass)
    const ticked = klass.items[0].inputs.find(input => input.name === 'curriculum').value
      .filter(option => option.value === 'on').map(option => option.name)
    expect(ticked).toEqual(['form-silabi', 'form-maneno'])
    expect(result.sets[0].curriculum).toEqual(['form-silabi', 'form-maneno'])
  })

  it('reports a form with no curriculum input rather than pretending', () => {
    const doc = { items: [{ inputs: [{ name: 'class_name', value: '' }] }] }
    expect(setCurriculum(doc, ['form-silabi']).missing).toEqual(['form-silabi'])
  })
})

describe('declaredEnrolmentsOf', () => {
  it('reads one value, many values, and none', () => {
    expect(declaredEnrolmentsOf(core({ id: 'a', school: 'S1', grade: '2', classId: '' }))).toEqual([])
    expect(declaredEnrolmentsOf(core({ id: 'a', school: 'S1', grade: '2', classId: 'c1' }))).toEqual(['c1'])
    expect(declaredEnrolmentsOf(core({ id: 'a', school: 'S1', grade: '2', classId: ['c1', 'c2'] }))).toEqual(['c1', 'c2'])
  })

  it('distinguishes "no classId input" from "an empty one"', () => {
    // null means this content set does not express enrollment this way; [] means it does and she is in none.
    const without = { items: [{ inputs: [{ name: 'student_name', value: 'x' }] }] }
    expect(declaredEnrolmentsOf(without)).toBe(null)
  })
})

describe('importClasses', () => {
  const ROW = { school: 'S1', teacher: '280885', grade: 'Grade 2', stream: 'A', group: 'Awali' }

  it('refuses without a year, because the year identifies the class', async () => {
    await expect(importClasses(fakeDb(baseDocs()), { userTrust: ANYONE,
      rows: [ROW], options: { dryRun: true }, locationList: LOCATIONS(), curriculumList: CURRICULUM(), groupId: 'g1'
    })).rejects.toMatchObject({ code: 'YEAR_REQUIRED', badRequest: true })
  })

  it('refuses a curriculum list with no grades once, not once per row', async () => {
    await expect(importClasses(fakeDb(baseDocs()), { userTrust: ANYONE,
      rows: [ROW, ROW, ROW],
      options: { dryRun: true, year: '2026' },
      locationList: LOCATIONS(),
      curriculumList: { locationsLevels: ['Grade', 'Subject'], locations: {} },
      groupId: 'g1'
    })).rejects.toMatchObject({ code: 'CURRICULUM_LIST_NOT_USABLE' })
  })

  describe('a Grade -> Subject list (no group level)', () => {
    const GRADE_SUBJECT = () => ({
      locationsLevels: ['Grade', 'Subject'],
      locations: {
        grade2: {
          id: 'grade2',
          label: 'Grade 2',
          children: {
            reading: { id: 'reading', label: 'Reading', formId: 'form-reading', children: {} },
            math: { id: 'math', label: 'Mathematics', formId: 'form-math', children: {} }
          }
        }
      }
    })
    const runGradeSubject = (db, rows) => importClasses(db, { userTrust: ANYONE,
      rows,
      options: { dryRun: true, year: '2026' },
      locationList: LOCATIONS(),
      curriculumList: GRADE_SUBJECT(),
      groupId: 'g1',
      actor: { username: 'importer' },
      now: 1700000000000,
      newId: () => `class-${++ids}`
    })

    it('makes one class per grade and stream, assessing every subject of the grade, with no group named', async () => {
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
      const result = await runGradeSubject(db, [{ ...ROW, group: '' }])

      expect(result.report.errors).toEqual([])
      expect(result.report.created).toBe(1)
      expect(result.sets).toHaveLength(1)
      expect(result.sets[0]).toMatchObject({ className: 'Grade 2 A', grade: 'Grade 2', stream: 'A', children: 1 })
      expect(result.sets[0].curriculum).toEqual(['form-reading', 'form-math'])
    })

    it('treats "*" the same as a blank group', async () => {
      const db = fakeDb(baseDocs())
      const blank = await runGradeSubject(db, [{ ...ROW, group: '' }])
      const all = await runGradeSubject(fakeDb(baseDocs()), [{ ...ROW, group: '*' }])
      expect(all.report.errors).toEqual([])
      expect(all.sets[0].curriculum).toEqual(blank.sets[0].curriculum)
      expect(all.sets[0].className).toBe(blank.sets[0].className)
    })

    it('still refuses a grade the list does not have', async () => {
      const result = await runGradeSubject(fakeDb(baseDocs()), [{ ...ROW, grade: 'Grade 9', group: '' }])
      expect(result.report.errors.map(error => error.code)).toEqual(['GRADE_NOT_FOUND'])
    })
  })

  it('creates one class per set and stamps the parts of its key', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    const result = await run(db, [ROW])

    expect(result.report.errors).toEqual([])
    expect(result.report.created).toBe(1)
    expect(result.sets).toHaveLength(1)
    expect(result.sets[0]).toMatchObject({
      className: 'Grade 2 Awali-A', school: 'S1', grade: 'Grade 2', stream: 'A',
      group: 'Awali', groupNodeId: 'grade2-awali', teachers: ['280885'], children: 1
    })
    expect(result.sets[0].curriculum).toEqual(['form-silabi', 'form-maneno'])
  })

  it('⚠️ FOLDS four teachers of one set into ONE class, not four', async () => {
    // The real Wete file: 12210517/Standard II/A shared by four teachers. Four classes here would be four
    // registers that CouchDB never sees as conflicting.
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    const result = await run(db, [
      ROW,
      { ...ROW, teacher: '123456' },
      { ...ROW, teacher: '280885' },
      { ...ROW, teacher: '123456' }
    ])

    expect(result.sets).toHaveLength(1)
    expect(result.sets[0].teachers.sort()).toEqual(['123456', '280885'])
    expect(result.sets[0].rows).toEqual([1, 2, 3, 4])
    expect(result.report.created).toBe(1)
    // ...and the other three rows are accounted for, which is what finalize asserts.
    expect(result.report.unchanged).toBe(3)
  })

  it('makes one class per group when a set has two groups', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    const result = await run(db, [ROW, { ...ROW, group: '1 Herufi' }])
    expect(result.sets.map(set => set.group).sort()).toEqual(['1 Herufi', 'Awali'])
    expect(result.report.created).toBe(2)
  })

  it('enrolls a child in every group of her stream, in one classId', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    const result = await run(db, [ROW, { ...ROW, group: '1 Herufi' }], { dryRun: false })

    const written = db.puts.find(doc => doc._id === 'kid1')
    const classId = written.items[0].inputs.find(input => input.name === 'classId').value
    expect(Array.isArray(classId)).toBe(true)
    expect(classId).toHaveLength(2)
    expect(result.enrolled).toBe(1)
  })

  it('keeps a single enrollment SCALAR, so the existing view emits exactly one row', async () => {
    // Back-compat is the whole argument for multi-value classId: one group must produce byte-identical
    // shape to today.
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    await run(db, [ROW], { dryRun: false })
    const written = db.puts.find(doc => doc._id === 'kid1')
    expect(written.items[0].inputs.find(input => input.name === 'classId').value).toBe('class-1')
  })

  it('is idempotent: a second identical run creates nothing and enrolls nobody', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    await run(db, [ROW], { dryRun: false })
    const again = await run(db, [ROW], { dryRun: false })
    expect(again.report.created).toBe(0)
    expect(again.report.unchanged).toBe(1)
    expect(again.enrolled).toBeUndefined()
  })

  it('replaces a class\x27s teachers with the ones a re-import names (owner rule, 2026-11-02)', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    await run(db, [ROW, { ...ROW, teacher: '123456' }], { dryRun: false })
    const first = db.puts.find(doc => doc.rosterClass)
    expect(first.teacherProfileIds.sort()).toEqual(['prof-ali', 'prof-jamila'])

    // The file is the truth for every class it names: a teacher it no longer lists is taken off the class.
    const db2 = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' }), first]))
    const result = await run(db2, [ROW], { dryRun: false })
    expect(result.report.updated).toBe(1)
    const after = db2.store.get(first._id)
    expect(after.teacherProfileIds).toEqual(['prof-jamila'])
    expect(after.accessUserIds).toEqual(['prof-jamila'])
    // `removed` drives the wide reconcile (finding 75) just as an addition does.
    expect(result.teacherChanges.removed).toBe(1)
    expect(result.report.warnings.map(w => w.code)).toContain('CLASS_TEACHERS_REPLACED')
  })

  it('leaves a class the file does not name with the teachers it has', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    await run(db, [ROW, { ...ROW, teacher: '123456' }], { dryRun: false })
    const first = db.puts.find(doc => doc.rosterClass)
    const db2 = fakeDb(baseDocs([core({ id: 'kid2', school: 'S2', grade: '2', section: 'A' }), first]))
    await run(db2, [{ ...ROW, school: 'S2', teacher: '123456' }], { dryRun: false })
    expect(db2.store.get(first._id).teacherProfileIds.sort()).toEqual(['prof-ali', 'prof-jamila'])
  })

  it('reports every child the file covers who would be left with no class', async () => {
    // kid1 is in stream A, which the file gives a class; kid2 is in stream C, which no row offers.
    const db = fakeDb(baseDocs([
      core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' }),
      core({ id: 'kid2', school: 'S1', grade: '2', section: 'C' }),
      // Another school -- outside what this file covers, so never reported here.
      core({ id: 'kid3', school: 'S2', grade: '2', section: 'A' })
    ]))
    const result = await run(db, [ROW])
    const found = result.report.warnings.filter(w => w.code === 'CHILD_WITHOUT_CLASS')
    expect(found).toHaveLength(1)
    expect(found[0].message).toMatch(/^1 child/)
    expect(result.childrenWithoutClass.map(child => child.studentId)).toEqual(['kid2'])
  })

  it('does not report an archived child, whichever of the two flags archived her', async () => {
    // Review 2026-11-06 finding 6: the editor's Archive button sets only `archived`.
    const db = fakeDb(baseDocs([
      core({ id: 'kid1', school: 'S1', grade: '2', section: 'C' }),
      Object.assign(core({ id: 'kid2', school: 'S1', grade: '2', section: 'C' }), { archived: true }),
      Object.assign(core({ id: 'kid3', school: 'S1', grade: '2', section: 'C' }), { archive: true })
    ]))
    const result = await run(db, [ROW])
    expect(result.childrenWithoutClass.map(child => child.studentId)).toEqual(['kid1'])
  })

  // A class is written by the import service account, so `createdBy` delivers it to nobody, and a teacher
  // on the mine-plus-assigned-to-me preset has no location axis either. `accessUserIds` is the only thing
  // that puts the class on her tablet.
  it('stamps accessUserIds with the set\'s teachers so the class reaches them', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    await run(db, [ROW, { ...ROW, teacher: '123456' }], { dryRun: false })
    const written = db.puts.find(doc => doc.rosterClass)
    expect(written.accessUserIds.sort()).toEqual(['prof-ali', 'prof-jamila'])
    expect(written.accessUserIds.sort()).toEqual(written.teacherProfileIds.sort())
  })

  // Without this a re-run reports `unchanged` -- correct about the roster, wrong about the tablets -- and
  // there is no other occasion on which an existing class is rewritten.
  it('heals a class written before delivery was stamped', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    await run(db, [ROW], { dryRun: false })
    const stale = JSON.parse(JSON.stringify(db.puts.find(doc => doc.rosterClass)))
    delete stale.accessUserIds

    const db2 = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' }), stale]))
    const result = await run(db2, [ROW], { dryRun: false })
    expect(result.report.updated).toBe(1)
    expect(db2.store.get(stale._id).accessUserIds).toEqual(['prof-jamila'])
  })

  it('writes nothing at all on a dry run', async () => {
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    const result = await run(db, [ROW])
    expect(db.puts).toEqual([])
    expect(result.applied).toBe(false)
    // 1 from the row + 1 empty ladder rung: this grade has two groups, and the one the row did not
    // name is created as a promotion destination.
    expect(result.wouldWriteClasses).toBe(2)
    expect(result.ladderClasses).toBe(1)
    expect(result.wouldEnroll).toBe(1)
  })

  describe('school name check -- a WARNING, the code still decides', () => {
    it('warns when the file names a different school than the code resolves to, and still plans the class', async () => {
      const result = await run(fakeDb(baseDocs()), [{ ...ROW, schoolName: 'Bopwe 2' }])
      const found = result.report.warnings.filter(w => w.code === 'SCHOOL_NAME_MISMATCH')
      expect(found).toHaveLength(1)
      expect(found[0].message).toMatch(/"S1" is "Ambasha"/)
      expect(result.report.errors).toHaveLength(0)
    })

    it('stays quiet when the name agrees', async () => {
      const result = await run(fakeDb(baseDocs()), [{ ...ROW, schoolName: 'AMBASHA primary' }])
      expect(result.report.warnings.map(w => w.code)).not.toContain('SCHOOL_NAME_MISMATCH')
    })
  })

  describe('refusals -- the whole batch, never half of it', () => {
    it('refuses an unknown school, teacher, grade and group, each with its own code', async () => {
      const db = fakeDb(baseDocs())
      const result = await run(db, [
        { ...ROW, school: 'NOPE' },
        { ...ROW, teacher: '926401a' },
        { ...ROW, grade: 'Standard Iin' },
        { ...ROW, group: 'Trigonometry' },
        { ...ROW, group: '' }
      ])
      expect(result.report.errors.map(error => error.code)).toEqual([
        'SCHOOL_NOT_FOUND', 'TEACHER_NOT_FOUND', 'GRADE_NOT_FOUND', 'GROUP_NOT_FOUND', 'GROUP_REQUIRED'
      ])
      expect(result.applied).toBe(false)
    })

    it('refuses the two real defects in the user\'s own file by their exact values', async () => {
      const db = fakeDb(baseDocs())
      const result = await run(db, [
        { ...ROW, teacher: '926401a' },
        { ...ROW, grade: 'Standard Iin' }
      ])
      expect(result.report.errors[0].value).toBe('926401a')
      expect(result.report.errors[1].value).toBe('Standard Iin')
    })

    it('applies NOTHING when one row of many is bad', async () => {
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
      const result = await run(db, [ROW, { ...ROW, group: 'Trigonometry' }], { dryRun: false })
      expect(result.report.errors).toHaveLength(1)
      expect(result.applied).toBe(false)
      expect(db.puts).toEqual([])
    })

    it('⚠️ blocks Apply on an unknown name token, and still shows the preview', async () => {
      // Shown in the preview AND not allowed: a bare 400 would give the operator nothing to look at, and a
      // silent default would give them names they did not ask for on every class.
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
      const result = await run(db, [ROW], { dryRun: false, namePattern: { tokens: ['subject'], separators: [' '] } })
      expect(result.blockers.map(blocker => blocker.code)).toEqual(['NAME_PATTERN_UNKNOWN_TOKEN'])
      expect(result.blockers[0].value).toBe('subject')
      expect(result.blockers[0].message).toContain('empty name')
      expect(result.applied).toBe(false)
      expect(db.puts).toEqual([])
      // The preview is still there, which is the point.
      expect(result.sets).toHaveLength(1)
    })

    it('blocks a partially unknown pattern too, and says the token does nothing', async () => {
      const result = await run(fakeDb(baseDocs()), [ROW], { namePattern: { tokens: ['grade', 'teacher'] } })
      expect(result.blockers[0].value).toBe('teacher')
      expect(result.blockers[0].message).toContain('contribute nothing')
      expect(result.sets[0].className).toBe('Grade 2')
    })

    it('blocks a pattern with every chip deselected', async () => {
      const result = await run(fakeDb(baseDocs()), [ROW], { namePattern: { tokens: [] } })
      expect(result.blockers.map(blocker => blocker.code)).toEqual(['NAME_PATTERN_EMPTY'])
      expect(result.sets[0].className).toBe('')
    })

    it('allowUnsafe does not override a blocker', async () => {
      // allowUnsafe is for a judgement call about data. A token that does not exist is not one.
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
      const result = await run(db, [ROW],
        { dryRun: false, allowUnsafe: true, namePattern: { tokens: ['subject'] } })
      expect(result.applied).toBe(false)
      expect(db.puts).toEqual([])
    })

    it('names the grade\'s real groups in the refusal, so the file can be fixed', async () => {
      const result = await run(fakeDb(baseDocs()), [{ ...ROW, group: 'Trigonometry' }])
      expect(result.report.errors[0].message).toContain('Awali')
      expect(result.report.errors[0].message).toContain('1 Herufi')
    })
  })

  describe('the findings that stop a silently useless import', () => {
    it('⚠️ warns about a set that would be created with no children, naming school and code', async () => {
      // Teachers at S1, every child at S2. Valid, resolvable, and it produces empty registers.
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S2', grade: '2', section: 'A' })]))
      const result = await run(db, [ROW])
      const warning = result.report.warnings.find(w => w.code === 'SET_HAS_NO_CHILDREN')
      expect(warning).toBeDefined()
      expect(warning.message).toContain('Ambasha')
      // The operator's file holds the code, not the name: the message must carry both.
      expect(warning.message).toContain('(S1)')
      expect(result.sets[0].children).toBe(0)
      expect(result.report.unsafe.some(w => w.code === 'SET_HAS_NO_CHILDREN')).toBe(false)
      expect(result.report.errors).toEqual([])
    })

    it('⚠️ applies an empty-register batch by default -- students are often imported after classes', async () => {
      const noKids = () => fakeDb(baseDocs([core({ id: 'kid1', school: 'S2', grade: '2', section: 'A' })]))
      const applied = await run(noKids(), [ROW], { dryRun: false })
      expect(applied.applied).toBe(true)
      expect(applied.report.warnings.some(w => w.code === 'SET_HAS_NO_CHILDREN')).toBe(true)
    })

    it('refuses when a grade has two streams and a child has none (D6)', async () => {
      const db = fakeDb(baseDocs([
        core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' }),
        core({ id: 'kid2', school: 'S1', grade: '2', section: '' })
      ]))
      const result = await run(db, [ROW, { ...ROW, stream: 'B', teacher: '123456' }])
      const unsafe = result.report.unsafe.find(w => w.code === 'CHILD_HAS_NO_STREAM')
      expect(unsafe).toBeDefined()
      expect(unsafe.message).toContain('Add a stream column')
      // kid2 is placed nowhere rather than in both streams.
      expect(result.sets.reduce((total, set) => total + set.children, 0)).toBe(1)
    })

    it('needs NO stream on a child when the grade has only one', async () => {
      // The single-stream fallback: most schools have one unnamed stream and no column for it.
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: undefined })]))
      const result = await run(db, [{ ...ROW, stream: '' }])
      expect(result.report.unsafe.filter(w => w.code === 'CHILD_HAS_NO_STREAM')).toEqual([])
      expect(result.sets[0].children).toBe(1)
      expect(result.sets[0].className).toBe('Grade 2 Awali')
    })

    it('trusts the child\'s own stream over a single-stream file', async () => {
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'B' })]))
      const result = await run(db, [{ ...ROW, stream: 'A' }])
      expect(result.sets[0].children).toBe(0)
    })

    it('reports a child with no classId input instead of silently enrolling nobody', async () => {
      const noField = core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })
      noField.items[0].inputs = noField.items[0].inputs.filter(input => input.name !== 'classId')
      const result = await run(fakeDb(baseDocs([noField])), [ROW])
      expect(result.report.warnings.some(w => w.code === 'NO_ENROLLMENT_FIELD')).toBe(true)
    })
  })

  describe('a child already placed -- the one per-row choice', () => {
    const placed = () => core({ id: 'kid1', school: 'S1', grade: '2', section: 'A', classId: 'old-class' })

    it('keeps her where she is by default, and says so', async () => {
      const db = fakeDb(baseDocs([placed()]))
      const result = await run(db, [ROW], { dryRun: false })
      expect(result.placedChoices).toHaveLength(1)
      expect(result.placedChoices[0]).toMatchObject({ studentId: 'kid1', heldClassIds: ['old-class'] })
      expect(result.report.warnings.some(w => w.code === 'CHILDREN_ALREADY_PLACED')).toBe(true)
      expect(db.puts.find(doc => doc._id === 'kid1')).toBeUndefined()
    })

    it('names "add" as keeping the other class and "replace" as the way to move her out', async () => {
      const result = await run(fakeDb(baseDocs([placed()])), [ROW])
      const warning = result.report.warnings.find(w => w.code === 'CHILDREN_ALREADY_PLACED')
      expect(warning.message).not.toMatch(/reassign/)
      expect(warning.message).toMatch(/"add" to also place them in this class/)
      expect(warning.message).toMatch(/"replace" to move them out of their other class/)
    })

    it('moves her when told to', async () => {
      const db = fakeDb(baseDocs([placed()]))
      await run(db, [ROW], { dryRun: false, placedPolicy: 'move' })
      const written = db.puts.find(doc => doc._id === 'kid1')
      const classId = written.items[0].inputs.find(input => input.name === 'classId').value
      expect(classId).toEqual(['old-class', 'class-1'])
    })

    it('"check" lists them and writes nothing, even on an apply', async () => {
      const db = fakeDb(baseDocs([placed()]))
      const result = await run(db, [ROW], { dryRun: false, placedPolicy: 'check' })
      expect(result.checkedOnly).toBe(true)
      expect(result.applied).toBe(false)
      expect(db.puts).toEqual([])
    })

    it('"newyear" makes her enrolment EXACTLY the file, dropping the class it did not list', async () => {
      const db = fakeDb(baseDocs([placed()]))
      const result = await run(db, [ROW], { dryRun: false, placedPolicy: 'newyear' })
      const written = db.puts.find(doc => doc._id === 'kid1')
      const classId = written.items[0].inputs.find(input => input.name === 'classId').value
      expect(classId).toBe('class-1')                 // old-class dropped, not [old-class, class-1]
      expect(result.unenrolled).toBe(1)
      expect(result.report.warnings.some(w => w.code === 'NEWYEAR_ENROLMENTS_DROPPED')).toBe(true)
    })

    // rc-4 retest 2026-11-23 #67: a child moved to another grade or school kept her old class, because "keep"
    // leaves any held class alone and "move" only adds. Owner ruling: "replace" puts each child this file
    // places into exactly the file's classes, and every removal is listed on the preview before Apply.
    describe('"replace" -- the file\'s classes, explicitly', () => {
      it('lists each move (class left, class joined) on the dry run and writes nothing', async () => {
        // Two classes can share a name across schools, so each side carries its school code too.
        const oldClass = { _id: 'old-class', rosterClass: true, schoolCode: 'S9', items: [] }
        const db = fakeDb(baseDocs([placed(), oldClass]))
        const result = await run(db, [ROW], { placedPolicy: 'replace' })
        expect(db.puts).toEqual([])
        expect(result.wouldEnroll).toBe(1)
        expect(result.wouldUnenroll).toBe(1)
        expect(result.moves).toEqual([expect.objectContaining({
          studentId: 'kid1',
          leaves: [expect.objectContaining({ classId: 'old-class', schoolCode: 'S9' })],
          joins: [expect.objectContaining({ classId: 'class-1', className: result.sets[0].className, schoolCode: 'S1' })]
        })])
      })

      it('on apply takes her out of the old class and into the file\'s class', async () => {
        const db = fakeDb(baseDocs([placed()]))
        const result = await run(db, [ROW], { dryRun: false, placedPolicy: 'replace' })
        const written = db.puts.find(doc => doc._id === 'kid1')
        expect(written.items[0].inputs.find(input => input.name === 'classId').value).toBe('class-1')
        expect(result.unenrolled).toBe(1)
      })

      it('leaves a child this file does not place exactly as she is', async () => {
        const elsewhere = core({ id: 'kid2', school: 'S1', grade: '3', section: 'A', classId: 'old-class' })
        const db = fakeDb(baseDocs([placed(), elsewhere]))
        const result = await run(db, [ROW], { dryRun: false, placedPolicy: 'replace' })
        expect(db.puts.find(doc => doc._id === 'kid2')).toBeUndefined()
        expect(result.moves.map(move => move.studentId)).toEqual(['kid1'])
      })

      it('lists nobody when she is already in exactly the file\'s class', async () => {
        const already = core({ id: 'kid1', school: 'S1', grade: '2', section: 'A', classId: 'class-1' })
        const result = await run(fakeDb(baseDocs([already])), [ROW], { placedPolicy: 'replace' })
        expect(result.moves).toEqual([])
        expect(result.wouldEnroll).toBe(0)
      })
    })

    it('"newyear" leaves a re-asserted enrolment alone -- no write, no spurious removal', async () => {
      // She is already in exactly the class this file assigns, so newyear must be a no-op for her.
      const already = core({ id: 'kid1', school: 'S1', grade: '2', section: 'A', classId: 'class-1' })
      const db = fakeDb(baseDocs([already]))
      const result = await run(db, [ROW], { dryRun: false, placedPolicy: 'newyear' })
      expect(db.puts.find(doc => doc._id === 'kid1')).toBeUndefined()
      expect(result.unenrolled).toBe(0)
    })

    it('"newyear" re-applied with nothing left to write is still APPLIED, so the New Year archive and lock run', async () => {
      // Found on the rig 2026-11-03: Keep first, then Archive on the same file wrote nothing and archived
      // nothing -- the route archives and locks only on `applied`, and a no-op run returned applied:false.
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
      await run(db, [ROW], { dryRun: false, placedPolicy: 'newyear' })
      const again = await run(db, [ROW], { dryRun: false, placedPolicy: 'newyear' })
      expect(again.written).toBe(0)
      expect(again.applied).toBe(true)
    })

    it('a plain re-import with nothing to write stays not-applied (only New Year has work beyond the file)', async () => {
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
      await run(db, [ROW], { dryRun: false })
      const again = await run(db, [ROW], { dryRun: false })
      expect(again.applied).toBe(false)
    })
  })

  describe('audit and provenance', () => {
    it('writes a roster-run recording every class AND enrolment it touched, honestly (D3)', async () => {
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
      const result = await run(db, [ROW], { dryRun: false })
      const runs = db.puts.filter(doc => doc.type === 'roster-run')
      // Two passes: a `started` record before any write (so a mid-write crash is traceable), then the
      // completed record with what actually happened.
      expect(runs[0].status).toBe('started')
      const done = runs[runs.length - 1]
      expect(done._id).toBe(`roster-run:${result.importRunId}`)
      expect(done.status).toBe('completed')
      expect(done.entity).toBe('classes')
      expect(done.year).toBe('2026')
      // The ladder rung is audited too -- it is a document this run wrote, and a rollback has to know.
      const classTouches = done.touched.filter(t => t.stage === 'class')
      expect(classTouches).toHaveLength(2)
      expect(classTouches[0]).toEqual({
        _id: 'class-1', action: 'created', stage: 'class', rosterClassKey: result.sets[0].key
      })
      expect(classTouches[1]._id).toBe('class-2')
      // The enrolment write -- which mutates a student core -- is recorded, the D3 gap.
      expect(done.touched.some(t => t.stage === 'enrollment' && t._id === 'kid1')).toBe(true)
      expect(done.counts).toEqual({
        classesWritten: 2, classesFailed: 0, enrolled: 1, unenrolled: 0, enrolmentsFailed: 0
      })
    })

    it('records a partly-failed run as partial, not as clean success (D3)', async () => {
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
      const realPut = db.put.bind(db)
      db.put = async doc => {
        if (doc.rosterClass) throw new Error('couch said no')
        return realPut(doc)
      }
      await run(db, [ROW], { dryRun: false })
      const done = db.puts.filter(doc => doc.type === 'roster-run').pop()
      expect(done.status).toBe('partial')
      expect(done.counts.classesFailed).toBeGreaterThan(0)
      expect(done.counts.classesWritten).toBe(0)
      expect(done.failures.some(f => f.stage === 'class')).toBe(true)
    })

    it('marks the class roster-owned and attributes it to the service account', async () => {
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
      await run(db, [ROW], { dryRun: false })
      const klass = db.puts.find(doc => doc.rosterClass)
      expect(klass.rosterOwned).toBe(true)
      expect(klass.createdBy).toBe('roster-import-service-account')
      expect(klass.location).toEqual({ District: 'd1', School: 'S1' })
      expect(klass.stream).toBe('A')
      expect(klass.groupNodeId).toBe('grade2-awali')
      expect(klass.schoolYear).toBe('2026')
    })

    it('writes the classes BEFORE the enrollments', async () => {
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
      await run(db, [ROW], { dryRun: false })
      const order = db.puts.map(doc => doc.rosterClass ? 'class' : (doc.type === 'roster-run' ? 'run' : 'student'))
      // `run` (started) before every write, then the classes, then the enrolment, then `run` (completed).
      expect(order).toEqual(['run', 'class', 'class', 'student', 'run'])
    })

    it('does not enroll into a class whose write failed', async () => {
      const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
      const realPut = db.put.bind(db)
      db.put = async doc => {
        if (doc.rosterClass) throw new Error('couch said no')
        return realPut(doc)
      }
      const result = await run(db, [ROW], { dryRun: false })
      expect(result.failures.some(failure => failure.stage === 'class')).toBe(true)
      expect(db.puts.find(doc => doc._id === 'kid1')).toBeUndefined()
      expect(result.enrolled).toBe(0)
    })
  })

  it('reports every row exactly once, however they fold', async () => {
    // finalize() throws when they do not reconcile, so this is really asserting the fold cannot lose a row.
    const db = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))
    const result = await run(db, [
      ROW,
      { ...ROW, teacher: '123456' },
      { ...ROW, group: '1 Herufi' },
      { ...ROW, school: 'S2' },
      { ...ROW, group: 'Trigonometry' }
    ])
    const { created, updated, unchanged, skipped, errors } = result.report
    expect(created + updated + unchanged + skipped + errors.length).toBe(5)
  })

  describe('the promotion ladder', () => {
    const withKid = () => fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })]))

    it('leaves every synthesised rung EMPTY -- children go only where the row said', async () => {
      const db = withKid()
      await run(db, [ROW], { dryRun: false })
      const written = db.puts.filter(doc => doc.rosterClass)
      expect(written).toHaveLength(2)
      const named = written.find(doc => doc.groupNodeId === 'grade2-awali')
      const rung = written.find(doc => doc.groupNodeId !== 'grade2-awali')
      const kid = db.puts.find(doc => doc.rosterStudentCore)
      const enrolled = kid.items[0].inputs.find(input => input.name === 'classId').value
      expect(enrolled).toBe(named._id)
      expect(String(enrolled)).not.toContain(rung._id)
    })

    it('gives a rung the SAME teachers, or promotion moves a child out of her teacher\'s reach', async () => {
      const db = withKid()
      await run(db, [ROW], { dryRun: false })
      const written = db.puts.filter(doc => doc.rosterClass)
      expect(written[1].teacherProfileIds).toEqual(written[0].teacherProfileIds)
      expect(written[1].accessUserIds).toEqual(written[0].accessUserIds)
    })

    it('does not count a rung as a row -- the report reconciles against the file', async () => {
      const result = await run(withKid(), [ROW], { dryRun: false })
      expect(result.report.created).toBe(1)
      expect(result.sets).toHaveLength(1)
      expect(result.ladderClasses).toBe(1)
    })

    it('is idempotent: a second run adds no further rungs', async () => {
      const db = withKid()
      await run(db, [ROW], { dryRun: false })
      const first = db.puts.filter(doc => doc.rosterClass).length
      const db2 = fakeDb(baseDocs([core({ id: 'kid1', school: 'S1', grade: '2', section: 'A' })])
        .concat(db.puts.filter(doc => doc.rosterClass)))
      await run(db2, [ROW], { dryRun: false })
      expect(db2.puts.filter(doc => doc.rosterClass)).toHaveLength(0)
      expect(first).toBe(2)
    })

    it('can be turned off', async () => {
      const result = await run(withKid(), [ROW], { dryRun: false, createGroupLadder: false })
      expect(result.ladderClasses).toBe(0)
    })

    // `*` already means ONE class carrying every curriculum of the grade. Synthesising siblings beside it
    // would contradict the choice the row made.
    it('is skipped for an all-groups row', async () => {
      const result = await run(withKid(), [{ ...ROW, group: '*' }], { dryRun: false })
      expect(result.ladderClasses).toBe(0)
    })
  })
})

/**
 * The promotion ladder: the file names only the starting group, so the other groups of the grade must be
 * created alongside it or promotion fails against a class that does not exist.
 */

/**
 * Two starting groups on one stream: children divide between them via `rosterStartingGroup`, not both.
 * The closing regression guard matters most: with no child naming a starting group, behaviour is unchanged.
 */
describe('two starting groups on one stream', () => {
  // Two GROUPS -- not two subjects of one group -- declaring the same exclusive set at the same order:
  // two entry points into one ladder, neither ahead of the other.
  const SPLIT_CURRICULUM = () => ({
    locationsLevels: ['Grade', 'Group', 'Subject'],
    locations: {
      grade2: {
        id: 'grade2',
        label: 'Grade 2',
        children: {
          'grade2-silabi': {
            id: 'grade2-silabi',
            label: 'Awali Silabi',
            order: 10,
            intake: true,
            exclusiveSet: 'levels',
            children: { a: { id: 'a', label: 'Awali Silabi', formId: 'form-silabi', children: {} } }
          },
          'grade2-maneno': {
            id: 'grade2-maneno',
            label: 'Awali Maneno',
            order: 10,
            intake: true,
            exclusiveSet: 'levels',
            children: { b: { id: 'b', label: 'Awali Maneno', formId: 'form-maneno', children: {} } }
          },
          'grade2-herufi': {
            id: 'grade2-herufi',
            label: '1 Herufi',
            order: 20,
            exclusiveSet: 'levels',
            children: { c: { id: 'c', label: '1 Herufi', formId: 'form-h1', children: {} } }
          }
        }
      }
    }
  })

  /** A child who names where she starts. Pass `null` to OMIT it -- `undefined` would read as a value. */
  const kid = (id, startingGroup) => {
    const doc = core({ id, school: 'S1', grade: '2', section: 'A' })
    if (startingGroup !== null) doc.rosterStartingGroup = startingGroup
    return doc
  }

  const SILABI_ROW = { school: 'S1', teacher: '280885', grade: 'Grade 2', stream: 'A', group: 'grade2-silabi' }
  const MANENO_ROW = { school: 'S1', teacher: '123456', grade: 'Grade 2', stream: 'A', group: 'grade2-maneno' }

  let localIds = 0
  const runSplit = (db, rows, options = {}) => importClasses(db, { userTrust: ANYONE,
    rows,
    options: Object.assign({ dryRun: false, year: '2026' }, options),
    locationList: LOCATIONS(),
    curriculumList: SPLIT_CURRICULUM(),
    groupId: 'g1',
    actor: { username: 'importer' },
    now: 1700000000000,
    newId: () => `class-${++localIds}`
  })
  beforeEach(() => { localIds = 0 })

  /** The `classId` written onto a core, always as an array. */
  const enrolledIn = (db, studentId) => {
    const doc = db.puts.filter(d => d._id === studentId).pop()
    const input = doc.items[0].inputs.find(i => i.name === 'classId')
    return Array.isArray(input.value) ? input.value : [input.value].filter(Boolean)
  }

  it('sends each child to her own starting group and to no other', async () => {
    const db = fakeDb(baseDocs([kid('kid1', 'grade2-silabi'), kid('kid2', 'grade2-maneno')]))

    const result = await runSplit(db, [SILABI_ROW, MANENO_ROW])

    // Three documents, not two: the ladder also synthesises `1 Herufi` as an empty destination, which is
    // the pre-existing behaviour and not what this test is about.
    const classes = db.puts.filter(doc => doc.rosterClass)
    expect(classes.length).toBe(3)
    const silabi = classes.find(doc => doc.groupNodeId === 'grade2-silabi')
    const maneno = classes.find(doc => doc.groupNodeId === 'grade2-maneno')

    // The whole point: one class each, not both in both.
    expect(enrolledIn(db, 'kid1')).toEqual([silabi._id])
    expect(enrolledIn(db, 'kid2')).toEqual([maneno._id])
    expect(result.report.errors).toEqual([])
  })

  it('gives each class its own teacher and its own children in the dry run', async () => {
    const db = fakeDb(baseDocs([kid('kid1', 'grade2-silabi'), kid('kid2', 'grade2-maneno')]))

    const result = await runSplit(db, [SILABI_ROW, MANENO_ROW], { dryRun: true })

    const silabi = result.sets.find(set => set.groupNodeId === 'grade2-silabi')
    const maneno = result.sets.find(set => set.groupNodeId === 'grade2-maneno')
    expect(silabi.children).toBe(1)
    expect(maneno.children).toBe(1)
    expect(silabi.teachers).toEqual(['280885'])
    expect(maneno.teachers).toEqual(['123456'])
    // Named so the screen can explain why one stream's two classes hold different children.
    expect(silabi.exclusiveAlternatives).toEqual(['grade2-maneno'])
  })

  it('REFUSES when a child on a split stream names no starting group', async () => {
    const db = fakeDb(baseDocs([kid('kid1', 'grade2-silabi'), kid('undecided', null)]))

    const result = await runSplit(db, [SILABI_ROW, MANENO_ROW], { dryRun: true })

    const finding = result.report.unsafe.find(u => u.code === 'EXCLUSIVE_SET_NEEDS_STARTING_GROUP')
    expect(finding).toBeTruthy()
    expect(finding.message).toMatch(/enrolled in ALL of/)
  })

  it('lets an operator through with allowUnsafe, having been told', async () => {
    const db = fakeDb(baseDocs([kid('kid1', 'grade2-silabi'), kid('undecided', null)]))

    const result = await runSplit(db, [SILABI_ROW, MANENO_ROW], { allowUnsafe: true })

    expect(result.report.unsafe.some(u => u.code === 'EXCLUSIVE_SET_NEEDS_STARTING_GROUP')).toBe(true)
    expect(result.applied).toBe(true)
  })

  it('REFUSES when a child names a starting group no row of the file offers', async () => {
    // She names a real group nobody teaches on her stream in this file. Nothing else would notice: she
    // matches on school, grade and stream, and simply falls out of every set.
    const db = fakeDb(baseDocs([kid('kid1', 'grade2-silabi'), kid('stranded', 'grade2-herufi')]))

    const result = await runSplit(db, [SILABI_ROW, MANENO_ROW], { dryRun: true })

    const finding = result.report.unsafe.find(u => u.code === 'CHILD_STARTING_GROUP_NOT_IN_FILE')
    expect(finding).toBeTruthy()
    expect(finding.message).toMatch(/grade2-herufi/)
  })

  it('still reports a stranded child when the named group exists only as a LADDER RUNG', async () => {
    // A rung is a DESTINATION, somewhere she may later be promoted to. She cannot START there, so the
    // rung existing must not quietly satisfy her declared start.
    const db = fakeDb(baseDocs([kid('kid1', 'grade2-silabi'), kid('stranded', 'grade2-herufi')]))

    const result = await runSplit(db, [SILABI_ROW], { dryRun: true, createGroupLadder: true })

    expect(result.report.unsafe.some(u => u.code === 'CHILD_STARTING_GROUP_NOT_IN_FILE')).toBe(true)
  })

  it('IGNORES the starting group on an all-groups row', async () => {
    // `*` is ONE class carrying every curriculum, so there are no alternatives to choose between. Matching
    // a declared start against the synthetic `grade2:all` id would exclude every child and empty the class.
    const db = fakeDb(baseDocs([kid('kid1', 'grade2-silabi'), kid('kid2', 'grade2-maneno')]))

    const result = await runSplit(db, [{ ...SILABI_ROW, group: '*' }])

    const classes = db.puts.filter(doc => doc.rosterClass)
    expect(classes.length).toBe(1)
    expect(enrolledIn(db, 'kid1')).toEqual([classes[0]._id])
    expect(enrolledIn(db, 'kid2')).toEqual([classes[0]._id])
    expect(result.report.unsafe.filter(u => u.code === 'CHILD_STARTING_GROUP_NOT_IN_FILE')).toEqual([])
  })

  it('is inert on a stream offering only ONE group, however a child is marked', async () => {
    const db = fakeDb(baseDocs([kid('kid1', 'grade2-silabi'), kid('plain', null)]))

    await runSplit(db, [SILABI_ROW])

    const klass = db.puts.filter(doc => doc.rosterClass)[0]
    // Both arrive: one because she named it, one because naming nothing still means every group offered.
    expect(enrolledIn(db, 'kid1')).toEqual([klass._id])
    expect(enrolledIn(db, 'plain')).toEqual([klass._id])
  })

  // THE REGRESSION GUARD. A deployment that has never heard of a starting group must be untouched.
  it('with NO child naming a starting group, enrols every child in every group of her stream', async () => {
    const db = fakeDb(baseDocs([kid('kid1', null), kid('kid2', null)]))

    await runSplit(db, [SILABI_ROW, MANENO_ROW], { allowUnsafe: true })

    // Both named groups, and only those: the synthesised rung stays empty as it always has.
    const named = db.puts.filter(doc => doc.rosterClass &&
      ['grade2-silabi', 'grade2-maneno'].includes(doc.groupNodeId))
    expect(named.length).toBe(2)
    const ids = named.map(doc => doc._id).sort()
    expect(enrolledIn(db, 'kid1').sort()).toEqual(ids)
    expect(enrolledIn(db, 'kid2').sort()).toEqual(ids)
  })
})

describe('active / inactive', () => {
  const ROW = { school: 'S1', teacher: '280885', grade: 'Grade 2', stream: 'A', group: 'Awali' }
  const CHILD = () => core({ id: 'kid-1', school: 'S1', grade: '2', section: 'A' })
  const klass = db => [...db.store.values()].find(doc => doc.rosterClassKey)
  const child = db => db.store.get('kid-1')

  it('archives a new class the file already says is inactive', async () => {
    const db = fakeDb(baseDocs([CHILD()]))

    await run(db, [Object.assign({}, ROW, { status: 'tobedeleted' })], { dryRun: false })

    expect(klass(db).archive).toBe(true)
  })

  // THE ONE THAT MATTERS: archiving must not quietly move children into a class no screen renders.
  it('enrols NOBODY into an archived class, and says so', async () => {
    const db = fakeDb(baseDocs([CHILD()]))

    const result = await run(db, [Object.assign({}, ROW, { status: 'inactive' })], { dryRun: false })

    expect(child(db).items[0].inputs.find(i => i.name === 'classId').value).toBe('')
    expect(result.report.warnings.some(w => w.code === 'CLASS_ARCHIVED_NOT_ENROLLED')).toBe(true)
  })

  it('leaves a child already enrolled where she is -- a status column does not move anyone', async () => {
    const db = fakeDb(baseDocs([CHILD()]))
    await run(db, [ROW], { dryRun: false })
    const enrolled = child(db).items[0].inputs.find(i => i.name === 'classId').value
    expect(enrolled).not.toBe('')

    await run(db, [Object.assign({}, ROW, { status: 'inactive' })], { dryRun: false })

    expect(child(db).items[0].inputs.find(i => i.name === 'classId').value).toBe(enrolled)
    expect(klass(db).archive).toBe(true)
  })

  it('archives an existing class and shows the flip in the diff', async () => {
    const db = fakeDb(baseDocs([CHILD()]))
    await run(db, [ROW], { dryRun: false })

    const result = await run(db, [Object.assign({}, ROW, { status: 'inactive' })], { dryRun: false })

    expect(result.report.diffs[0].changes).toEqual(
      expect.arrayContaining([{ field: 'status', from: 'active', to: 'tobedeleted' }]))
  })

  it('un-archives, and enrols again once it is active', async () => {
    const db = fakeDb(baseDocs([CHILD()]))
    await run(db, [Object.assign({}, ROW, { status: 'inactive' })], { dryRun: false })

    await run(db, [Object.assign({}, ROW, { status: 'active' })], { dryRun: false })

    expect('archive' in klass(db)).toBe(false)
    expect(child(db).items[0].inputs.find(i => i.name === 'classId').value).not.toBe('')
  })

  it('leaves an archived class archived when the file has no status column', async () => {
    const db = fakeDb(baseDocs([CHILD()]))
    await run(db, [Object.assign({}, ROW, { status: 'inactive' })], { dryRun: false })

    await run(db, [ROW], { dryRun: false })

    expect(klass(db).archive).toBe(true)
  })

  it('REFUSES when two rows of one class disagree about its status', async () => {
    const db = fakeDb(baseDocs([CHILD()]))
    const rows = [
      Object.assign({}, ROW, { status: 'active' }),
      Object.assign({}, ROW, { teacher: '123456', status: 'inactive' })
    ]

    const result = await run(db, rows)

    expect(result.report.errors.some(e => e.code === 'STATUS_CONFLICT')).toBe(true)
  })

  it('refuses an unknown status token rather than reading it as active', async () => {
    const result = await run(fakeDb(baseDocs([CHILD()])), [Object.assign({}, ROW, { status: 'Closed' })])

    expect(result.report.errors.some(e => e.code === 'STATUS_UNRECOGNISED')).toBe(true)
  })
})

/**
 * What archiving a class takes away: the counts must appear on the dry run, before Apply.
 * `statusChanges` is separate because the route gates its access reconcile on it.
 */
describe('deactivation blast radius', () => {
  const ROW = { school: 'S1', teacher: '280885', grade: 'Grade 2', stream: 'A', group: 'Awali' }
  const CHILD = id => core({ id, school: 'S1', grade: '2', section: 'A' })

  it('counts the teachers and children an archived class would cut off, ON THE DRY RUN', async () => {
    const db = fakeDb(baseDocs([CHILD('kid-1'), CHILD('kid-2')]))
    await run(db, [ROW], { dryRun: false })

    const preview = await run(db, [Object.assign({}, ROW, { status: 'inactive' })], { dryRun: true })

    expect(preview.deactivation).toMatchObject({ classes: 1, teachers: 1, students: 2 })
    expect(preview.deactivation.note).toMatch(/stop receiving 2 child/)
    // A dry run must not have changed anything to produce that number.
    expect([...db.store.values()].some(doc => doc.rosterClassKey && doc.archive)).toBe(false)
  })

  it('counts children by their CURRENT enrolment, not by the file being imported', async () => {
    // The rows of a class being archived say nothing about who is in it -- it is precisely the class this
    // file is not enrolling anyone into. Counting from the rows would report zero every time.
    const db = fakeDb(baseDocs([CHILD('kid-1')]))
    await run(db, [ROW], { dryRun: false })

    const preview = await run(db, [Object.assign({}, ROW, { status: 'inactive' })], { dryRun: true })

    expect(preview.deactivation.students).toBe(1)
  })

  it('reports nothing to lose when no class is being archived', async () => {
    const db = fakeDb(baseDocs([CHILD('kid-1')]))
    const result = await run(db, [ROW], { dryRun: true })
    expect(result.deactivation).toMatchObject({ classes: 0, teachers: 0, students: 0 })
    expect(result.deactivation.note).toBeUndefined()
    expect(result.statusChanges.total).toBe(0)
  })

  it('counts a status flip in BOTH directions, so a restore triggers the reconcile too', async () => {
    const db = fakeDb(baseDocs([CHILD('kid-1')]))
    await run(db, [ROW], { dryRun: false })

    const archived = await run(db, [Object.assign({}, ROW, { status: 'inactive' })], { dryRun: false })
    expect(archived.statusChanges).toMatchObject({ archived: 1, restored: 0, total: 1 })

    const restored = await run(db, [Object.assign({}, ROW, { status: 'active' })], { dryRun: false })
    // A restore writes no flag to spot it by, which is exactly why it is counted rather than derived.
    expect(restored.statusChanges).toMatchObject({ archived: 0, restored: 1, total: 1 })
    expect(restored.deactivation.classes).toBe(0)
  })

  it('counts a class CREATED already archived -- the file describes it and says it is over', async () => {
    const db = fakeDb(baseDocs([CHILD('kid-1')]))
    const result = await run(db, [Object.assign({}, ROW, { status: 'inactive' })], { dryRun: false })
    expect(result.statusChanges.total).toBe(1)
    // Nobody was enrolled, so nobody is cut off -- the count is what is LOST, not what is archived.
    expect(result.deactivation).toMatchObject({ classes: 1, students: 0 })
  })

  it('counts a class archived by `archived` alone the same as one with both flags (`archive` is to be dropped)', async () => {
    const countFor = async flags => {
      const db = fakeDb(baseDocs([CHILD('kid-1')]))
      await run(db, [ROW], { dryRun: false })
      for (const doc of db.store.values()) if (doc.rosterClassKey) { delete doc.archive; delete doc.archived; Object.assign(doc, flags) }
      return (await run(db, [Object.assign({}, ROW, { teacher: '123456' })], { dryRun: true })).deactivation
    }
    const both = await countFor({ archive: true, archived: true })
    expect(both.classes).toBeGreaterThan(0)
    const pick = d => ({ classes: d.classes, teachers: d.teachers, students: d.students })
    expect(pick(await countFor({ archived: true }))).toEqual(pick(both))
  })

  it('a re-run that changes nothing reports no status change -- the reconcile must not fire on every import', async () => {
    const db = fakeDb(baseDocs([CHILD('kid-1')]))
    await run(db, [ROW], { dryRun: false })
    const again = await run(db, [ROW], { dryRun: false })
    expect(again.statusChanges.total).toBe(0)
  })
})
