const {
  skeletonFrom,
  setInputValue,
  locationMapFrom,
  buildStudentCore,
  buildStudentAnnex,
  diffStudentCore,
  applyToExistingCore,
  curriculumFormIds,
  NOT_INHERITED_FROM_TEMPLATE
} = require('./student-core')

const klassWithCurriculum = value => ({ items: [{ inputs: [{ name: 'curriculum', value }] }] })

describe('curriculumFormIds', () => {
  test('unwraps tangy-checkboxes to the CHECKED option names, not the option objects', () => {
    const value = [
      { name: 'form-aaa', value: 'on', tagName: 'TANGY-CHECKBOX' },
      { name: 'form-bbb', value: '', tagName: 'TANGY-CHECKBOX' },
      { name: 'form-ccc', value: 'on', tagName: 'TANGY-CHECKBOX' }
    ]
    expect(curriculumFormIds(klassWithCurriculum(value))).toEqual(['form-aaa', 'form-ccc'])
  })

  test('a bare array of id strings passes through', () => {
    expect(curriculumFormIds(klassWithCurriculum(['form-x', 'form-y']))).toEqual(['form-x', 'form-y'])
  })

  test('a single scalar and an absent input degrade to [scalar] / []', () => {
    expect(curriculumFormIds(klassWithCurriculum('form-z'))).toEqual(['form-z'])
    expect(curriculumFormIds({ items: [] })).toEqual([])
  })
})

const SERVICE = 'roster-import-service-account'

const template = () => ({
  _id: 'template-doc',
  _rev: '3-abc',
  type: 'response',
  collection: 'TangyFormResponse',
  form: { id: 'student-registration' },
  items: [{
    id: 'item-1',
    inputs: [
      { name: 'student_name', value: '' },
      { name: 'student_surname', value: '' },
      { name: 'sex', value: '' }
    ]
  }],
  // The provenance of whoever generated the template.
  createdBy: 'profile-of-whoever-ran-the-addon',
  deviceId: 'THEIR-TABLET',
  collectedAt: { School: 'their-school' },
  location: { School: 'their-school' },
  uploadDatetime: 123,
  complete: true
})

const ids = () => { let n = 0; return () => `generated-${++n}` }

describe('skeletonFrom', () => {
  it('strips identity and provenance, so no child inherits the template author', () => {
    const skeleton = skeletonFrom(template())
    for (const field of NOT_INHERITED_FROM_TEMPLATE) expect(skeleton[field]).toBeUndefined()
  })

  it('keeps the shape every consumer reads', () => {
    const skeleton = skeletonFrom(template())
    expect(skeleton.collection).toBe('TangyFormResponse')
    expect(skeleton.form.id).toBe('student-registration')
    expect(skeleton.items[0].inputs).toHaveLength(3)
  })

  it('does not alias the template -- two records must not share inputs', () => {
    const source = template()
    const skeleton = skeletonFrom(source)
    setInputValue(skeleton, 'sex', 'F')
    expect(source.items[0].inputs.find(i => i.name === 'sex').value).toBe('')
  })
})

describe('locationMapFrom', () => {
  it('maps level to node id, never to a label', () => {
    expect(locationMapFrom([
      { level: 'Region', id: 'TZ54', label: 'Kaskazini Pemba' },
      { level: 'School', id: 'SKMMS265', label: 'BOPWE' }
    ])).toEqual({ Region: 'TZ54', School: 'SKMMS265' })
  })

  it('skips an incomplete node rather than writing undefined into the map', () => {
    expect(locationMapFrom([{ level: 'Region' }, { id: 'x' }, null])).toEqual({})
  })
})

describe('buildStudentCore', () => {
  const build = (over = {}) => buildStudentCore(Object.assign({
    template: template(),
    coreFields: { student_name: 'Amina', student_surname: 'Yusuf', sex: 'F' },
    sisId: 'SIS-A',
    createdBy: SERVICE,
    groupId: 'group-abc',
    locationPath: [{ level: 'School', id: 'SKMMS265' }],
    now: 1700000000000,
    newId: ids()
  }, over))

  it('fills the inputs the template declares', () => {
    const { doc, findings } = build()
    const byName = new Map(doc.items[0].inputs.map(i => [i.name, i.value]))
    expect(byName.get('student_name')).toBe('Amina')
    expect(byName.get('sex')).toBe('F')
    expect(findings).toEqual([])
  })

  it('reports a field the form does not collect instead of inventing an input', () => {
    // An invented input looks like data and every consumer reading by name disagrees about it.
    const { doc, findings } = build({ coreFields: { student_name: 'Amina', favourite_colour: 'blue' } })
    expect(findings).toEqual([expect.objectContaining({ code: 'FIELD_NOT_IN_TEMPLATE', field: 'favourite_colour' })])
    expect(doc.items[0].inputs.map(i => i.name)).not.toContain('favourite_colour')
  })

  it('stamps the three flags, each doing one job', () => {
    const { doc } = build()
    expect(doc.rosterOwned).toBe(true)
    expect(doc.rosterStudentCore).toBe(true)
    expect(doc.createdBy).toBe(SERVICE)
  })

  it('starts accessUserIds EMPTY -- delivery is the reconciler\'s job', () => {
    // An importer cannot see every case, so a guess here would be confidently partial.
    expect(build().doc.accessUserIds).toEqual([])
  })

  it('refuses to build an unattributed record', () => {
    // `createdBy` cannot be backfilled, and a record nobody can resolve reaches nobody, silently.
    expect(() => build({ createdBy: undefined })).toThrow(/createdBy/)
  })

  it('refuses without a template rather than inventing the shape', () => {
    expect(() => build({ template: undefined })).toThrow(/template/)
  })

  it('gives every record a fresh random _id, never one derived from sisId', () => {
    // Ministries correct and recycle identifiers, so a derived id collides with a different child.
    const newId = ids() // one generator across both, as a real import has
    const first = build({ newId }).doc
    const second = build({ newId }).doc
    expect(first._id).not.toBe(second._id)
    expect(first._id).not.toContain('SIS-A')
    expect(first.sisId).toBe('SIS-A')
  })

  it('takes its location from the row, not from the template', () => {
    expect(build().doc.location).toEqual({ School: 'SKMMS265' })
  })

  it('stamps importRunId when given one, and omits it otherwise', () => {
    expect(build({ importRunId: 'run-1' }).doc.importRunId).toBe('run-1')
    expect(build().doc.importRunId).toBeUndefined()
  })
})

describe('buildStudentAnnex', () => {
  const annexTemplate = () => ({
    form: { id: 'student-annex' },
    items: [{ inputs: [{ name: 'guardian_phone', value: '' }] }]
  })

  it('is NOT roster-owned -- teachers edit it, which is the point', () => {
    const { doc } = buildStudentAnnex({
      template: annexTemplate(), annexFields: { guardian_phone: '0777' },
      annexOf: 'core-1', createdBy: SERVICE, groupId: 'group-abc', newId: ids()
    })
    expect(doc.rosterOwned).toBeUndefined()
    expect(doc.rosterStudentCore).toBeUndefined()
    expect(doc.annexOf).toBe('core-1')
    expect(doc.items[0].inputs[0].value).toBe('0777')
  })

  it('must name the core it annexes', () => {
    expect(() => buildStudentAnnex({ template: annexTemplate(), createdBy: SERVICE })).toThrow(/annexes/)
  })
})

describe('diffStudentCore', () => {
  const stored = {
    items: [{ inputs: [{ name: 'student_name', value: 'MKOKOTONI' }, { name: 'sex', value: 'F' }] }]
  }

  it('shows the change field by field, so a mis-mapped column is unmissable', () => {
    expect(diffStudentCore(stored, { student_name: 'MKOKOTONI PRIMARY' }))
      .toEqual([{ field: 'student_name', from: 'MKOKOTONI', to: 'MKOKOTONI PRIMARY' }])
  })

  it('reports nothing for an unchanged value', () => {
    expect(diffStudentCore(stored, { student_name: 'MKOKOTONI', sex: 'F' })).toEqual([])
  })

  it('ignores a field the stored record has no input for', () => {
    expect(diffStudentCore(stored, { favourite_colour: 'blue' })).toEqual([])
  })
})

describe('applyToExistingCore', () => {
  it('updates values without touching flags, ids or revision', () => {
    const existing = {
      _id: 'core-1', _rev: '4-x', rosterOwned: true, rosterStudentCore: true, createdBy: SERVICE,
      accessUserIds: ['t1'],
      items: [{ inputs: [{ name: 'student_name', value: 'old' }] }]
    }
    const { doc: updated } = applyToExistingCore(existing, { student_name: 'new' })
    expect(updated._id).toBe('core-1')
    expect(updated._rev).toBe('4-x')
    expect(updated.createdBy).toBe(SERVICE)
    // A re-import must not undo the reconciler's work.
    expect(updated.accessUserIds).toEqual(['t1'])
    expect(updated.items[0].inputs[0].value).toBe('new')
    expect(existing.items[0].inputs[0].value).toBe('old')
  })
})

describe('option inputs and the location input', () => {
  // tangy-radio-buttons stores one object per option; a scalar assignment destroys that array.
  const withOptions = () => ({
    form: { id: 'student-registration' },
    items: [{
      inputs: [
        { name: 'gender', tagName: 'TANGY-RADIO-BUTTONS', value: [{ name: '1', value: '' }, { name: '0', value: '' }] },
        { name: 'location', tagName: 'TANGY-LOCATION', value: [] },
        { name: 'student_name', value: '' }
      ]
    }]
  })

  const path = [
    { level: 'Region', id: 'TZ54', label: 'Kaskazini Pemba' },
    { level: 'School', id: 'SKMMS265', label: 'BOPWE' }
  ]

  const build = (coreFields, locationPath = path) => buildStudentCore({
    template: withOptions(), coreFields, sisId: 'SIS-1', createdBy: SERVICE, groupId: 'g', locationPath
  })

  it('selects the matching option instead of replacing the option array', () => {
    const { doc, findings } = build({ gender: '1' })
    const gender = doc.items[0].inputs.find(i => i.name === 'gender')
    expect(Array.isArray(gender.value)).toBe(true)
    expect(gender.value).toEqual([{ name: '1', value: 'on' }, { name: '0', value: '' }])
    expect(findings).toEqual([])
  })

  it('refuses to write a value that is not one of the options, and says which are', () => {
    // "F" silently blanked gender on 167 real records before this existed.
    const { doc, findings } = build({ gender: 'F' })
    const gender = doc.items[0].inputs.find(i => i.name === 'gender')
    expect(gender.value).toEqual([{ name: '1', value: '' }, { name: '0', value: '' }])
    expect(findings.map(f => f.code)).toEqual(['OPTION_VALUE_UNMAPPED'])
    expect(findings[0].options).toEqual(['1', '0'])
  })

  it('clears an option group when the value is empty rather than reporting a mismatch', () => {
    const { findings } = build({ gender: '' })
    expect(findings).toEqual([])
  })

  it('writes the location INPUT as well as the doc-level map', () => {
    const { doc } = build({ student_name: 'Halima' })
    expect(doc.location).toEqual({ Region: 'TZ54', School: 'SKMMS265' })
    expect(doc.items[0].inputs.find(i => i.name === 'location').value).toEqual([
      { level: 'Region', value: 'TZ54', label: 'Kaskazini Pemba' },
      { level: 'School', value: 'SKMMS265', label: 'BOPWE' }
    ])
  })

  it('leaves the location input alone when nothing resolved', () => {
    const { doc } = build({ student_name: 'Halima' }, [])
    expect(doc.items[0].inputs.find(i => i.name === 'location').value).toEqual([])
  })

  it('diffs an option input by its SELECTED option, not by the whole array', () => {
    // Otherwise every re-import reports gender as changed, forever.
    const existing = {
      items: [{ inputs: [{ name: 'gender', value: [{ name: '1', value: 'on' }, { name: '0', value: '' }] }] }]
    }
    expect(diffStudentCore(existing, { gender: '1' })).toEqual([])
    expect(diffStudentCore(existing, { gender: '0' })).toEqual([{ field: 'gender', from: '1', to: '0' }])
  })

  it('reports an unmapped option on the UPDATE path too', () => {
    const existing = {
      items: [{ inputs: [{ name: 'gender', value: [{ name: '1', value: 'on' }, { name: '0', value: '' }] }] }]
    }
    const { findings } = applyToExistingCore(existing, { gender: 'F' })
    expect(findings.map(f => f.code)).toEqual(['OPTION_VALUE_UNMAPPED'])
  })

  // The damage done on 167 live records: the first import wrote `gender: "F"`, which REPLACED the option
  // array with a string. A writer that reads the shape off the stored value then sees a string forever and
  // can never put the options back, so every later run wrote another scalar and the field stayed unusable.
  describe('repairing an option array a bad write destroyed', () => {
    const damaged = () => ({
      _id: 'r1',
      items: [{ inputs: [{ name: 'gender', tagName: 'TANGY-RADIO-BUTTONS', value: 'F' }] }]
    })

    it('restores the option array from the template and selects the value', () => {
      const { doc, findings } = applyToExistingCore(damaged(), { gender: '1' }, { template: withOptions() })
      const gender = doc.items[0].inputs.find(i => i.name === 'gender')
      expect(gender.value).toEqual([{ name: '1', value: 'on' }, { name: '0', value: '' }])
      expect(findings).toEqual([])
    })

    it('repairs a scalar that already holds the RIGHT text, since the shape is still wrong', () => {
      // What two applies left behind: gender was the string "1", which reads correct and renders nothing.
      const stringly = { _id: 'r1', items: [{ inputs: [{ name: 'gender', value: '1' }] }] }
      const { doc } = applyToExistingCore(stringly, { gender: '1' }, { template: withOptions() })
      expect(doc.items[0].inputs.find(i => i.name === 'gender').value)
        .toEqual([{ name: '1', value: 'on' }, { name: '0', value: '' }])
    })

    it('counts a broken shape as a change even when the text matches', () => {
      const stringly = { _id: 'r1', items: [{ inputs: [{ name: 'gender', value: '1' }] }] }
      const changes = diffStudentCore(stringly, { gender: '1' }, { template: withOptions() })
      expect(changes).toEqual([
        { field: 'gender', from: '1 (stored as text, not a choice)', to: '1' }
      ])
    })

    it('settles once repaired, so a re-import does not churn', () => {
      const { doc } = applyToExistingCore(damaged(), { gender: '1' }, { template: withOptions() })
      expect(diffStudentCore(doc, { gender: '1' }, { template: withOptions() })).toEqual([])
    })

    it('leaves a genuinely scalar field alone', () => {
      const doc = { _id: 'r1', items: [{ inputs: [{ name: 'student_name', value: 'Amina' }] }] }
      expect(diffStudentCore(doc, { student_name: 'Amina' }, { template: withOptions() })).toEqual([])
      const applied = applyToExistingCore(doc, { student_name: 'Aminah' }, { template: withOptions() })
      expect(applied.doc.items[0].inputs[0].value).toBe('Aminah')
    })
  })

  // The live gap: 167 records were imported before the location input was written, and the update path
  // only ever wrote the MAPPED fields. Without these, a re-import cannot repair them at all -- and the
  // one that needs no field change is reported "already correct" over an empty location.
  describe('repairing a record whose location was never written', () => {
    const imported = () => ({
      _id: 'r1',
      location: {},
      items: [{
        inputs: [
          { name: 'gender', value: [{ name: '1', value: 'on' }, { name: '0', value: '' }] },
          { name: 'location', tagName: 'TANGY-LOCATION', value: [] }
        ]
      }]
    })

    it('writes the location input and the map on the UPDATE path', () => {
      const { doc } = applyToExistingCore(imported(), { gender: '1' }, { locationPath: path })
      expect(doc.items[0].inputs.find(i => i.name === 'location').value).toEqual([
        { level: 'Region', value: 'TZ54', label: 'Kaskazini Pemba' },
        { level: 'School', value: 'SKMMS265', label: 'BOPWE' }
      ])
      expect(doc.location).toEqual({ Region: 'TZ54', School: 'SKMMS265' })
    })

    it('counts an empty location as a change, so the record is not called already correct', () => {
      const changes = diffStudentCore(imported(), { gender: '1' }, { locationPath: path })
      expect(changes).toEqual([
        { field: 'location', from: '(empty)', to: 'Kaskazini Pemba > BOPWE' }
      ])
    })

    it('is unchanged once the location is already right, so a re-import settles', () => {
      const { doc } = applyToExistingCore(imported(), { gender: '1' }, { locationPath: path })
      expect(diffStudentCore(doc, { gender: '1' }, { locationPath: path })).toEqual([])
    })

    it('notices a map that drifted from the input', () => {
      const { doc } = applyToExistingCore(imported(), { gender: '1' }, { locationPath: path })
      doc.location = { Region: 'TZ54' }
      expect(diffStudentCore(doc, { gender: '1' }, { locationPath: path }).map(c => c.field)).toEqual(['location'])
    })
  })
})
