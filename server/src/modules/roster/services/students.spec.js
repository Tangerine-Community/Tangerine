const { importStudents, resolvePath, indexLocations, bulkDocsChunked, WRITE_CHUNK } = require('./students')
const { templateDocId } = require('./template-store')
const { SERVICE_ACCOUNT_ID } = require('./service-account')

const GROUP = 'group-abc'

const LOCATION_LIST = {
  locationsLevels: ['Region', 'District', 'School'],
  locations: {
    TZ54: {
      id: 'TZ54', label: 'Kaskazini Pemba', level: 'Region', parent: '',
      children: {
        TZ540112: {
          id: 'TZ540112', label: 'WETE', level: 'District', parent: 'TZ54',
          children: {
            SKMMS265: { id: 'SKMMS265', label: 'BOPWE', level: 'School', parent: 'TZ540112', children: {} },
            OLD1: {
              id: 'OLD1', label: 'MKOKOTONI', level: 'School', parent: 'TZ540112', children: {},
              metadata: { sisId: 'SCH-LEGACY' }
            }
          }
        }
      }
    }
  }
}

const coreTemplate = () => ({
  form: { id: 'student-registration' },
  collection: 'TangyFormResponse',
  items: [{
    inputs: [
      { name: 'student_name', value: '' },
      { name: 'student_surname', value: '' },
      { name: 'student_num', value: '' },
      { name: 'section', value: '' },
      { name: 'birthDate', value: '' },
      { name: 'school', value: '' }
    ]
  }]
})

const annexTemplate = () => ({
  form: { id: 'student-annex' },
  // Two inputs, so a row can carry one field to FILL and one to KEEP at the same time. With a single-field
  // annex the fill and the keep can never occur in one write, and the rule that protects the teacher's
  // value inside that write is never exercised.
  items: [{ inputs: [{ name: 'guardian_phone', value: '' }, { name: 'guardian_name', value: '' }] }]
})

/** The value of one annex input, by name. */
const annexValue = (doc, name) =>
  doc.items.flatMap(item => item.inputs).find(input => input.name === name).value

const fakeDb = (docs = []) => {
  const store = new Map(docs.map(d => [d._id, d]))
  return {
    get: async (id) => {
      if (!store.has(id)) { const e = new Error('missing'); e.status = 404; throw e }
      return store.get(id)
    },
    put: async (doc) => { store.set(doc._id, Object.assign({}, doc, { _rev: '2-x' })); return { ok: true } },
    bulkDocs: async (list) => { list.forEach(d => store.set(d._id, d)); return list.map(() => ({ ok: true })) },
    find: async ({ selector }) => ({
      docs: [...store.values()].filter(d => {
        if (selector.rosterStudentCore === true) return d.rosterStudentCore === true
        // The annex lookup, so a re-import can find the contact record a student already has.
        if (selector.annexOf) return !!d.annexOf
        return false
      })
    }),
    all: () => [...store.values()],
    read: id => store.get(id)
  }
}

/** A group ready to import into: service account plus both templates. */
const readyDb = (extra = []) => fakeDb([
  { _id: SERVICE_ACCOUNT_ID, form: { id: 'user-profile' } },
  { _id: templateDocId('student-registration'), formId: 'student-registration', template: coreTemplate() },
  { _id: templateDocId('student-annex'), formId: 'student-annex', template: annexTemplate() },
  ...extra
])

const row = (over = {}) => Object.assign({
  sourcedId: 'SIS-1', student_name: 'Amina', student_surname: 'Yusuf',
  school: 'SKMMS265', section: '6B'
}, over)

const run = (db, rows, options = {}) => importStudents(db, {
  rows, options: Object.assign({ dryRun: true }, options), locationList: LOCATION_LIST, groupId: GROUP,
  actor: { username: 'tester' }
})

/** A Grade -> Group -> Subject list, for the starting-group tests only. */
const CURRICULUM_LIST = () => ({
  locationsLevels: ['Grade', 'Group', 'Subject'],
  locations: {
    grade2: {
      id: 'grade2',
      label: 'Grade 2',
      children: {
        'grade2-silabi': {
          id: 'grade2-silabi',
          label: 'Awali Silabi',
          exclusiveSet: 'levels',
          children: { a: { id: 'a', label: 'Awali Silabi', formId: 'form-silabi', children: {} } }
        },
        'grade2-maneno': {
          id: 'grade2-maneno',
          label: 'Awali Maneno',
          exclusiveSet: 'levels',
          children: { b: { id: 'b', label: 'Awali Maneno', formId: 'form-maneno', children: {} } }
        }
      }
    }
  }
})

const runWithCurriculum = (db, rows, options = {}) => importStudents(db, {
  rows, options: Object.assign({ dryRun: false }, options), locationList: LOCATION_LIST, groupId: GROUP,
  curriculumList: CURRICULUM_LIST(), actor: { username: 'tester' }
})

describe('bulkDocsChunked -- writes a big file to CouchDB in bounded batches (D5)', () => {
  it('sends every doc, in chunks, with outcomes flattened back in writes order', async () => {
    const seen = []
    const db = { bulkDocs: async (chunk) => { seen.push(chunk.length); return chunk.map(d => ({ ok: true, id: d._id })) } }
    const writes = Array.from({ length: 5 }, (_, i) => ({ _id: `d${i}` }))
    const outcomes = await bulkDocsChunked(db, writes, 2)
    expect(seen).toEqual([2, 2, 1])                    // three chunks, not one giant call
    expect(outcomes).toHaveLength(5)                   // one outcome per doc
    expect(outcomes.map(o => o.id)).toEqual(['d0', 'd1', 'd2', 'd3', 'd4']) // order preserved across chunks
  })

  it('a failed row in a later chunk still correlates to its own doc', async () => {
    const db = {
      bulkDocs: async (chunk) => chunk.map(d => d._id === 'd3'
        ? { id: d._id, error: 'forbidden' }
        : { ok: true, id: d._id })
    }
    const writes = Array.from({ length: 5 }, (_, i) => ({ _id: `d${i}` }))
    const outcomes = await bulkDocsChunked(db, writes, 2)
    expect(outcomes[3].error).toBe('forbidden')
    expect(outcomes.filter(o => o.ok)).toHaveLength(4)
  })

  it('treats a non-array chunk result as a write failure per doc, never a silent success', async () => {
    const db = { bulkDocs: async () => ({ error: 'whole batch died' }) }
    const outcomes = await bulkDocsChunked(db, [{ _id: 'a' }, { _id: 'b' }], 2)
    expect(outcomes).toEqual([{}, {}])                 // caller reads {} as "not ok" -> failure
  })

  it('defaults its chunk size, so callers need not thread it', async () => {
    expect(WRITE_CHUNK).toBeGreaterThan(0)
    const db = { bulkDocs: async (chunk) => chunk.map(d => ({ ok: true, id: d._id })) }
    const outcomes = await bulkDocsChunked(db, [{ _id: 'a' }])
    expect(outcomes).toEqual([{ ok: true, id: 'a' }])
  })
})

describe('resolvePath', () => {
  const index = indexLocations(LOCATION_LIST)

  it('resolves a school by its own id, root-first', () => {
    expect(resolvePath(index, 'SKMMS265').map(n => n.level)).toEqual(['Region', 'District', 'School'])
    expect(resolvePath(index, 'SKMMS265').map(n => n.id)).toEqual(['TZ54', 'TZ540112', 'SKMMS265'])
  })

  it('resolves a school by metadata.sisId, for lists built by an earlier import', () => {
    expect(resolvePath(index, 'SCH-LEGACY').map(n => n.id).pop()).toBe('OLD1')
  })

  it('returns null for an unknown code rather than a partial path', () => {
    expect(resolvePath(index, 'NOPE')).toBeNull()
  })
})

describe('importStudents -- preconditions', () => {
  it('refuses when the group has no service account', async () => {
    const db = fakeDb([{ _id: templateDocId('student-registration'), template: coreTemplate() }])
    await expect(run(db, [row()])).rejects.toThrow(/service account/)
  })

  it('refuses when no template is stored, rather than inventing a shape', async () => {
    const db = fakeDb([{ _id: SERVICE_ACCOUNT_ID }])
    await expect(run(db, [row()])).rejects.toMatchObject({ code: 'TEMPLATE_MISSING' })
  })
})

describe('importStudents -- dry run', () => {
  it('reports a creation and writes nothing', async () => {
    const db = readyDb()
    const result = await run(db, [row()])
    expect(result.report.created).toBe(1)
    expect(result.applied).toBe(false)
    expect(result.written).toBe(0)
    expect(db.all().filter(d => d.rosterStudentCore)).toHaveLength(0)
  })

  it('says out loud that imported cores reach nobody until the reconciler runs', async () => {
    // A successful import that reaches nobody looks exactly like a broken one.
    expect((await run(readyDb(), [row()])).deliveryNote).toMatch(/reconciler/)
  })

  it('reports a field the policy does not cover, and ignores it', async () => {
    const result = await run(readyDb(), [row({ favourite_colour: 'blue' })])
    expect(result.report.warnings.map(w => w.code)).toContain('FIELD_NOT_IN_POLICY')
  })

  it('refuses a row with no sourcedId -- the id is the only key', async () => {
    const result = await run(readyDb(), [row({ sourcedId: undefined })])
    expect(result.report.errors[0].code).toBe('SOURCED_ID_REQUIRED')
  })

  it('refuses a student whose school is not in the location list', async () => {
    const result = await run(readyDb(), [row({ school: 'NOT-A-SCHOOL' })])
    expect(result.report.errors[0].code).toBe('SCHOOL_NOT_FOUND')
  })

  describe('school name check -- the code wins, a disagreeing name is a WARNING', () => {
    it('warns once per code+name when the file names a different school, and still imports the rows', async () => {
      // The 167-children incident: every row carried a valid code whose school was not the one the file named.
      const rows = [row({ schoolName: 'BWAGAMOYO' }), row({ sourcedId: 'SIS-2', schoolName: 'BWAGAMOYO' })]
      const result = await run(readyDb(), rows)
      const found = result.report.warnings.filter(w => w.code === 'SCHOOL_NAME_MISMATCH')
      expect(found).toHaveLength(1)
      expect(found[0]).toMatchObject({ field: 'schoolName', value: 'BWAGAMOYO' })
      expect(found[0].message).toMatch(/SKMMS265/)
      expect(found[0].message).toMatch(/BOPWE/)
      expect(found[0].message).toMatch(/2 rows/)
      expect(result.report.created).toBe(2)
      expect(result.report.errors).toHaveLength(0)
    })

    it('stays quiet when the name agrees up to case, punctuation or extra words', async () => {
      const rows = [
        row({ schoolName: 'bopwe' }),
        row({ sourcedId: 'SIS-2', schoolName: 'Bopwe Primary School' })
      ]
      const result = await run(readyDb(), rows)
      expect(result.report.warnings.map(w => w.code)).not.toContain('SCHOOL_NAME_MISMATCH')
    })

    it('treats the name column as structure, never as an unmapped field', async () => {
      const result = await run(readyDb(), [row({ schoolName: 'BOPWE' })])
      expect(result.report.warnings.map(w => w.code)).not.toContain('FIELD_NOT_IN_POLICY')
    })
  })

  it('blocks the batch on a hard duplicate, before anything is written', async () => {
    const result = await run(readyDb(), [row(), row({ student_name: 'Juma' })], { dryRun: false })
    expect(result.report.errors[0].code).toBe('DUPLICATE_SIS_ID')
    expect(result.applied).toBe(false)
  })

  it('refuses a line copied twice with both duplicate errors, instead of failing the import', async () => {
    // The copy repeats the sourcedId AND the student_num at the same school, so it breaks two hard
    // rules at once. Both are reported; the report must still reconcile.
    const copied = row({ student_num: '7' })
    const result = await run(readyDb(), [copied, Object.assign({}, copied)], { dryRun: false })
    expect(result.report.errors.map(e => [e.rowIndex, e.code]))
      .toEqual([[1, 'DUPLICATE_SIS_ID'], [1, 'DUPLICATE_STUDENT_NUM']])
    expect(result.applied).toBe(false)
  })

  it('warns but does not block on a possible duplicate', async () => {
    const result = await run(readyDb(), [row(), row({ sourcedId: 'SIS-2' })], { dryRun: false })
    expect(result.report.warnings.map(w => w.code)).toContain('POSSIBLE_DUPLICATE_STUDENT')
    expect(result.applied).toBe(true)
  })
})

describe('importStudents -- apply', () => {
  it('writes an attributable, guarded, undelivered core', async () => {
    const db = readyDb()
    const result = await run(db, [row()], { dryRun: false })
    expect(result.applied).toBe(true)
    const core = db.all().find(d => d.rosterStudentCore)
    expect(core.createdBy).toBe(SERVICE_ACCOUNT_ID)
    expect(core.rosterOwned).toBe(true)
    expect(core.accessUserIds).toEqual([])
    expect(core.sisId).toBe('SIS-1')
    expect(core.location).toEqual({ Region: 'TZ54', District: 'TZ540112', School: 'SKMMS265' })
    expect(core.importRunId).toBe(result.importRunId)
  })

  it('writes an annex alongside, not roster-owned', async () => {
    const db = readyDb()
    await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    const annex = db.all().find(d => d.annexOf)
    expect(annex.rosterOwned).toBeUndefined()
    expect(annex.items[0].inputs[0].value).toBe('0777')
  })

  it('imports the identity even when the annex template is missing', async () => {
    const db = fakeDb([
      { _id: SERVICE_ACCOUNT_ID },
      { _id: templateDocId('student-registration'), template: coreTemplate() }
    ])
    const result = await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    expect(result.report.warnings.find(w => w.code === 'FIELD_NOT_IN_POLICY').field).toBe('guardian_phone')
    expect(result.report.created).toBe(1)
    expect(db.all().find(d => d.annexOf)).toBeUndefined()
  })

  it('writes the audit document, so every record traces to a run (D3 two-pass)', async () => {
    const db = readyDb()
    const result = await run(db, [row()], { dryRun: false })
    const audit = db.read(`roster-run:${result.importRunId}`)
    expect(audit).toMatchObject({ type: 'roster-run', entity: 'students', status: 'completed' })
    // The completed record reports what ACTUALLY landed; the planned created/updated counts live on the
    // `started` pass. A clean run wrote its one core.
    expect(audit.counts).toEqual({ written: 1, failed: 0 })
    expect(audit.touched[0]).toMatchObject({ action: 'created', sisId: 'SIS-1' })
  })

  it('is idempotent -- a second identical run reports unchanged and writes nothing', async () => {
    const db = readyDb()
    await run(db, [row()], { dryRun: false })
    const second = await run(db, [row()], { dryRun: false })
    expect(second.report.unchanged).toBe(1)
    expect(second.report.created).toBe(0)
    expect(second.applied).toBe(false)
  })

  it('updates by sisId and shows the change, so a mis-mapped column is unmissable', async () => {
    const db = readyDb()
    await run(db, [row()], { dryRun: false })
    const result = await run(db, [row({ student_name: 'Aminah' })], { dryRun: false })
    expect(result.report.updated).toBe(1)
    expect(result.report.diffs[0].changes).toEqual([{ field: 'student_name', from: 'Amina', to: 'Aminah' }])
  })

  it('never re-attributes an existing core, nor undoes the reconciler', async () => {
    const db = readyDb()
    await run(db, [row()], { dryRun: false })
    const core = db.all().find(d => d.rosterStudentCore)
    // The reconciler has since delivered it to a teacher.
    core.accessUserIds = ['teacher-1']
    await run(db, [row({ student_name: 'Aminah' })], { dryRun: false })
    const after = db.all().find(d => d.rosterStudentCore)
    expect(after.accessUserIds).toEqual(['teacher-1'])
    expect(after.createdBy).toBe(SERVICE_ACCOUNT_ID)
    expect(after._id).toBe(core._id)
  })

  it('matches on sisId only -- a renamed child is an update, a new id is a new record', async () => {
    const db = readyDb()
    await run(db, [row()], { dryRun: false })
    await run(db, [row({ sourcedId: 'SIS-2' })], { dryRun: false })
    expect(db.all().filter(d => d.rosterStudentCore)).toHaveLength(2)
  })
})

/**
 * A column added to the form after import: the diff must not read the stored document's input list,
 * or older documents without the input report "already correct".
 */
describe('importStudents -- a field the form gained after the records existed', () => {
  const templateWithGrade = () => {
    const template = coreTemplate()
    template.items[0].inputs.push({ name: 'grade', value: '' })
    return template
  }

  const dbGainedGrade = async () => {
    // Imported under the OLD template, which has no `grade`.
    const db = readyDb()
    await run(db, [row()], { dryRun: false })
    db.read(templateDocId('student-registration')).template = templateWithGrade()
    return db
  }

  it('reports it as a change instead of "already correct"', async () => {
    const db = await dbGainedGrade()
    const result = await run(db, [row({ grade: '3' })])
    expect(result.report.unchanged).toBe(0)
    expect(result.report.updated).toBe(1)
    expect(result.report.diffs[0].changes).toEqual([
      { field: 'grade', from: '(not on the record)', to: '3' }
    ])
  })

  it('writes the value by grafting the input the form declares', async () => {
    const db = await dbGainedGrade()
    await run(db, [row({ grade: '3' })], { dryRun: false })
    const core = db.all().find(d => d.rosterStudentCore)
    const grade = core.items.flatMap(item => item.inputs).filter(input => input.name === 'grade')
    expect(grade).toHaveLength(1)
    expect(grade[0].value).toBe('3')
  })

  it('grafts only the field that was mapped, not every input the form has since gained', async () => {
    const db = await dbGainedGrade()
    const template = db.read(templateDocId('student-registration')).template
    template.items[0].inputs.push({ name: 'nickname', value: '' })
    await run(db, [row({ grade: '3' })], { dryRun: false })
    const names = db.all().find(d => d.rosterStudentCore).items.flatMap(item => item.inputs).map(i => i.name)
    expect(names).toContain('grade')
    expect(names).not.toContain('nickname')
  })

  it('still reports a field NEITHER the record nor the form has, on the update path too', async () => {
    const db = readyDb()
    await run(db, [row()], { dryRun: false })
    // This form does not declare `grade`, so the column is on no template.
    const result = await run(db, [row({ grade: '3', student_name: 'Aminah' })], { dryRun: false })
    expect(result.report.warnings.map(w => w.code)).toContain('FIELD_NOT_IN_POLICY')
  })

  it('is idempotent once grafted -- the second run is unchanged again', async () => {
    const db = await dbGainedGrade()
    await run(db, [row({ grade: '3' })], { dryRun: false })
    const second = await run(db, [row({ grade: '3' })], { dryRun: false })
    expect(second.report.unchanged).toBe(1)
    expect(second.applied).toBe(false)
  })
})

/**
 * The contact half, on a student who is ALREADY in the roster.
 *
 * The annex used to be built only on the create path, so adding a `phone` column and re-importing wrote
 * nothing and reported every row already correct. The annex is a second DOCUMENT, not a second import.
 */
describe('importStudents -- the annex on a student who already exists', () => {
  const imported = async () => {
    const db = readyDb()
    await run(db, [row()], { dryRun: false })   // no contact column yet
    return db
  }

  it('creates the missing contact record rather than reporting already correct', async () => {
    const db = await imported()
    const result = await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    expect(result.report.unchanged).toBe(0)
    expect(result.report.updated).toBe(1)
    const annex = db.all().find(d => d.annexOf)
    expect(annex.items[0].inputs[0].value).toBe('0777')
  })

  it('links the new contact record to the core and leaves the core\'s _rev alone', async () => {
    const db = await imported()
    const core = db.all().find(d => d.rosterStudentCore)
    const revBefore = core._rev
    await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    const after = db.all().find(d => d.rosterStudentCore)
    expect(db.all().find(d => d.annexOf).annexOf).toBe(core._id)
    expect(after._rev).toBe(revBefore)
  })

  it('fills an EMPTY field on a contact record that already exists, without a second annex', async () => {
    const db = await imported()
    await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    const annexId = db.all().find(d => d.annexOf)._id
    // The teacher's annex has an input the file also carries, still blank.
    await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    expect(db.all().filter(d => d.annexOf)).toHaveLength(1)
    expect(db.all().find(d => d.annexOf)._id).toBe(annexId)
  })

  it('REPLACES a value the teacher already put there, and says so', async () => {
    const db = await imported()
    await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    const result = await run(db, [row({ guardian_phone: '0999' })], { dryRun: false })
    expect(db.all().find(d => d.annexOf).items[0].inputs[0].value).toBe('0999')
    expect(result.report.warnings.map(w => w.code)).toContain('ANNEX_VALUE_REPLACED')
    expect(result.report.updated).toBe(1)
    expect(result.applied).toBe(true)
  })

  it('shows the REPLACED value it is overwriting, not just that something changed', async () => {
    const db = await imported()
    await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    const result = await run(db, [row({ guardian_phone: '0999' })], { dryRun: true })
    // The operator has to see WHAT is being lost to judge whether to apply the run.
    expect(result.report.diffs[0].changes).toEqual([
      { field: 'guardian_phone', from: '0777', to: '0999' }
    ])
  })

  it('reports the replaced value once per field, not once per row', async () => {
    const db = readyDb()
    const rows = [row({ sourcedId: 'A', guardian_phone: '01' }), row({ sourcedId: 'B', guardian_phone: '02' })]
    await run(db, rows, { dryRun: false })
    const result = await run(db, [
      row({ sourcedId: 'A', guardian_phone: '99' }), row({ sourcedId: 'B', guardian_phone: '98' })
    ], { dryRun: false })
    const replaced = result.report.warnings.filter(w => w.code === 'ANNEX_VALUE_REPLACED')
    expect(replaced).toHaveLength(1)
    expect(replaced[0].message).toContain('every row (2)')
  })

  it('fills an empty field and replaces a filled one IN THE SAME WRITE', async () => {
    const db = await imported()
    await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    const result = await run(db, [row({ guardian_phone: '0999', guardian_name: 'Yusuf' })], { dryRun: false })
    const annex = db.all().find(d => d.annexOf)
    expect(annexValue(annex, 'guardian_name')).toBe('Yusuf')    // was empty -- filled
    expect(annexValue(annex, 'guardian_phone')).toBe('0999')    // was the teacher's -- replaced
    expect(result.report.diffs[0].changes).toEqual([
      { field: 'guardian_phone', from: '0777', to: '0999' },
      { field: 'guardian_name', from: '(empty)', to: 'Yusuf' }
    ])
    // Only the overwrite is worth a warning; filling a blank is unremarkable.
    const codes = result.report.warnings.filter(w => w.code === 'ANNEX_VALUE_REPLACED')
    expect(codes).toHaveLength(1)
    expect(codes[0].field).toBe('guardian_phone')
  })

  it('a blank cell does NOT clear a value the teacher put there', async () => {
    const db = await imported()
    await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    // The whole overwrite policy rests on this: a sparse column must mean "this file says nothing here",
    // never "delete it". If splitRow ever stops dropping empties, this is the test that catches it before
    // a half-filled column wipes every contact number in the group.
    const result = await run(db, [row({ guardian_phone: '' })], { dryRun: false })
    expect(annexValue(db.all().find(d => d.annexOf), 'guardian_phone')).toBe('0777')
    expect(result.report.unchanged).toBe(1)
  })

  it('SAYS a blank cell left a stored value alone, rather than doing it silently', async () => {
    const db = await imported()
    await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    const result = await run(db, [row({ guardian_phone: '' })], { dryRun: true })
    const blanks = result.report.warnings.filter(w => w.code === 'ANNEX_BLANK_IN_FILE')
    expect(blanks).toHaveLength(1)
    expect(blanks[0].field).toBe('guardian_phone')
  })

  it('does NOT report a blank cell when the record has nothing there either', async () => {
    const db = await imported()
    await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    // guardian_name is blank on both sides. Reporting that would bury the cases that matter under one
    // warning per unused column.
    const result = await run(db, [row({ guardian_phone: '0777', guardian_name: '' })], { dryRun: true })
    expect(result.report.warnings.map(w => w.code)).not.toContain('ANNEX_BLANK_IN_FILE')
  })

  it('a contact-only change does not rewrite the identity record', async () => {
    const db = await imported()
    const result = await run(db, [row({ guardian_phone: '0777' })], { dryRun: false })
    const touched = db.read(`roster-run:${result.importRunId}`).touched
    expect(touched.map(t => t.action)).toEqual(['created'])
    expect(touched[0].annexOf).toBe(db.all().find(d => d.rosterStudentCore)._id)
  })
})

/**
 * `school` is a placement key. Most identity forms have no input for it -- the school lives in
 * `doc.location`, which is what every pull axis reads.
 */
describe('importStudents -- the school code when the form has no such input', () => {
  const templateWithoutSchool = () => ({
    form: { id: 'student-registration' },
    items: [{ inputs: [{ name: 'student_name', value: '' }, { name: 'student_num', value: '' }] }]
  })

  const dbWithoutSchoolInput = () => fakeDb([
    { _id: SERVICE_ACCOUNT_ID, form: { id: 'user-profile' } },
    { _id: templateDocId('student-registration'), template: templateWithoutSchool() }
  ])

  const rows = [
    { sourcedId: 'SIS-1', student_name: 'Amina', school: 'SKMMS265' },
    { sourcedId: 'SIS-2', student_name: 'Juma', school: 'SKMMS265' },
    { sourcedId: 'SIS-3', student_name: 'Zawadi', school: 'SKMMS265' }
  ]

  it('still places every record, so delivery is unaffected', async () => {
    const db = dbWithoutSchoolInput()
    await importStudents(db, {
      rows, options: { dryRun: false }, locationList: LOCATION_LIST, groupId: GROUP
    })
    const cores = db.all().filter(doc => doc.rosterStudentCore)
    expect(cores).toHaveLength(3)
    expect(cores[0].location).toEqual({ Region: 'TZ54', District: 'TZ540112', School: 'SKMMS265' })
  })

  it('says so ONCE, not once per row', async () => {
    // A warning repeated for all 4,000 children is how an operator learns to ignore warnings.
    const result = await importStudents(dbWithoutSchoolInput(), {
      rows, options: { dryRun: true }, locationList: LOCATION_LIST, groupId: GROUP
    })
    const about = result.report.warnings.filter(warning =>
      warning.code === 'SCHOOL_NOT_AN_INPUT' || warning.field === 'school')
    expect(about).toHaveLength(1)
    expect(about[0].code).toBe('SCHOOL_NOT_AN_INPUT')
  })

  it('is silent when no row carries a school at all', async () => {
    const result = await importStudents(dbWithoutSchoolInput(), {
      rows: [{ sourcedId: 'SIS-9', student_name: 'Amina' }],
      options: { dryRun: true }, locationList: LOCATION_LIST, groupId: GROUP
    })
    expect(result.report.warnings.map(warning => warning.code)).not.toContain('SCHOOL_NOT_AN_INPUT')
  })

  it('still writes it as a field when the form DOES declare one', async () => {
    const db = readyDb()
    await run(db, [row()], { dryRun: false })
    const core = db.all().find(doc => doc.rosterStudentCore)
    const school = core.items[0].inputs.find(input => input.name === 'school')
    expect(school.value).toBe('SKMMS265')
  })
})

/**
 * A problem with a FIELD is one problem, however many rows carry it.
 *
 * A file of 4,000 children that repeats one warning 4,000 times buries the handful that are genuinely
 * about a single row -- the only ones an operator can act on.
 */
describe('importStudents -- field-level problems are reported once', () => {
  const threeRows = [
    { sourcedId: 'SIS-1', student_name: 'Amina', favourite_colour: 'blue', school: 'SKMMS265' },
    { sourcedId: 'SIS-2', student_name: 'Juma', favourite_colour: 'red', school: 'SKMMS265' },
    { sourcedId: 'SIS-3', student_name: 'Zawadi', favourite_colour: 'green', school: 'SKMMS265' }
  ]

  it('reports a column the policy does not cover once, with the row count', async () => {
    const result = await run(readyDb(), threeRows)
    const warnings = result.report.warnings.filter(w => w.code === 'FIELD_NOT_IN_POLICY')
    expect(warnings).toHaveLength(1)
    expect(warnings[0].field).toBe('favourite_colour')
    expect(warnings[0].message).toContain('every row (3)')
  })

  it('says how many rows when only some carry it', async () => {
    const rows = [threeRows[0], { sourcedId: 'SIS-2', student_name: 'Juma', school: 'SKMMS265' }]
    const result = await run(readyDb(), rows)
    expect(result.report.warnings.find(w => w.code === 'FIELD_NOT_IN_POLICY').message)
      .toContain('1 of 2 rows')
  })

  it('reports a field the form does not collect once, not per row', async () => {
    // `grade` is an input on neither template in this group.
    const rows = threeRows.map(row => Object.assign({}, row, { grade: '4' }))
    const result = await run(readyDb(), rows)
    const warnings = result.report.warnings.filter(w => w.code === 'FIELD_NOT_IN_POLICY' && w.field === 'grade')
    expect(warnings).toHaveLength(1)
    expect(warnings[0].message).toContain('student-registration')
  })

  it('still reports one warning per FIELD, so two bad columns are two warnings', async () => {
    const rows = threeRows.map(row => Object.assign({}, row, { shoe_size: '3' }))
    const result = await run(readyDb(), rows)
    const fields = result.report.warnings
      .filter(w => w.code === 'FIELD_NOT_IN_POLICY').map(w => w.field).sort()
    expect(fields).toEqual(['favourite_colour', 'shoe_size'])
  })
})

/** The stock student-registration collects `gender` and `age`, not `sex` and `birthDate`. */
describe('importStudents -- the fields the shipped forms actually have', () => {
  const genderTemplate = () => ({
    form: { id: 'student-registration' },
    items: [{ inputs: [{ name: 'student_name', value: '' }, { name: 'gender', value: '' }, { name: 'age', value: '' }] }]
  })

  it('writes gender and age under the default policy', async () => {
    // They were absent from the default, so the two fields most deployments have were silently dropped.
    const db = fakeDb([
      { _id: SERVICE_ACCOUNT_ID },
      { _id: templateDocId('student-registration'), template: genderTemplate() }
    ])
    await importStudents(db, {
      rows: [{ sourcedId: 'SIS-1', student_name: 'Amina', gender: 'F', age: '11', school: 'SKMMS265' }],
      options: { dryRun: false }, locationList: LOCATION_LIST, groupId: GROUP
    })
    const core = db.all().find(doc => doc.rosterStudentCore)
    const value = name => core.items[0].inputs.find(input => input.name === name).value
    expect(value('gender')).toBe('F')
    expect(value('age')).toBe('11')
  })
})

describe('importStudents -- the templates decide what a file may write', () => {
  const sefTemplate = () => ({
    form: { id: 'student-registration' },
    items: [{ inputs: ['student_name', 'dob', 'location', 'classId'].map(name => ({ name, value: '' })) }]
  })
  const sefDb = () => fakeDb([
    { _id: SERVICE_ACCOUNT_ID },
    { _id: templateDocId('student-registration'), template: sefTemplate() }
  ])
  const importOne = (db, extra) => importStudents(db, {
    rows: [Object.assign({ sourcedId: 'SIS-1', student_name: 'Amina', school: 'SKMMS265' }, extra)],
    options: { dryRun: false }, locationList: LOCATION_LIST, groupId: GROUP
  })
  const inputValue = (doc, name) => doc.items[0].inputs.find(input => input.name === name).value

  it('writes dob, which no list in code names, because the identity template declares it', async () => {
    // Measured on the rig 2026-09-25: SEF's form carries `dob`, the mapping screen offered it, and the
    // hardcoded default list dropped it from all 867 rows that had one.
    const db = sefDb()
    const result = await importOne(db, { dob: '2015-03-02' })
    expect(result.report.warnings.filter(w => w.code === 'FIELD_NOT_IN_POLICY')).toEqual([])
    expect(inputValue(db.all().find(doc => doc.rosterStudentCore), 'dob')).toBe('2015-03-02')
  })

  it('never writes classId or location from a file column, though the template declares both', async () => {
    const db = sefDb()
    const result = await importOne(db, { classId: 'class-x', location: 'somewhere' })
    const core = db.all().find(doc => doc.rosterStudentCore)
    expect(inputValue(core, 'classId')).toBe('')
    expect(inputValue(core, 'location')).not.toBe('somewhere')
    expect(result.report.warnings.filter(w => w.code === 'FIELD_NOT_IN_POLICY').map(w => w.field).sort())
      .toEqual(['classId', 'location'])
  })

  it('writes a custom input on each form to its own record, whatever the deployment named it', async () => {
    // Neither name is known to any code: one sits on the identity form, one on the contact form.
    const db = fakeDb([
      { _id: SERVICE_ACCOUNT_ID },
      { _id: templateDocId('student-registration'), template: {
        form: { id: 'student-registration' },
        items: [{ inputs: ['student_name', 'mother_tongue'].map(name => ({ name, value: '' })) }]
      } },
      { _id: templateDocId('student-annex'), template: {
        form: { id: 'student-annex' },
        items: [{ inputs: [{ name: 'bus_route', value: '' }] }]
      } }
    ])
    const result = await importOne(db, { mother_tongue: 'Kiswahili', bus_route: 'R7' })
    expect(result.report.warnings.filter(w => w.code === 'FIELD_NOT_IN_POLICY')).toEqual([])
    expect(inputValue(db.all().find(doc => doc.rosterStudentCore), 'mother_tongue')).toBe('Kiswahili')
    expect(annexValue(db.all().find(doc => doc.annexOf), 'bus_route')).toBe('R7')
  })
})

describe('importStudents -- bulkDocs answers per document, not by array length', () => {
  // _bulk_docs returns 2xx while individual rows carry {error:'forbidden'} in the body (the guard this
  // module installs). A run that wrote nothing must not report written === writes.length.
  const forbidRow = (doc) => ({ id: doc._id, error: 'forbidden', reason: 'rosterOwned', status: 403 })
  const acceptRow = (doc) => ({ ok: true, id: doc._id, rev: '1-x' })

  it('counts a forbidden row as NOT written and lists it in failures[]', async () => {
    const db = readyDb()
    db.bulkDocs = async (list) => list.map(forbidRow) // the guard refuses every write
    const result = await importStudents(db, {
      rows: [row()], options: { dryRun: false }, locationList: LOCATION_LIST, groupId: GROUP
    })
    expect(result.applied).toBe(true)
    expect(result.written).toBe(0)
    expect(result.failures).toHaveLength(1)
    expect(result.failures[0]._id).toBeTruthy()
    expect(result.failures[0].message).toContain('rosterOwned')
  })

  it('written counts only the rows the body accepted', async () => {
    const db = readyDb()
    // First doc accepted, the rest forbidden -- written must be 1 no matter how many were sent.
    db.bulkDocs = async (list) => list.map((doc, index) => index === 0 ? acceptRow(doc) : forbidRow(doc))
    const result = await importStudents(db, {
      rows: [row({ sourcedId: 'SIS-1' }), row({ sourcedId: 'SIS-2', student_name: 'Bora' })],
      options: { dryRun: false }, locationList: LOCATION_LIST, groupId: GROUP
    })
    expect(result.written).toBe(1)
    expect(result.failures.length).toBeGreaterThanOrEqual(1)
  })

  it('re-running the same file yields the SAME importRunId, and the audit doc upserts (no 409)', async () => {
    const first = await importStudents(readyDb(), {
      rows: [row()], options: { dryRun: false }, locationList: LOCATION_LIST, groupId: GROUP
    })
    const again = await importStudents(readyDb(), {
      rows: [row()], options: { dryRun: false }, locationList: LOCATION_LIST, groupId: GROUP
    })
    expect(again.importRunId).toBe(first.importRunId) // clock-free: a retry is recognisable

    // And the second run against a DB that already holds that run doc must not throw on the audit put.
    const db = readyDb([{ _id: `roster-run:${first.importRunId}`, _rev: '1-a', type: 'roster-run' }])
    const retry = await importStudents(db, {
      rows: [row()], options: { dryRun: false }, locationList: LOCATION_LIST, groupId: GROUP
    })
    expect(retry.importRunId).toBe(first.importRunId)
    expect(db.read(`roster-run:${first.importRunId}`)._rev).toBe('2-x') // upserted, not rejected
  })
})

/**
 * The starting group is a document field, not a form input, so it needs its own diff and write;
 * a corrected value must not be reported "already correct".
 */
describe('the starting group', () => {
  it('writes it onto the core, not into a form input', async () => {
    const db = readyDb()

    await runWithCurriculum(db, [row({ startingGroup: 'grade2-silabi' })])

    const core = db.all().find(doc => doc.rosterStudentCore)
    expect(core.rosterStartingGroup).toBe('grade2-silabi')
    // The identity form declares no such input, and nothing was invented on it.
    expect(core.items[0].inputs.some(input => input.name === 'startingGroup')).toBe(false)
  })

  it('is never reported as a column the policy does not cover', async () => {
    // It is in neither the core nor the annex list on purpose. Without its own channel it would be
    // dropped with one `FIELD_NOT_IN_POLICY` warning -- an import that reports success and writes nothing.
    const result = await runWithCurriculum(readyDb(), [row({ startingGroup: 'grade2-silabi' })])

    expect(result.report.warnings.filter(w => w.code === 'FIELD_NOT_IN_POLICY')).toEqual([])
  })

  it('SKIPS a child whose starting group is not a real group, and says so once per value', async () => {
    const db = readyDb()

    const result = await runWithCurriculum(db, [
      row({ sourcedId: 'SIS-1', startingGroup: 'grade2-slabi' }),
      row({ sourcedId: 'SIS-2', startingGroup: 'grade2-slabi' }),
      row({ sourcedId: 'SIS-3', startingGroup: 'grade2-silabi' })
    ])

    // One error per refused ROW, because that is how a refused row is accounted for. Plus ONE warning per
    // distinct bad VALUE, which is the thing the operator actually has to fix.
    expect(result.report.errors.filter(e => e.code === 'STARTING_GROUP_NOT_FOUND').length).toBe(2)
    const summary = result.report.warnings.filter(w => w.code === 'STARTING_GROUP_NOT_FOUND')
    expect(summary.length).toBe(1)
    expect(summary[0].value).toBe('grade2-slabi')
    // Refused, so nothing at all was written -- including the row that was correct.
    expect(db.all().filter(doc => doc.rosterStudentCore).length).toBe(0)
  })

  it('leaves a differing value alone under the default keep policy, and reports it', async () => {
    const db = readyDb()
    await runWithCurriculum(db, [row({ startingGroup: 'grade2-silabi' })])
    const before = db.all().find(doc => doc.rosterStudentCore)

    const result = await runWithCurriculum(db, [row({ startingGroup: 'grade2-maneno' })])

    expect(db.read(before._id).rosterStartingGroup).toBe('grade2-silabi')
    expect(result.report.unchanged).toBe(1)
    const warning = result.report.warnings.find(w => w.code === 'STARTING_GROUP_KEPT')
    expect(warning).toBeTruthy()
    expect(warning.message).toMatch(/startingGroupPolicy/)
  })

  it('replaces it under overwrite, and counts what it replaced', async () => {
    const db = readyDb()
    await runWithCurriculum(db, [row({ startingGroup: 'grade2-silabi' })])
    const before = db.all().find(doc => doc.rosterStudentCore)

    const result = await runWithCurriculum(db, [row({ startingGroup: 'grade2-maneno' })],
      { startingGroupPolicy: 'overwrite' })

    expect(db.read(before._id).rosterStartingGroup).toBe('grade2-maneno')
    expect(result.report.updated).toBe(1)
    expect(result.report.warnings.some(w => w.code === 'STARTING_GROUP_OVERWRITTEN')).toBe(true)
  })

  it('counts an unchanged value as unchanged and does not rewrite the record', async () => {
    const db = readyDb()
    await runWithCurriculum(db, [row({ startingGroup: 'grade2-silabi' })])
    const before = db.all().find(doc => doc.rosterStudentCore)

    const result = await runWithCurriculum(db, [row({ startingGroup: 'grade2-silabi' })])

    expect(result.report.unchanged).toBe(1)
    // An untouched `_rev` is what tells every later reader the re-import disturbed nothing.
    expect(db.read(before._id)._rev).toBe(before._rev)
  })

  it('adds one to a record that had none, rather than calling it already correct', async () => {
    const db = readyDb()
    await runWithCurriculum(db, [row()])

    const result = await runWithCurriculum(db, [row({ startingGroup: 'grade2-silabi' })])

    expect(result.report.updated).toBe(1)
    expect(db.all().find(doc => doc.rosterStudentCore).rosterStartingGroup).toBe('grade2-silabi')
  })

  // THE REGRESSION GUARD: a file with no such column, on a group with no curriculum list, is untouched.
  it('changes nothing for a file that never mentions it', async () => {
    const db = readyDb()

    const result = await run(db, [row()], { dryRun: false })

    expect(result.report.errors).toEqual([])
    expect(result.report.created).toBe(1)
    expect(db.all().find(doc => doc.rosterStudentCore).rosterStartingGroup).toBeUndefined()
  })

  it('warns rather than guessing when rows name one but no curriculum list was supplied', async () => {
    const result = await importStudents(readyDb(), {
      rows: [row({ startingGroup: 'anything' })], options: { dryRun: true },
      locationList: LOCATION_LIST, groupId: GROUP
    })

    expect(result.report.warnings.some(w => w.code === 'STARTING_GROUP_UNVALIDATED')).toBe(true)
  })
})

describe('active / inactive', () => {
  const core = db => db.all().find(doc => doc.rosterStudentCore)

  it('archives a new student the file already says is inactive', async () => {
    const db = readyDb()

    const result = await run(db, [row({ status: 'tobedeleted' })], { dryRun: false })

    expect(result.report.created).toBe(1)
    expect(core(db).archive).toBe(true)
    expect(result.report.warnings.some(w => w.code === 'STATUS_ARCHIVED')).toBe(true)
  })

  it('archives an existing student, counting the row as updated and showing it in the diff', async () => {
    const db = readyDb()
    await run(db, [row()], { dryRun: false })
    expect(core(db).archive).toBeUndefined()

    const result = await run(db, [row({ status: 'inactive' })], { dryRun: false })

    expect(result.report.updated).toBe(1)
    expect(core(db).archive).toBe(true)
    expect(result.report.diffs[0].changes).toEqual(
      expect.arrayContaining([{ field: 'status', from: 'active', to: 'tobedeleted' }]))
  })

  it('UN-archives when the file says active, and says so loudly', async () => {
    const db = readyDb()
    await run(db, [row({ status: 'inactive' })], { dryRun: false })

    const result = await run(db, [row({ status: 'active' })], { dryRun: false })

    expect(result.report.updated).toBe(1)
    expect('archive' in core(db)).toBe(false)
    expect(result.report.warnings.some(w => w.code === 'STATUS_RESTORED')).toBe(true)
  })

  it('treats a BLANK status cell as active, so a mapped column restores too', async () => {
    const db = readyDb()
    await run(db, [row({ status: 'inactive' })], { dryRun: false })

    await run(db, [row({ status: '' })], { dryRun: false })

    expect('archive' in core(db)).toBe(false)
  })

  // THE REGRESSION GUARD, and the one that protects every existing deployment: a file with NO status
  // column must leave an archived record archived. Reading "no column" as active would un-hide, on the next
  // ordinary import, every record anybody had ever hidden.
  it('leaves an archived student archived when the file has no status column at all', async () => {
    const db = readyDb()
    await run(db, [row({ status: 'inactive' })], { dryRun: false })

    const result = await run(db, [row()], { dryRun: false })

    expect(core(db).archive).toBe(true)
    expect(result.report.updated).toBe(0)
    expect(result.report.unchanged).toBe(1)
  })

  it('refuses a status token it does not understand rather than reading it as active', async () => {
    const db = readyDb()

    const result = await run(db, [row({ status: 'Withdrawn' })])

    expect(result.report.errors.some(e => e.code === 'STATUS_UNRECOGNISED')).toBe(true)
    expect(result.report.created).toBe(0)
  })

  it('reports one unknown token once however many rows carry it', async () => {
    const rows = [
      row({ sourcedId: 'SIS-1', status: 'Withdrawn' }),
      row({ sourcedId: 'SIS-2', status: 'Withdrawn' })
    ]

    const result = await run(readyDb(), rows)

    expect(result.report.warnings.filter(w => w.code === 'STATUS_UNRECOGNISED')).toHaveLength(1)
    expect(result.report.errors.filter(e => e.code === 'STATUS_UNRECOGNISED')).toHaveLength(2)
  })
})
