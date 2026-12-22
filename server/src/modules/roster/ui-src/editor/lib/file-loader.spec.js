/**
 * The mapping screen's field lists, tested against the REAL `file-loader.js`.
 *
 * The file is an ES module bundled by webpack, and the server's jest transforms only `.ts`, so it is read as
 * text: the `xlsx` import is dropped (only `parseFile` uses it) and the `export` keywords are stripped. A
 * syntax this loader does not handle fails every test here, loudly, rather than testing a copy.
 *
 * What these pin: the screen offers WHATEVER the group's forms declare -- a deployment's own inputs, on the
 * student forms and the teacher profile, with no list in code to keep in step -- plus the Starting group row,
 * which is stored on the record rather than in any form and so must be offered by the screen itself.
 */
const fs = require('fs')
const path = require('path')

const source = fs.readFileSync(path.join(__dirname, 'file-loader.js'), 'utf8')
  .replace(/^import \* as XLSX from 'xlsx'\s*$/m, '')
  .replace(/^export (?=(async )?function |const )/gm, '')
const {
  studentFieldsFor, teacherFieldsFor, guessStudentMapping, toStudentRows,
  guessTeacherMapping, guessClassMapping, CLASS_FIELDS, toCanonicalRows, teacherImportOptions, guessMapping
  // eslint-disable-next-line no-new-func
} = new Function(`${source}\nreturn { studentFieldsFor, teacherFieldsFor, guessStudentMapping, toStudentRows, guessTeacherMapping, guessClassMapping, CLASS_FIELDS, toCanonicalRows, teacherImportOptions, guessMapping }`)()

const keys = fields => fields.map(field => field.key)
const field = (fields, key) => fields.find(candidate => candidate.key === key)

describe('studentFieldsFor -- the forms decide what is offered', () => {
  it('offers every input on the identity form, including ones no code knows', () => {
    const fields = studentFieldsFor(['student_name', 'dob', 'mother_tongue'])
    expect(keys(fields)).toEqual(expect.arrayContaining(['student_name', 'dob', 'mother_tongue']))
    // An unknown name is shown as itself, never hidden.
    expect(field(fields, 'mother_tongue')).toMatchObject({ label: 'mother_tongue', fromForm: true })
  })

  it('follows the form: a different form offers a different list', () => {
    expect(keys(studentFieldsFor(['dob']))).toContain('dob')
    expect(keys(studentFieldsFor(['birthDate']))).not.toContain('dob')
  })

  it('offers a custom input on the contact form, marked as annex', () => {
    expect(field(studentFieldsFor(['student_name'], ['bus_route']), 'bus_route'))
      .toMatchObject({ fromForm: true, annex: true })
  })

  it('offers a name on both forms once, as core -- where the server writes it', () => {
    const fields = studentFieldsFor(['phone'], ['phone'])
    expect(keys(fields).filter(key => key === 'phone')).toHaveLength(1)
    expect(field(fields, 'phone').annex).toBeUndefined()
  })

  it('never offers location or classId, which the importers write themselves', () => {
    const offered = keys(studentFieldsFor(['location', 'classId'], ['location', 'classId']))
    expect(offered).not.toContain('location')
    expect(offered).not.toContain('classId')
  })

  it('requires grade and section when the form has them, since the class import enrols by them', () => {
    const fields = studentFieldsFor(['grade', 'section', 'dob'])
    expect(field(fields, 'grade').required).toBe(true)
    expect(field(fields, 'section').required).toBe(true)
    expect(field(fields, 'dob').required).toBeUndefined()
  })

  it('does not invent grade or section for a form without them', () => {
    const offered = keys(studentFieldsFor(['student_name']))
    expect(offered).not.toContain('grade')
    expect(offered).not.toContain('section')
  })
})

describe('studentFieldsFor -- Starting group', () => {
  it('is always offered, whatever the forms declare', () => {
    // It is stored on the record, not in an input, so no template will ever list it.
    for (const inputs of [[], ['student_name'], ['student_name', 'dob', 'grade', 'section']]) {
      expect(field(studentFieldsFor(inputs), 'startingGroup')).toMatchObject({ label: 'Starting group' })
    }
  })

  it('is optional', () => {
    expect(field(studentFieldsFor(['student_name']), 'startingGroup').required).toBeFalsy()
  })

  it('is offered once even if a form happens to declare an input of that name', () => {
    expect(keys(studentFieldsFor(['startingGroup'], ['startingGroup'])).filter(key => key === 'startingGroup'))
      .toHaveLength(1)
  })

  it('is guessed from the headers SEF files actually carry', () => {
    expect(guessStudentMapping(['Reg/SIS No', 'starting Group']).startingGroup).toBe('starting Group')
    expect(guessStudentMapping(['Starting_Group']).startingGroup).toBe('Starting_Group')
    expect(guessStudentMapping(['Full Name', 'Stream']).startingGroup).toBe('')
  })

  it('is sent as startingGroup from a mapped column, or one value for every row', () => {
    const fields = studentFieldsFor(['student_name'])
    const rows = [{ SIS: '1', grp: 'grade3-awali-silabi' }, { SIS: '2', grp: 'grade3-awali-herufi' }]
    const mapping = { sourcedId: 'SIS', startingGroup: 'grp' }
    expect(toStudentRows(rows, mapping, fields).map(row => row.startingGroup))
      .toEqual(['grade3-awali-silabi', 'grade3-awali-herufi'])
    expect(toStudentRows(rows, mapping, fields, [], { startingGroup: 'grade3-awali-silabi' })
      .map(row => row.startingGroup)).toEqual(['grade3-awali-silabi', 'grade3-awali-silabi'])
  })
})

describe('School name -- optional, checked against the code, offered on all three screens', () => {
  it('is offered, and optional, for students, teachers and classes', () => {
    for (const fields of [studentFieldsFor(['student_name']), teacherFieldsFor(['name']), CLASS_FIELDS]) {
      expect(field(fields, 'schoolName')).toMatchObject({ label: 'School name' })
      expect(field(fields, 'schoolName').required).toBeFalsy()
    }
  })

  it('is guessed from a name column, and does not steal the code column', () => {
    const headers = ['School Code', 'School Name']
    for (const guess of [guessStudentMapping, guessTeacherMapping, guessClassMapping]) {
      expect(guess(headers)).toMatchObject({ school: 'School Code', schoolName: 'School Name' })
    }
  })

  it('is sent as schoolName', () => {
    const rows = [{ SIS: '1', nm: 'Bopwe' }]
    expect(toStudentRows(rows, { sourcedId: 'SIS', schoolName: 'nm' }, studentFieldsFor([]))[0].schoolName).toBe('Bopwe')
  })
})

describe('Status -- changed ONLY when the operator mapped it (owner, 2026-11-02)', () => {
  const fields = studentFieldsFor(['student_name'])
  const rows = [{ SIS: '1', st: 'inactive' }, { SIS: '2', st: '' }]

  it('sends NO status when no Status column is mapped, so an archived record stays archived', () => {
    for (const row of toStudentRows(rows, { sourcedId: 'SIS' }, fields)) expect('status' in row).toBe(false)
  })

  it('sends the cell when a Status column is mapped, and a blank cell as blank (the server reads it as active)', () => {
    expect(toStudentRows(rows, { sourcedId: 'SIS', status: 'st' }, fields).map(row => row.status))
      .toEqual(['inactive', ''])
  })

  it('sends a fixed value for every row when one is chosen', () => {
    expect(toStudentRows(rows, { sourcedId: 'SIS' }, fields, [], { status: 'active' }).map(row => row.status))
      .toEqual(['active', 'active'])
  })

  it('offers an optional Status column on the classes screen too, guessed from a status header', () => {
    expect(field(CLASS_FIELDS, 'status')).toMatchObject({ label: 'Status column' })
    expect(field(CLASS_FIELDS, 'status').required).toBeFalsy()
    expect(guessClassMapping(['School', 'Status']).status).toBe('Status')
  })

  it('a class row follows the same rule: no status unless mapped, the cell when mapped', () => {
    const classRows = [{ sc: 'S1', st: 'tobedeleted' }, { sc: 'S1', st: '' }]
    for (const row of toStudentRows(classRows, { school: 'sc' }, CLASS_FIELDS)) expect('status' in row).toBe(false)
    expect(toStudentRows(classRows, { school: 'sc', status: 'st' }, CLASS_FIELDS).map(row => row.status))
      .toEqual(['tobedeleted', ''])
  })

  it('sends no status for a school row unless a Status column is mapped', () => {
    expect('status' in toCanonicalRows([{ id: 'S1' }], { sourcedId: 'id' }, 'School')[0]).toBe(false)
    expect(toCanonicalRows([{ id: 'S1', st: '' }], { sourcedId: 'id', status: 'st' }, 'School')[0].status).toBe('')
  })
})

describe('toStudentRows -- a custom input travels under its own name', () => {
  it('sends a mapped custom input keyed by the form input, not the file header', () => {
    const fields = studentFieldsFor(['student_name', 'mother_tongue'], ['bus_route'])
    const [out] = toStudentRows([{ Lugha: 'Kiswahili', Basi: 'R7' }],
      { mother_tongue: 'Lugha', bus_route: 'Basi' }, fields)
    expect(out).toMatchObject({ mother_tongue: 'Kiswahili', bus_route: 'R7' })
  })
})

describe('teacherFieldsFor -- the profile form decides what is offered', () => {
  it('offers every input on the profile form, including ones no code knows', () => {
    const fields = teacherFieldsFor(['name', 'phone', 'employment_number', 'subject_specialty'])
    expect(keys(fields)).toEqual(expect.arrayContaining(['employment_number', 'subject_specialty']))
    expect(field(fields, 'employment_number')).toMatchObject({ label: 'employment_number', fromForm: true })
  })

  it('never offers location, which the importer sets from the school code', () => {
    expect(keys(teacherFieldsFor(['name', 'location']))).not.toContain('location')
  })

  it('offers a structural field once even when the form also declares it', () => {
    expect(keys(teacherFieldsFor(['name', 'username'], { requireLogin: true })).filter(key => key === 'username'))
      .toHaveLength(1)
  })
})

describe('the school list is never a column to map', () => {
  it('teacherFieldsFor never offers assigned_schools or its rows -- the import writes it from the schools', () => {
    const offered = keys(teacherFieldsFor(['first_name', 'assigned_schools', 'assigned_schools.0', 'assigned_schools.0.school']))
    expect(offered).toContain('first_name')
    expect(offered.filter(key => key.startsWith('assigned_schools'))).toEqual([])
  })
})

describe('teacherImportOptions -- what the Teachers tab sends', () => {
  it('defaults: no logins, trusted, group-default Sync, schools replaced', () => {
    expect(teacherImportOptions({ createAccounts: false, trustState: 'trusted' }))
      .toEqual({ accountMode: 'none', trustState: 'trusted', syncMode: 'default', addLocations: false })
  })

  it('create mode: logins from the file, always trusted, and it carries the Sync choice', () => {
    expect(teacherImportOptions({ createAccounts: true, trustState: 'unconfirmed', syncMode: 'location', addLocations: true }))
      .toEqual({
        accountMode: 'create', usernameSource: 'file', passwordFrom: 'password', trustState: 'trusted',
        syncMode: 'location', addLocations: true
      })
  })
})

describe('guessMapping -- the parent column follows the group\'s levels', () => {
  it('maps "<parent level> Code" as the parent, and "<level> Code" as the id', () => {
    const guess = guessMapping(['Region Code', 'District Name', 'District Code'], { level: 'district', parentLevel: 'region' })
    expect(guess).toMatchObject({ sourcedId: 'District Code', name: 'District Name', parentSourcedId: 'Region Code' })
  })

  it('matches level names in any case and with an id suffix', () => {
    const guess = guessMapping(['School ID', 'School Name', 'SHEHIA_ID'], { level: 'school', parentLevel: 'Shehia' })
    expect(guess).toMatchObject({ sourcedId: 'School ID', parentSourcedId: 'SHEHIA_ID' })
  })

  it('still takes a column named parent first', () => {
    const guess = guessMapping(['Code', 'Name', 'Parent Code', 'District Code'], { level: 'shehia', parentLevel: 'district' })
    expect(guess.parentSourcedId).toBe('Parent Code')
  })

  it('guesses no parent at the top level', () => {
    const guess = guessMapping(['Region Code', 'Region Name'], { level: 'region', parentLevel: '' })
    expect(guess).toMatchObject({ sourcedId: 'Region Code', name: 'Region Name' })
    expect(guess.parentSourcedId).toBeUndefined()
  })

  it('never maps one column as both id and parent', () => {
    const guess = guessMapping(['District Code', 'Name'], { level: 'school', parentLevel: 'district' })
    expect(guess.parentSourcedId).toBe('District Code')
    expect(guess.sourcedId).not.toBe('District Code')
  })
})
