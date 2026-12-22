const { normalizeName, fullName, findDuplicates } = require('./student-duplicates')

const row = (over = {}) => Object.assign({
  sourcedId: 'SIS-1', student_name: 'Amina', student_surname: 'Yusuf', school: 'SCH-1', section: '6B'
}, over)

const codes = list => list.map(e => e.code)

describe('normalizeName', () => {
  it('folds case, strips diacritics and collapses whitespace', () => {
    expect(normalizeName('  Zaïnabu   ALÍ ')).toBe('zainabu ali')
    expect(normalizeName('Zainabu Ali')).toBe('zainabu ali')
  })

  it('does NOT reorder words', () => {
    // "Amina Yusuf" vs "Yusuf Amina" may be a surname-first convention or two children. A matcher
    // cannot tell, so it must not decide.
    expect(normalizeName('Amina Yusuf')).not.toBe(normalizeName('Yusuf Amina'))
  })

  it('handles absent values', () => {
    expect(normalizeName(undefined)).toBe('')
    expect(normalizeName(null)).toBe('')
  })
})

describe('fullName', () => {
  it('joins the name parts in file order', () => {
    expect(fullName({ student_name: 'Amina', middle_name: 'B', student_surname: 'Yusuf' })).toBe('amina b yusuf')
  })
})

describe('hard rules -- blocking', () => {
  it('refuses one sourcedId on two rows', () => {
    const { errors } = findDuplicates([row(), row({ student_name: 'Juma' })])
    expect(codes(errors)).toEqual(['DUPLICATE_SIS_ID'])
    expect(errors[0].message).toMatch(/lines 1 and 2/)
  })

  it('refuses one student_num twice in the same school', () => {
    const { errors } = findDuplicates([
      row({ student_num: '12' }),
      row({ sourcedId: 'SIS-2', student_num: '12' })
    ])
    expect(codes(errors)).toEqual(['DUPLICATE_STUDENT_NUM'])
  })

  it('allows the same student_num in two different schools', () => {
    // Schools legitimately number their own registers from 1.
    const { errors } = findDuplicates([
      row({ student_num: '1', school: 'SCH-1' }),
      row({ sourcedId: 'SIS-2', student_num: '1', school: 'SCH-2' })
    ])
    expect(errors).toEqual([])
  })

  it('refuses a student_num already used at that school by a different child', () => {
    const { errors } = findDuplicates([row({ sourcedId: 'SIS-NEW', student_num: '12' })], {
      existing: [{ _id: 'core-1', sisId: 'SIS-OLD', student_num: '12', school: 'SCH-1' }]
    })
    expect(codes(errors)).toEqual(['DUPLICATE_STUDENT_NUM'])
  })

  it('does not flag a re-import of the same child as a duplicate number', () => {
    const { errors } = findDuplicates([row({ sourcedId: 'SIS-1', student_num: '12' })], {
      existing: [{ _id: 'core-1', sisId: 'SIS-1', student_num: '12', school: 'SCH-1' }]
    })
    expect(errors).toEqual([])
  })
})

describe('soft rule -- warning, never a refusal', () => {
  it('warns on the same name in the same section', () => {
    const { errors, warnings } = findDuplicates([
      row({ birthDate: '2015-03-01' }),
      row({ sourcedId: 'SIS-2', birthDate: '2015-04-01' })
    ])
    expect(codes(warnings)).toEqual(['POSSIBLE_DUPLICATE_STUDENT'])
    // In populations with few distinct names a refusal would block legitimate imports.
    expect(errors).toEqual([])
  })

  it('does not warn across different sections', () => {
    const { warnings } = findDuplicates([row(), row({ sourcedId: 'SIS-2', section: '6C' })])
    expect(warnings).toEqual([])
  })

  it('does not warn when the dates of birth are far apart', () => {
    const { warnings } = findDuplicates([
      row({ birthDate: '2010-01-01' }),
      row({ sourcedId: 'SIS-2', birthDate: '2015-01-01' })
    ], { birthDateToleranceDays: 365 })
    expect(warnings).toEqual([])
  })

  it('still warns when the dates of birth are missing', () => {
    // A file with no birthDate column would otherwise report no possible duplicates at all.
    const { warnings } = findDuplicates([row(), row({ sourcedId: 'SIS-2' })])
    expect(codes(warnings)).toEqual(['POSSIBLE_DUPLICATE_STUDENT'])
  })

  it('warns against a student already in the roster with a different sourcedId', () => {
    const { warnings } = findDuplicates([row({ sourcedId: 'SIS-NEW' })], {
      existing: [{ _id: 'core-1', sisId: 'SIS-OLD', name: 'Amina Yusuf', section: '6B' }]
    })
    expect(codes(warnings)).toEqual(['POSSIBLE_DUPLICATE_STUDENT'])
    expect(warnings[0].message).toContain('core-1')
  })

  it('does not warn when the stored student IS this row', () => {
    const { warnings } = findDuplicates([row({ sourcedId: 'SIS-1' })], {
      existing: [{ _id: 'core-1', sisId: 'SIS-1', name: 'Amina Yusuf', section: '6B' }]
    })
    expect(warnings).toEqual([])
  })

  it('ignores a row with no name at all', () => {
    const { warnings } = findDuplicates([
      { sourcedId: 'A', section: '6B' }, { sourcedId: 'B', section: '6B' }
    ])
    expect(warnings).toEqual([])
  })

  it('reports each pair once, not twice', () => {
    const { warnings } = findDuplicates([row(), row({ sourcedId: 'SIS-2' })])
    expect(warnings).toHaveLength(1)
  })
})

describe('what an operator is told', () => {
  // A finding used to say "rows 1 and 2" while the report column beside it said "Sheet1:3", because the
  // sentence counted data rows and the column used `_sourceLine`. An operator then edits the wrong line.
  it('names the line in the spreadsheet, not the ordinal of the data row', () => {
    const { errors } = findDuplicates([
      { sourcedId: 'SIS-1', student_name: 'Halima Said', _sourceLine: 2 },
      { sourcedId: 'SIS-1', student_name: 'Halima Said', _sourceLine: 3 }
    ])
    expect(errors[0].message).toContain('lines 2 and 3')
    expect(errors[0].message).not.toContain('rows 1 and 2')
  })

  it('falls back to the row ordinal when the file carried no line numbers', () => {
    const { errors } = findDuplicates([{ sourcedId: 'SIS-1' }, { sourcedId: 'SIS-1' }])
    expect(errors[0].message).toContain('lines 1 and 2')
  })

  it('reports the name as it was written, not the matching key', () => {
    const { warnings } = findDuplicates([
      { sourcedId: 'A', student_name: 'Halima', student_surname: 'Saïd', section: '6B', _sourceLine: 2 },
      { sourcedId: 'B', student_name: 'Halima', student_surname: 'Said', section: '6B', _sourceLine: 3 }
    ])
    expect(warnings).toHaveLength(1)
    expect(warnings[0].value).toBe('Halima Said')
  })

  it('still MATCHES case- and diacritic-insensitively while displaying the source spelling', () => {
    const { warnings } = findDuplicates([
      { sourcedId: 'A', student_name: 'HALIMA SAÏD', section: '6B' },
      { sourcedId: 'B', student_name: 'halima said', section: '6B' }
    ])
    expect(warnings).toHaveLength(1)
    expect(warnings[0].value).toBe('halima said')
  })
})

describe('age, which is a number of years and not a date', () => {
  const named = (extra) => ({ sourcedId: 'X', student_name: 'Halima Said', section: '6B', ...extra })

  it('does not warn when two same-named rows are years apart in age', () => {
    const { warnings } = findDuplicates([
      named({ sourcedId: 'A', age: '11' }), named({ sourcedId: 'B', age: '7' })
    ])
    expect(warnings).toEqual([])
  })

  it('warns when they are the same age', () => {
    const { warnings } = findDuplicates([
      named({ sourcedId: 'A', age: '11' }), named({ sourcedId: 'B', age: '11' })
    ])
    expect(warnings).toHaveLength(1)
    expect(warnings[0].message).toContain('both aged 11')
  })

  it('still warns one year apart -- a whole-number age recorded on two days legitimately differs', () => {
    const { warnings } = findDuplicates([
      named({ sourcedId: 'A', age: '11' }), named({ sourcedId: 'B', age: '12' })
    ])
    expect(warnings).toHaveLength(1)
  })

  it('does not claim dates of birth were compared when the file has none', () => {
    const { warnings } = findDuplicates([named({ sourcedId: 'A' }), named({ sourcedId: 'B' })])
    expect(warnings[0].message).not.toContain('dates of birth within')
    expect(warnings[0].message).toContain('neither has an age or a date of birth')
  })

  it('prefers birthDate when both rows have one, ignoring age', () => {
    const { warnings } = findDuplicates([
      named({ sourcedId: 'A', birthDate: '2015-01-01', age: '11' }),
      named({ sourcedId: 'B', birthDate: '2015-02-01', age: '7' })
    ])
    expect(warnings).toHaveLength(1)
    expect(warnings[0].message).toContain('dates of birth within 365 days')
  })

  it('treats an unparseable age as absent rather than as zero', () => {
    // "P4" must not become 0 and match every other unparseable row at that name.
    const { warnings } = findDuplicates([
      named({ sourcedId: 'A', age: 'P4' }), named({ sourcedId: 'B', age: '11' })
    ])
    expect(warnings).toHaveLength(1)
    expect(warnings[0].message).toContain('neither has an age')
  })

  it('narrows against a student already in the roster by age', () => {
    const { warnings } = findDuplicates([named({ sourcedId: 'NEW', age: '11' })], {
      existing: [{ _id: 'core-1', sisId: 'OLD', name: 'Halima Said', section: '6B', age: '6' }]
    })
    expect(warnings).toEqual([])
  })
})

describe('a row that already exists is an update, not a candidate duplicate', () => {
  const stored = (over = {}) => Object.assign(
    { _id: 'core-a', sisId: 'SIS-A', name: 'Asma Salmin Issa', section: '' }, over)

  it('does not tell a matched row it might become a second record', () => {
    // The row matches core-a by sourcedId, but core-b shares its name. Warning against core-b claimed a
    // second record would be created -- impossible for a row that is being updated.
    const { warnings } = findDuplicates(
      [{ sourcedId: 'SIS-A', student_name: 'Asma Salmin Issa', _sourceLine: 58 }],
      { existing: [stored(), stored({ _id: 'core-b', sisId: 'SIS-B' })] }
    )
    expect(warnings).toEqual([])
  })

  it('does not re-flag two same-named children the roster already holds separately', () => {
    const { warnings } = findDuplicates([
      { sourcedId: 'SIS-A', student_name: 'Asma Salmin Issa', _sourceLine: 58 },
      { sourcedId: 'SIS-B', student_name: 'Asma Salmin Issa', _sourceLine: 59 }
    ], { existing: [stored(), stored({ _id: 'core-b', sisId: 'SIS-B' })] })
    expect(warnings).toEqual([])
  })

  it('STILL flags a genuinely new row that looks like a stored child', () => {
    // The protection must not extend to unknown sourcedIds -- that is the case the rule exists for.
    const { warnings } = findDuplicates(
      [{ sourcedId: 'SIS-NEW', student_name: 'Asma Salmin Issa', _sourceLine: 60 }],
      { existing: [stored()] }
    )
    expect(codes(warnings)).toEqual(['POSSIBLE_DUPLICATE_STUDENT'])
  })

  it('STILL flags two same-named NEW rows in one file', () => {
    const { warnings } = findDuplicates([
      { sourcedId: 'SIS-NEW-1', student_name: 'Asma Salmin Issa' },
      { sourcedId: 'SIS-NEW-2', student_name: 'Asma Salmin Issa' }
    ])
    expect(warnings).toHaveLength(1)
  })
})
