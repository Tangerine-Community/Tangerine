import * as XLSX from 'xlsx'

/**
 * Parsing and mapping, in the browser.
 *
 * The file never leaves the browser until the user presses a button, and what gets sent is canonical
 * rows -- not the file. That is what makes the API reusable by a headless importer.
 *
 * The one non-obvious job here is keeping the ORIGINAL FILE LINE with every row. The server reports
 * problems against `sourceLine`, because `rowIndex` (position in the array we send) is not where a
 * human should look: we skip the header and drop blank rows, so the two numbers diverge immediately.
 */

/**
 * A text file (CSV) is decoded as UTF-8 here, with or without a byte-order mark: SheetJS reads a CSV with no
 * BOM as cp1252, so "Ng’ombe" was stored as "NgâOMBE" (rc-4 retest 2026-11-23 #66). A workbook (zip or OLE),
 * a UTF-16 text file, or bytes that are not valid UTF-8 (a legacy cp1252 export) go to SheetJS unchanged.
 * Returns what `XLSX.read` is given.
 */
function readInput (data) {
  const bytes = new Uint8Array(data)
  const startsWith = (...sig) => sig.every((b, i) => bytes[i] === b)
  const binary = startsWith(0x50, 0x4B) || startsWith(0xD0, 0xCF, 0x11, 0xE0) ||
    startsWith(0xFF, 0xFE) || startsWith(0xFE, 0xFF)
  if (!binary) {
    try {
      // TextDecoder drops a leading UTF-8 BOM by default; `fatal` refuses anything that is not UTF-8.
      return { input: new TextDecoder('utf-8', { fatal: true }).decode(bytes), type: 'string' }
    } catch (notUtf8) { /* legacy encoding: SheetJS's own guess, as before */ }
  }
  return { input: data, type: 'array' }
}

// The quote util/csv-safe puts in front of = + - @ tab CR on export; removed so an exported file reads back unchanged.
const EXPORT_QUOTE = /^'(?=[=+\-@\t\r])/

/** @returns {{sheets: string[], rowsBySheet: Object, headersBySheet: Object}} */
export async function parseFile (file) {
  const data = await file.arrayBuffer()
  const { input, type } = readInput(data)
  const workbook = XLSX.read(input, { type, cellDates: false, raw: false })

  const rowsBySheet = {}
  const headersBySheet = {}

  for (const sheetName of workbook.SheetNames) {
    const sheet = workbook.Sheets[sheetName]
    // A CSV cell starting with `=` is parsed as a formula, and a CSV holds no computed result, so the cell
    // would come out empty. Keep the text, so the server can refuse the row (FORMULA_CELL) and show the value. (An .xlsx formula has a cached value and
    // is left alone.)
    for (const address of Object.keys(sheet)) {
      const cell = sheet[address]
      if (address[0] !== '!' && cell.f !== undefined && cell.v === undefined) {
        sheet[address] = { t: 's', v: `=${cell.f}`, w: `=${cell.f}` }
      }
    }
    // `header: 1` gives us arrays-of-cells, which is the only way to know the true line number of each
    // record. Object mode would silently renumber.
    const matrix = XLSX.utils.sheet_to_json(sheet, {
      header: 1, defval: '', blankrows: true, raw: false
    })
    if (matrix.length === 0) {
      headersBySheet[sheetName] = []
      rowsBySheet[sheetName] = []
      continue
    }

    const headers = (matrix[0] || []).map(cell => String(cell === undefined ? '' : cell).trim())
    const rows = []
    for (let i = 1; i < matrix.length; i++) {
      const cells = matrix[i] || []
      const isBlank = cells.every(cell => String(cell === undefined ? '' : cell).trim() === '')
      if (isBlank) continue

      const record = {}
      headers.forEach((header, column) => {
        if (header === '') return
        record[header] = String(cells[column] === undefined ? '' : cells[column]).trim().replace(EXPORT_QUOTE, '')
      })
      // i is 0-based over a matrix whose row 0 is the header, so the file line is i + 1.
      record._sourceLine = i + 1
      record._sourceSheet = sheetName
      rows.push(record)
    }

    headersBySheet[sheetName] = headers.filter(header => header !== '')
    rowsBySheet[sheetName] = rows
  }

  return { sheets: workbook.SheetNames, rowsBySheet, headersBySheet }
}

/**
 * The canonical `org` fields a Schools file has to supply, per docs/roster/00-CONTRACT.md.
 *
 * `type` is offered as a fixed value per level rather than a column, because ministry files almost
 * never carry it -- one file per level, or one wide file mapped level by level.
 */
export const ORG_FIELDS = [
  { key: 'sourcedId', label: 'Ministry / SIS id', required: true,
    hint: 'The key re-import matches on. A stable code, not a row number.' },
  { key: 'name', label: 'Name', required: true },
  { key: 'parentSourcedId', label: 'Parent ministry / SIS id', required: false,
    hint: 'The id of the level above. Leave unmapped for the top level.' },
  { key: 'identifier', label: 'Additional code', required: false },
  { key: 'status', label: 'Status column', required: false,
    hint: 'Optional. A value of "tobedeleted" deactivates; nothing is ever deleted.' }
]

/**
 * The student fields that are STRUCTURE rather than form inputs, and are therefore always offered.
 *
 * Everything else comes from the group's own forms (`GET /roster/templates` → `inputNames`), and the server
 * accepts exactly those inputs. Offering a fixed list would be wrong on any deployment whose form differs --
 * and they all differ. A screen that offers a field the form does not collect only teaches the
 * operator to map a column into a warning.
 */
export const STUDENT_STRUCTURAL_FIELDS = [
  { key: 'sourcedId', label: 'Ministry / SIS id', required: true,
    hint: 'The only key. Re-import matches on this and never on a name — matching on names is how one ' +
      'child becomes two.' },
  { key: 'school', label: 'School code', required: true,
    hint: 'Resolved against this group’s location list, and used to place the record. Import the schools ' +
      'first — a child stamped with an unknown place cannot be delivered to anyone.' },
  { key: 'status', label: 'Status column',
    hint: 'Optional. Nothing is ever deleted; a closed student is closed, not removed.' },
  // Stored on the record, not in a form input, so it is offered here rather than read from a template.
  { key: 'startingGroup', label: 'Starting group',
    hint: 'Optional. The curriculum group a child starts in, by its id exactly as the curriculum list spells ' +
      'it. Map a column, or give one value for every row. Blank means she joins every group her stream names.' },
  { key: 'schoolName', label: 'School name',
    hint: 'Optional. Checked against the school the code resolves to: a disagreement is a WARNING naming both, ' +
      'and the code still decides where the row goes. It is how a valid-but-wrong code gets caught.' }
]

/** Labels and hints for field names we recognise. An unknown name is shown as itself, never hidden. */
const KNOWN_FIELDS = {
  student_name: { label: 'Name' },
  middle_name: { label: 'Middle name' },
  student_surname: { label: 'Surname' },
  sex: { label: 'Sex' },
  gender: { label: 'Gender' },
  age: { label: 'Age' },
  birthDate: { label: 'Date of birth', hint: 'Used to flag possible duplicates. Never used to match.' },
  student_num: { label: 'Register number',
    hint: 'Checked for duplicates within a school, since schools number their own registers from 1.' },
  grade: { label: 'Grade' },
  section: { label: 'Class / stream' },
  phone: { label: 'Phone' },
  guardian_name: { label: 'Guardian name' },
  guardian_phone: { label: 'Guardian phone' },
  relationship: { label: 'Relationship' },
  location: { label: 'Location', skip: true },
  // Written by the import from each person's schools (school-list.js), never mapped from a column.
  assigned_schools: { label: 'Schools', skip: true },
  classId: { label: 'Class id', skip: true }
}

/** The student inputs the class import reads to enrol a child. Fixed names, on purpose: see `classes.js`. */
const ENROLMENT_INPUTS = ['grade', 'section']

/**
 * The fields to offer for a student file: the structural ones, plus whatever this group's forms declare.
 *
 * `location` and `classId` are skipped: the importer sets the location itself from the school code, and a
 * class is an enrolment rather than a column on a child.
 *
 * ⚠️ **The annex is a storage split, not a screen split.** Contact fields live on `student-annex` because
 * two documents is the only conflict granularity CouchDB offers -- that is a decision about where a value
 * is written, and the operator mapping a ministry file has no reason to care. Offering only the identity
 * form's inputs meant a file's guardian columns had nowhere to go and looked unsupported, while the server
 * has accepted and split them all along. One list here, one row in, two documents out.
 */
export function studentFieldsFor (inputNames = [], annexInputNames = []) {
  const offerable = names => names
    .filter(name => !(KNOWN_FIELDS[name] || {}).skip)
    .filter(name => !STUDENT_STRUCTURAL_FIELDS.some(field => field.key === name))
  const fromCore = offerable(inputNames)
  const core = new Set(fromCore)
  const fromForm = [
    // `grade` and `section` are what the class import enrols by (`classes.js`): no grade is no class, and
    // no stream puts a child of a multi-stream grade in none. So they must be mapped -- or given one value.
    ...fromCore.map(name => Object.assign({ key: name, label: name, fromForm: true }, KNOWN_FIELDS[name],
      ENROLMENT_INPUTS.includes(name) ? { required: true } : {})),
    // A name declared by BOTH forms is offered once, as core: `splitRow` gives the core list priority, so
    // showing it as annex would tell the operator something the server will not do.
    ...offerable(annexInputNames)
      .filter(name => !core.has(name))
      .map(name => Object.assign({ key: name, label: name, fromForm: true, annex: true }, KNOWN_FIELDS[name]))
  ]
  const [id, school, status, startingGroup, schoolName] = STUDENT_STRUCTURAL_FIELDS
  return [id, ...fromForm, school, schoolName, startingGroup, status]
}

/**
 * Turn parsed file rows into canonical student rows. Empty cells are omitted, never sent as blanks.
 *
 * `fixed` supplies a value the file does not carry as a column -- a one-school-per-file export has no
 * school column, a year's intake file has no year. A fixed value wins over a mapped column, because
 * choosing one in the UI replaces the mapping rather than supplementing it.
 */
/** Did the operator map a Status column, or give one value for every row? Only then is a status sent. */
function statusChosen (mapping = {}, fixed = {}) {
  return !!mapping.status || (fixed.status !== undefined && fixed.status !== '')
}

export function toStudentRows (rows, mapping, fields, extraColumns = [], fixed = {}, valueMaps = {}) {
  return rows.map(row => {
    const out = { _sourceLine: row._sourceLine, _sourceSheet: row._sourceSheet }
    for (const field of fields) {
      const literal = fixed[field.key]
      const raw = literal !== undefined && literal !== '' ? String(literal).trim() : pick(row, mapping[field.key])
      // The form's vocabulary, not the file's, for fields that take fixed options. An UNMATCHED value is
      // passed through UNTRANSLATED on purpose: the server refuses it and names it in the report. Dropping
      // it here would turn a refusal the operator can act on into a field that is quietly empty.
      const translations = valueMaps[field.key]
      const mapped = translations && translations[raw] !== undefined && translations[raw] !== ''
        ? translations[raw]
        : raw
      const value = mapped
      if (value !== '') out[field.key] = value
    }
    // STATUS IS CHANGED ONLY WHEN THE OPERATOR CHOSE IT (owner, 2026-11-02) -- a mapped column or a fixed value.
    // Unmapped, nothing is sent and the server leaves every record's archive state alone; defaulting to
    // 'active' here un-archived every archived record on an ordinary re-import. A blank cell in a MAPPED
    // column is still sent, blank: the server reads that as active, which is the operator's ruling.
    if (statusChosen(mapping, fixed) && out.status === undefined) out.status = ''
    // Passed through under the column's own name. If neither student form declares it the dry run says
    // FIELD_NOT_IN_POLICY and nothing is written -- which is the point of showing it.
    for (const column of extraColumns) {
      const value = pick(row, column)
      if (value !== '') out[column] = value
    }
    return out
  })
}

/** The same row builder, for any entity whose fields come from a form. Teachers use it unchanged. */
export const toMappedRows = toStudentRows

/**
 * The structural fields of a teacher file.
 *
 * `username` and `password` are here rather than among the form's inputs because neither is profile data:
 * one is a login name and the other never touches a document at all. They are REQUIRED only when the
 * operator has asked this import to issue logins -- see `teacherFieldsFor`.
 */
export const TEACHER_STRUCTURAL_FIELDS = [
  { key: 'sourcedId', label: 'Ministry / SIS id', required: true,
    hint: 'The only key. Re-import matches on this and never on a name.' },
  { key: 'username', label: 'Username', login: true,
    hint: 'The name she types to sign in. It must come from the file: no rule can work out which of two ' +
      'similarly-named people a login belongs to, and a username cannot be changed afterwards.' },
  { key: 'password', label: 'First password', login: true,
    hint: 'Taken from a column you choose — a phone number, typically. Everyone who has a copy of this ' +
      'file can then sign in as anyone in it until they change it, so treat the file accordingly.' },
  { key: 'school', label: 'School code',
    hint: 'Resolved against this group’s location list and used to place her profile.' },
  { key: 'schoolName', label: 'School name',
    hint: 'Optional. Checked against the school the code resolves to: a disagreement is a WARNING naming both, ' +
      'and the code still decides where the row goes. It is how a valid-but-wrong code gets caught.' },
  { key: 'status', label: 'Status column',
    hint: 'Optional. Nothing is ever deleted.' }
]

/**
 * The fields to offer for a teacher file.
 *
 * `requireLogin` is the "create accounts" choice made visible: with it off, username and password are not
 * offered at all, because this import writes no login and a mapped password column would be a value the
 * operator believes is being used and is not.
 */
export function teacherFieldsFor (inputNames = [], { requireLogin = false } = {}) {
  const structural = TEACHER_STRUCTURAL_FIELDS
    .filter(field => requireLogin || !field.login)
    .map(field => field.login ? Object.assign({}, field, { required: true }) : field)
  const fromForm = inputNames
    .filter(name => !(KNOWN_FIELDS[name] || {}).skip)
    .filter(name => !name.startsWith('assigned_schools.'))
    .filter(name => !TEACHER_STRUCTURAL_FIELDS.some(field => field.key === name))
    .map(name => Object.assign({ key: name, label: name, fromForm: true }, KNOWN_FIELDS[name]))
  const [id, ...rest] = structural
  return [id, ...fromForm, ...rest]
}

/**
 * The options the Teachers tab sends, from its own state, so screen and request can never disagree.
 * Owner, 2026-11-04: logins this import creates are trusted; without logins the operator chooses. Sync and
 * Add locations ride along in both modes (teacher-scope.js on the server decides what they do).
 */
export function teacherImportOptions ({ createAccounts, trustState, syncMode = 'default', addLocations = false }) {
  const sync = { syncMode, addLocations: addLocations === true }
  if (!createAccounts) return Object.assign({ accountMode: 'none', trustState }, sync)
  return Object.assign({ accountMode: 'create', usernameSource: 'file', passwordFrom: 'password', trustState: 'trusted' }, sync)
}

/** Header guesses for a teacher file. A convenience; the operator still confirms every one. */
export function guessTeacherMapping (headers) {
  const lower = headers.map(header => ({ header, text: header.toLowerCase() }))
  const find = (...patterns) => {
    for (const pattern of patterns) {
      const hit = lower.find(candidate => candidate.text.includes(pattern))
      if (hit) return hit.header
    }
    return ''
  }
  return {
    sourcedId: find('sourcedid', 'teacher_id', 'teacherid', 'staff', 'sis', 'check_number', 'payroll'),
    username: find('username', 'user_name', 'login'),
    // NOT guessed from a password column: a password source is a decision, and pre-selecting one would
    // make "the file is now the credential list" something the operator arrived at by pressing next.
    name: find('name', 'teacher'),
    phone: find('phone', 'mobile', 'simu', 'tel'),
    school: find('school_code', 'schoolcode', 'school code', 'emis', 'school'),
    schoolName: find('school_name', 'schoolname', 'school name'),
    status: find('status')
  }
}

/**
 * The fields of an assignment file — the whole of it.
 *
 * ⚠️ **The unit is a SET, not a row.** Several rows describe one shared class: four teachers on
 * `12210517 / Standard II / A / Awali` are one register with four teachers, and many groups on one
 * stream are also repeated rows. There are no delimited multi-value cells, so a refusal always names a
 * line number the operator can find.
 *
 * `year` and `term` are deliberately NOT here. They are not columns — a file states them nowhere — so
 * they are typed once on the screen and stamped on every class of the run. They are also part of a
 * class's identity, which is why the report says so prominently.
 */
export const CLASS_FIELDS = [
  { key: 'school', label: 'School code', required: true,
    hint: 'Resolved against this group’s location list. The class is placed at that school.' },
  { key: 'schoolName', label: 'School name',
    hint: 'Optional. Checked against the school the code resolves to: a disagreement is a WARNING naming both, ' +
      'and the code still decides where the row goes. It is how a valid-but-wrong code gets caught.' },
  { key: 'teacher', label: 'Teacher id', required: true,
    hint: 'The same id the teacher import matched on. Resolved to a stored profile — never created here.' },
  { key: 'grade', label: 'Grade', required: true,
    hint: 'Matched against the curriculum list’s own grades. Match your file’s wording below.' },
  { key: 'stream', label: 'Stream / section', required: true,
    hint: 'The stream this class teaches. Children join it by their own stream, so the two must agree.' },
  { key: 'group', label: 'Curriculum group', required: true,
    hint: 'Which group of the grade — the group decides what the class assesses, and the list decides that.' },
  { key: 'status', label: 'Status column',
    hint: 'Optional. "tobedeleted" archives the class; blank or "active" restores it. Leave unmapped and no ' +
      'class’s archive state changes. Nothing is ever deleted.' }
]

/**
 * Fields matched against the curriculum list rather than taken literally, ONE VALUE AT A TIME.
 *
 * ⚠️ `group` is deliberately NOT here. A group id belongs to one grade (`grade2-awali` vs `grade3-awali`),
 * so a group value can only be matched as a GRADE-AND-GROUP PAIR — see `gradeGroupPairs` on the Classes
 * tab. Matching a bare `Awali` would bind every Grade 3 row to a Grade 2 group, and both resolve.
 */
export const CLASS_LIST_FIELDS = ['grade']

/**
 * The group value meaning "every group of this grade" — ONE class covering all of them.
 *
 * Must match `ALL_GROUPS` in `server/src/modules/roster/services/classes.js`. It is how a deployment whose
 * groups are really subjects says "6B takes all of these from one register": one class carrying several
 * curricula, rather than one class per subject giving the same children several registers.
 */
export const ALL_GROUPS = '*'

/**
 * The prefix of a group choice meaning "let each child's own record decide", followed by the exclusive
 * set's name — `@student:levels`.
 *
 * ⚠️ **Never sent to the server.** A class names exactly one group, and that is right: a class is a
 * register with a teacher. This choice is expanded HERE into one row per group of the named set, all
 * carrying the row's own teacher, so what reaches the API is ordinary rows it already understands. The
 * children then divide themselves by `startingGroup`, which the student import stored on each of them.
 *
 * It exists because the alternative is asking an operator to write the same assignment twice, once per
 * intake group, and to keep the two in step by hand for ever after.
 */
export const SPLIT_BY_STUDENT = '@student:'

/** Header guesses for an assignment file. A convenience; the operator still confirms every one. */
export function guessClassMapping (headers) {
  const lower = headers.map(header => ({ header, text: header.toLowerCase() }))
  const find = (...patterns) => {
    for (const pattern of patterns) {
      const hit = lower.find(candidate => candidate.text.includes(pattern))
      if (hit) return hit.header
    }
    return ''
  }
  return {
    school: find('school reg', 'school_code', 'schoolcode', 'school code', 'emis', 'school'),
    schoolName: find('school_name', 'schoolname', 'school name'),
    teacher: find('emp', 'teacher_no', 'check_number', 'payroll', 'staff', 'teacher'),
    grade: find('grade', 'standard', 'darasa'),
    stream: find('stream', 'section', 'mkondo'),
    group: find('group', 'curriculum', 'subject', 'kikundi'),
    status: find('status')
  }
}

/**
 * Header guesses for a student file. A convenience; the operator still confirms every one.
 *
 * Guesses for every name we recognise, whether or not this group's form declares it — a guess for a field
 * that is not offered is simply never read.
 */
export function guessStudentMapping (headers) {
  const lower = headers.map(header => ({ header, text: header.toLowerCase() }))
  const find = (...patterns) => {
    for (const pattern of patterns) {
      const hit = lower.find(candidate => candidate.text.includes(pattern))
      if (hit) return hit.header
    }
    return ''
  }
  return {
    sourcedId: find('sourcedid', 'student_id', 'studentid', 'sis', 'upi', 'admission', 'unique'),
    student_name: find('first', 'given', 'student_name', 'forename'),
    middle_name: find('middle'),
    student_surname: find('surname', 'last', 'family'),
    sex: find('sex', 'gender'),
    gender: find('gender', 'sex'),
    age: find('age'),
    birthDate: find('birth', 'dob', 'date_of_birth'),
    student_num: find('register', 'roll', 'student_num', 'number'),
    grade: find('grade', 'standard', 'form', 'year'),
    section: find('section', 'stream', 'class'),
    school: find('school_code', 'schoolcode', 'school code', 'emis', 'school'),
    schoolName: find('school_name', 'schoolname', 'school name'),
    startingGroup: find('startinggroup', 'starting_group', 'starting group'),
    guardian_name: find('guardian_name', 'parent_name', 'caregiver'),
    guardian_phone: find('guardian_phone', 'parent_phone'),
    phone: find('phone', 'mobile', 'tel'),
    relationship: find('relationship', 'relation'),
    status: find('status')
  }
}

/**
 * Turn parsed file rows into canonical rows.
 *
 * @param {object[]} rows      from parseFile
 * @param {object}   mapping   canonical field -> column name
 * @param {string}   type      the level these rows describe, e.g. 'School'
 * @param {string[]} metadataColumns columns to carry through as node metadata
 * @param {object}   fixed     canonical field -> a value used for every row, instead of a column
 */
export function toCanonicalRows (rows, mapping, type, metadataColumns = [], fixed = {}) {
  const value = (row, key) => {
    const literal = fixed[key]
    return literal !== undefined && literal !== '' ? String(literal).trim() : pick(row, mapping[key])
  }
  return rows.map(row => {
    const out = {
      sourcedId: value(row, 'sourcedId'),
      name: value(row, 'name'),
      type,
      identifier: value(row, 'identifier'),
      // One file per district is the common shape, and such a file has no parent column at all.
      parentSourcedId: value(row, 'parentSourcedId'),
      // Same rule as every other import: a status only when one was mapped -- see `statusChosen`.
      ...(statusChosen(mapping, fixed) ? { status: value(row, 'status') } : {}),
      metadata: {},
      _sourceLine: row._sourceLine,
      _sourceSheet: row._sourceSheet
    }
    for (const column of metadataColumns) {
      if (row[column] !== undefined && row[column] !== '') out.metadata[column] = row[column]
    }
    return out
  })
}

function pick (row, column) {
  if (!column) return ''
  const value = row[column]
  return value === undefined || value === null ? '' : String(value).trim()
}

/**
 * Guess a mapping from header names. A convenience, never a substitute for the user confirming --
 * a wrong guess that silently imports is worse than no guess.
 */
export function guessMapping (headers, { level = '', parentLevel = '' } = {}) {
  const guess = {}
  const words = text => String(text).toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim()
  const levelColumn = (name, among) => name && among.find(header =>
    new RegExp(`^${words(name)} (code|id|sis id|sourcedid)$`).test(words(header)))
  const find = (among, ...patterns) => among.find(header => {
    const lower = header.toLowerCase()
    return patterns.some(pattern => lower.includes(pattern))
  })

  guess.parentSourcedId = parentLevel ? (find(headers, 'parent') || levelColumn(parentLevel, headers)) : undefined
  const rest = headers.filter(header => header !== guess.parentSourcedId)
  guess.sourcedId = levelColumn(level, rest) ||
    find(rest, 'sourcedid', 'school_code', 'schoolcode', 'emis', 'code', '_id', ' id') || find(rest, 'id')
  guess.name = find(rest, 'school_name', 'schoolname', 'name', 'title')
  guess.status = find(rest, 'status')
  return guess
}

/** Rows the server rejected, as a CSV keyed on the file line -- for whoever owns the source file. */
export function problemsToCsv (problems = []) {
  const header = ['sheet', 'line', 'code', 'field', 'value', 'message']
  // A leading = + - @ would run as a formula when the operator opens this file in a spreadsheet.
  const escape = value => {
    const text = String(value === undefined ? '' : value)
    return `"${(/^[=+\-@]/.test(text) ? `'${text}` : text).replace(/"/g, '""')}"`
  }
  const lines = problems.map(problem => [
    problem.sourceSheet, problem.sourceLine, problem.code, problem.field, problem.value, problem.message
  ].map(escape).join(','))
  return [header.join(','), ...lines].join('\n')
}
