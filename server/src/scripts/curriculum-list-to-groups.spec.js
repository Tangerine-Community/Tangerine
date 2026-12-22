const { toGroupedList } = require('./curriculum-list-to-groups')
const { readGroups } = require('../modules/roster/services/curriculum-groups')

function gradeSubjectList () {
  return {
    name: 'Class Curriculum List',
    locationsLevels: ['Grade', 'Subject'],
    metadata: { Subject: [{ id: 'formId_meta', label: 'Form ID', variableName: 'formId', type: 'text', requiredField: false }] },
    locations: {
      grade2: {
        id: 'grade2', label: 'Grade 2', level: 'Grade', parent: 'root',
        children: {
          math: { id: 'math', label: 'Mathematics', level: 'Subject', parent: 'grade2', children: {}, formId: 'form-m2' }
        }
      },
      grade3: {
        id: 'grade3', label: 'Grade 3', level: 'Grade', parent: 'root',
        children: {
          english: { id: 'english', label: 'English', level: 'Subject', parent: 'grade3', children: {}, data: { formId: 'form-e3' } },
          math: { id: 'math', label: 'Mathematics', level: 'Subject', parent: 'grade3', children: {}, formId: 'form-m3' }
        }
      }
    }
  }
}

describe('toGroupedList', () => {
  test('the roster reads the Grade -> Subject list it starts from without asking for a group level', () => {
    const codes = readGroups(gradeSubjectList()).problems.map(p => p.code)
    expect(codes).not.toContain('LIST_NOT_GROUPED')
  })

  test('the converted list is read by the roster as one group per subject, with no problems', () => {
    const { grades, problems } = readGroups(toGroupedList(gradeSubjectList()))
    expect(problems).toEqual([])
    const grade3 = grades.find(g => g.id === 'grade3')
    expect(grade3.groups.map(g => [g.id, g.label, g.formIds])).toEqual(expect.arrayContaining([
      ['grade3-english', 'English', ['form-e3']],
      ['grade3-math', 'Mathematics', ['form-m3']]
    ]))
    expect(grade3.groups).toHaveLength(2)
  })

  test('grade ids, subject ids and formIds are kept, so existing classes still resolve', () => {
    const out = toGroupedList(gradeSubjectList())
    expect(out.locationsLevels).toEqual(['Grade', 'Group', 'Subject'])
    expect(Object.keys(out.locations)).toEqual(['grade2', 'grade3'])
    const subject = out.locations.grade3.children['grade3-math'].children.math
    expect(subject).toMatchObject({ id: 'math', label: 'Mathematics', level: 'Subject', parent: 'grade3-math', formId: 'form-m3' })
    expect(out.locations.grade3.children['grade3-math']).toMatchObject({ level: 'Group', parent: 'grade3' })
  })

  test('a formId kept only under data is copied to the subject node', () => {
    const subject = toGroupedList(gradeSubjectList()).locations.grade3.children['grade3-english'].children.english
    expect(subject.formId).toBe('form-e3')
  })

  test('a list that already has groups comes back unchanged', () => {
    const grouped = toGroupedList(gradeSubjectList())
    expect(toGroupedList(grouped)).toEqual(grouped)
  })

  test('the input is not modified', () => {
    const input = gradeSubjectList()
    const before = JSON.stringify(input)
    toGroupedList(input)
    expect(JSON.stringify(input)).toBe(before)
  })
})
