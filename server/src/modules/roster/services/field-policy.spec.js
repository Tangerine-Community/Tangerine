const { templateFieldPolicy, policyConflicts, splitRow } = require('./field-policy')

const template = (...names) => ({ items: [{ inputs: names.map(name => ({ name, value: '' })) }] })

/**
 * The split comes from the group's own templates, never from a hardcoded list in code
 * (identity fields differ by deployment: `dob`, `birthDate`, `age`).
 */
describe('templateFieldPolicy', () => {
  it('takes the core from the identity template and the annex from the contact template', () => {
    const { core, annex } = templateFieldPolicy(template('student_name', 'dob', 'gender'), template('phone'))
    expect(core).toEqual(expect.arrayContaining(['student_name', 'dob', 'gender']))
    expect(annex).toEqual(['phone'])
  })

  it('always accepts `school`, which places the record whether or not the form collects it', () => {
    expect(templateFieldPolicy(template('student_name'), null).core).toContain('school')
  })

  it('never accepts the inputs the importers write themselves', () => {
    // `location` is set from the school code, `classId` by the class import. A file column naming either
    // would move a child or enrol her behind the importer's back.
    const { core, annex } = templateFieldPolicy(
      template('student_name', 'location', 'classId'), template('phone', 'location', 'classId'))
    expect(core).not.toContain('location')
    expect(core).not.toContain('classId')
    expect(annex).toEqual(['phone'])
  })

  it('ignores an input with no name', () => {
    expect(templateFieldPolicy(template('student_name', ''), null).core).not.toContain('')
  })

  it('has an empty annex when the group keeps no contact form', () => {
    expect(templateFieldPolicy(template('student_name'), null).annex).toEqual([])
  })
})

describe('policyConflicts', () => {
  it('names a field declared in both lists', () => {
    // "Identity in the core, contact in the annex" cannot be true of one field.
    expect(policyConflicts({ core: ['a', 'phone'], annex: ['phone'] })).toEqual(['phone'])
  })

  it('is empty for a clean policy', () => {
    expect(policyConflicts({ core: ['a'], annex: ['b'] })).toEqual([])
  })
})

describe('splitRow', () => {
  const POLICY = { core: ['student_name', 'middle_name'], annex: ['guardian_phone'] }
  const row = {
    sourcedId: 'SIS-1', status: 'active', _sourceLine: 7,
    student_name: 'Amina', guardian_phone: '0777', favourite_colour: 'blue', middle_name: ''
  }

  it('splits by the policy', () => {
    const { core, annex } = splitRow(row, POLICY)
    expect(core).toEqual({ student_name: 'Amina' })
    expect(annex).toEqual({ guardian_phone: '0777' })
  })

  it('reports a field the policy does not cover, so no column becomes data by accident', () => {
    expect(splitRow(row, POLICY).notInPolicy).toEqual(['favourite_colour'])
  })

  it('never reports structural keys as unpolicied', () => {
    // A report full of warnings about `sourcedId` trains an operator to ignore the ones that matter.
    expect(splitRow(row, POLICY).notInPolicy).not.toContain('sourcedId')
    expect(splitRow(row, POLICY).notInPolicy).not.toContain('_sourceLine')
  })

  it('drops empty values, so a partial file cannot erase a correct name', () => {
    expect(splitRow(row, POLICY).core.middle_name).toBeUndefined()
    expect(splitRow({ student_name: null }, POLICY).core).toEqual({})
  })

  it('puts a field declared in both lists on the core', () => {
    const policy = { core: ['phone'], annex: ['phone'] }
    expect(splitRow({ phone: '1' }, policy)).toMatchObject({ core: { phone: '1' }, annex: {} })
  })

  /**
   * The third channel: `startingGroup` is data written to the document, not a form input, so it is in
   * neither policy list; left out, it would be dropped as `notInPolicy`.
   */
  describe('import-owned keys', () => {
    it('routes startingGroup to `owned`, never to core, annex or notInPolicy', () => {
      const result = splitRow({ student_name: 'Amina', startingGroup: 'grade2-silabi' }, POLICY)

      expect(result.owned).toEqual({ startingGroup: 'grade2-silabi' })
      expect(result.core.startingGroup).toBeUndefined()
      expect(result.annex.startingGroup).toBeUndefined()
      expect(result.notInPolicy).toEqual([])
    })

    it('cannot be captured by a template that declares an input of the same name', () => {
      // Otherwise it would become a form field that silently does nothing.
      const policy = { core: ['startingGroup'], annex: [] }

      expect(splitRow({ startingGroup: 'grade2-silabi' }, policy)).toMatchObject({
        core: {}, owned: { startingGroup: 'grade2-silabi' }
      })
    })

    it('is absent from `owned` when the row does not carry it', () => {
      expect(splitRow({ student_name: 'Amina' }, POLICY).owned).toEqual({})
    })
  })
})
