const {
  readGroups, findGrade, groupsForGrade, resolveGroup, formIdsForGroup
} = require('./curriculum-groups')

/**
 * Group resolution decides which class a child is assigned to; a wrong group is a valid document,
 * so these tests prove the resolver refuses rather than guesses. Ordering and "next" group are not tested.
 */

const list = () => ({
  locationsLevels: ['Grade', 'Group', 'Subject'],
  locations: {
    grade2: {
      id: 'grade2',
      label: 'Grade 2',
      children: {
        'grade2-awali': {
          id: 'grade2-awali',
          label: 'Awali',
          order: 10,
          intake: true,
          markerColor: '#FDB913',
          children: {
            Awali_Silabi: { id: 'Awali_Silabi', label: 'Awali Silabi', formId: 'form-silabi', children: {} },
            Awali_Maneno: { id: 'Awali_Maneno', label: 'Awali Maneno', formId: 'form-maneno', children: {} }
          }
        },
        'grade2-1herufi': {
          id: 'grade2-1herufi',
          label: '1 Herufi',
          order: 20,
          children: { H1: { id: 'H1', label: '1 Herufi', formId: 'form-h1', children: {} } }
        }
      }
    },
    // Same group labels, and deliberately the SAME formIds as grade 2 -- that is how the real list is,
    // and it is why every lookup is scoped to one grade.
    grade3: {
      id: 'grade3',
      label: 'Grade 3',
      children: {
        'grade3-awali': {
          id: 'grade3-awali',
          label: 'Awali',
          order: 10,
          intake: true,
          children: {
            '3Awali_Silabi': { id: '3Awali_Silabi', label: 'Awali Silabi', formId: 'form-silabi', children: {} }
          }
        }
      }
    }
  }
})

describe('curriculum-groups', () => {
  it('reads a healthy list with no problems', () => {
    const { grades, problems } = readGroups(list())
    expect(problems).toEqual([])
    expect(grades.map(grade => grade.id)).toEqual(['grade2', 'grade3'])
    expect(grades[0].groups.map(group => group.label)).toEqual(['Awali', '1 Herufi'])
  })

  it('carries a group\'s curricula, more than one where the group binds more than one', () => {
    const groups = readGroups(list())
    expect(formIdsForGroup(groups, 'grade2-awali')).toEqual(['form-silabi', 'form-maneno'])
    expect(formIdsForGroup(groups, 'grade2-1herufi')).toEqual(['form-h1'])
    expect(formIdsForGroup(groups, 'nope')).toEqual([])
  })

  it('finds a grade by node id or by label, case-insensitively', () => {
    const groups = readGroups(list())
    expect(findGrade(groups, 'grade2').label).toBe('Grade 2')
    expect(findGrade(groups, 'Grade 2').id).toBe('grade2')
    expect(findGrade(groups, '  Grade 2  ').id).toBe('grade2')
    expect(findGrade(groups, 'GRADE 2').id).toBe('grade2')
    expect(findGrade(groups, 'Standard II')).toBe(null)
    expect(findGrade(groups, '')).toBe(null)
  })

  it('lists a grade\'s groups the same way twice regardless of key order', () => {
    // `children` is an object collection and the location-list editor reorders it on save, so even a
    // display list cannot rely on key order.
    const scrambled = list()
    const groups = scrambled.locations.grade2.children
    scrambled.locations.grade2.children = {
      'grade2-1herufi': groups['grade2-1herufi'],
      'grade2-awali': groups['grade2-awali']
    }
    expect(groupsForGrade(readGroups(scrambled), 'grade2').map(group => group.label))
      .toEqual(['Awali', '1 Herufi'])
  })

  describe('resolveGroup', () => {
    it('resolves by node id', () => {
      const result = resolveGroup(readGroups(list()), 'Grade 2', 'grade2-awali')
      expect(result.group.id).toBe('grade2-awali')
    })

    it('resolves by label within the row\'s grade', () => {
      const groups = readGroups(list())
      expect(resolveGroup(groups, 'Grade 2', 'Awali').group.id).toBe('grade2-awali')
      // The same label under a different grade must resolve to that grade's group, not grade 2's.
      expect(resolveGroup(groups, 'Grade 3', 'Awali').group.id).toBe('grade3-awali')
    })

    it('tolerates case and surrounding space in the group label', () => {
      const groups = readGroups(list())
      expect(resolveGroup(groups, 'Grade 2', '  awali ').group.id).toBe('grade2-awali')
    })

    it('refuses a group that belongs to another grade rather than resolving it', () => {
      const result = resolveGroup(readGroups(list()), 'Grade 3', 'grade2-1herufi')
      expect(result.group).toBeUndefined()
      expect(result.error.code).toBe('GROUP_NOT_FOUND')
    })

    it('refuses an unknown grade', () => {
      expect(resolveGroup(readGroups(list()), 'Standard II', 'Awali').error.code).toBe('GRADE_NOT_FOUND')
    })

    it('refuses an unknown group, and says what the grade does have', () => {
      const result = resolveGroup(readGroups(list()), 'Grade 2', 'Trigonometry')
      expect(result.error.code).toBe('GROUP_NOT_FOUND')
      expect(result.error.message).toContain('Awali')
    })

    it('refuses a blank group instead of choosing a default', () => {
      const groups = readGroups(list())
      for (const blank of ['', '   ', null, undefined]) {
        expect(resolveGroup(groups, 'Grade 2', blank).error.code).toBe('GROUP_REQUIRED')
      }
    })

    it('refuses an ambiguous label instead of picking one', () => {
      const ambiguous = list()
      ambiguous.locations.grade2.children['grade2-awali-again'] = {
        id: 'grade2-awali-again',
        label: 'Awali',
        order: 15,
        children: { X: { id: 'X', label: 'X', formId: 'form-x', children: {} } }
      }
      const groups = readGroups(ambiguous)
      const result = resolveGroup(groups, 'Grade 2', 'Awali')
      expect(result.group).toBeUndefined()
      expect(result.error.code).toBe('GROUP_AMBIGUOUS')
      // ...but naming it by id still works, which is why the id wins over the label.
      expect(resolveGroup(groups, 'Grade 2', 'grade2-awali').group.id).toBe('grade2-awali')
    })
  })

  describe('problems', () => {
    const codesOf = groups => groups.problems.map(problem => problem.code)

    it('reports two groups of one grade sharing a label', () => {
      const broken = list()
      broken.locations.grade2.children['grade2-1herufi'].label = 'Awali'
      expect(codesOf(readGroups(broken))).toContain('DUPLICATE_GROUP_LABEL')
    })

    it('reports a group that binds no curriculum', () => {
      const broken = list()
      broken.locations.grade2.children['grade2-1herufi'].children = {}
      expect(codesOf(readGroups(broken))).toContain('GROUP_HAS_NO_SUBJECT')
    })

    it('reports a subject with no formId', () => {
      const broken = list()
      delete broken.locations.grade2.children['grade2-1herufi'].children.H1.formId
      expect(codesOf(readGroups(broken))).toContain('SUBJECT_HAS_NO_FORM')
    })

    it('reports a grade with no groups at all', () => {
      const broken = list()
      broken.locations.grade3.children = {}
      expect(codesOf(readGroups(broken))).toContain('GRADE_HAS_NO_GROUPS')
    })

    it('reads a Grade -> Subject list as one unnamed group per grade holding all its subjects', () => {
      const gradeSubject = {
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
      }
      const groups = readGroups(gradeSubject)
      expect(groups.problems).toEqual([])
      expect(groups.grades[0].groups).toHaveLength(1)
      expect(groups.grades[0].groups[0]).toMatchObject({ id: 'grade2', label: '', formIds: ['form-reading', 'form-math'] })
      expect(resolveGroup(groups, 'Grade 2', '').group.id).toBe('grade2')
    })

    it('says so when handed a list whose second level is neither Group nor Subject', () => {
      const odd = { locationsLevels: ['Grade', 'Section', 'Subject'], locations: {} }
      expect(codesOf(readGroups(odd))).toContain('LIST_NOT_GROUPED')
    })

    it('does NOT complain about a missing order or intake -- those are content\'s business', () => {
      const noOrder = list()
      for (const group of Object.values(noOrder.locations.grade2.children)) {
        delete group.order
        delete group.intake
      }
      const groups = readGroups(noOrder)
      expect(groups.problems).toEqual([])
      // And resolution is unaffected: a deployment of parallel subjects has no order at all.
      expect(resolveGroup(groups, 'Grade 2', 'Awali').group.id).toBe('grade2-awali')
    })

    it('survives an empty or absent list without throwing', () => {
      expect(readGroups(undefined).grades).toEqual([])
      expect(readGroups({}).grades).toEqual([])
      expect(resolveGroup(readGroups({}), 'grade2', 'x').error.code).toBe('GRADE_NOT_FOUND')
    })
  })
})
