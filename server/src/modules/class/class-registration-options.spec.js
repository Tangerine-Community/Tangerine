const fs = require('fs')
const path = require('path')

const FORMS = [path.join(__dirname, 'class-registration/form.html')]
  .concat((process.env.EXTRA_CLASS_REGISTRATION_FORMS || '').split(',').filter(Boolean))

/**
 * Pull `function curriculumOptions(...) {...}` out of a form.html and return it as a callable.
 * @param {string} file path to the form.html
 * @returns {Function}
 */
function loadCurriculumOptions (file) {
  const html = fs.readFileSync(file, 'utf8')
  const start = html.indexOf('function curriculumOptions(')
  if (start < 0) throw new Error(`curriculumOptions not found in ${file}`)
  let depth = 0
  let end = html.indexOf('{', start)
  for (; end < html.length; end++) {
    if (html[end] === '{') depth++
    if (html[end] === '}' && --depth === 0) break
  }
  return new Function(`${html.slice(start, end + 1)}; return curriculumOptions;`)()
}

const subject = (id, label, formId) => ({ id, label, level: 'Subject', children: {}, formId })

describe.each(FORMS)('Add Class curriculum options in %s', (file) => {
  const curriculumOptions = loadCurriculumOptions(file)

  test('a Grade -> Subject grade lists its subjects', () => {
    const grade = { id: 'grade3', children: { math: subject('math', 'Mathematics', 'form-m'), english: subject('english', 'English', 'form-e') } }
    expect(curriculumOptions(grade)).toEqual([
      { formId: 'form-m', label: 'Mathematics', groupId: '' },
      { formId: 'form-e', label: 'English', groupId: '' }
    ])
  })

  test('a Grade -> Group -> Subject grade lists the subjects inside its groups', () => {
    const grade = {
      id: 'grade3',
      children: {
        'grade3-math': { id: 'grade3-math', label: 'Mathematics', level: 'Group', children: { math: subject('math', 'Mathematics', 'form-m') } },
        'grade3-lang': { id: 'grade3-lang', label: 'Language', level: 'Group', children: { reading: subject('reading', 'Reading', 'form-r'), writing: subject('writing', 'Writing', 'form-w') } }
      }
    }
    expect(curriculumOptions(grade)).toEqual([
      { formId: 'form-m', label: 'Mathematics', groupId: 'grade3-math' },
      { formId: 'form-r', label: 'Reading', groupId: 'grade3-lang' },
      { formId: 'form-w', label: 'Writing', groupId: 'grade3-lang' }
    ])
  })

  test('a subject name used by two groups is shown with its group name', () => {
    const grade = {
      id: 'grade3',
      children: {
        a: { id: 'a', label: 'Group A', level: 'Group', children: { math: subject('math', 'Mathematics', 'form-ma') } },
        b: { id: 'b', label: 'Group B', level: 'Group', children: { math: subject('math', 'Mathematics', 'form-mb') } }
      }
    }
    expect(curriculumOptions(grade).map(o => o.label)).toEqual(['Group A – Mathematics', 'Group B – Mathematics'])
  })

  test('a formId kept under data is used, and a subject with no formId is left out', () => {
    const grade = { id: 'g', children: { x: { id: 'x', label: 'X', children: {}, data: { formId: 'form-x' } }, y: subject('y', 'Y', '') } }
    expect(curriculumOptions(grade)).toEqual([{ formId: 'form-x', label: 'X', groupId: '' }])
  })

  test('a form listed twice in one grade is offered once', () => {
    const grade = {
      id: 'g',
      children: {
        a: { id: 'a', label: 'A', level: 'Group', children: { m: subject('m', 'Math', 'form-m') } },
        b: { id: 'b', label: 'B', level: 'Group', children: { m: subject('m', 'Math', 'form-m') } }
      }
    }
    expect(curriculumOptions(grade).map(o => o.formId)).toEqual(['form-m'])
  })

  test('no grade gives no options', () => {
    expect(curriculumOptions(undefined)).toEqual([])
  })

  test('the shared-attendance box says it means one daily attendance for all ticked subjects', () => {
    const html = fs.readFileSync(file, 'utf8')
    const box = html.match(/<tangy-checkbox name="ignoreCurriculumsForTracking"[\s\S]*?<\/tangy-checkbox>/)
    expect(box).not.toBeNull()
    expect(box[0]).toContain('Use daily attendance for all selected subjects (once a day)')
    expect(box[0]).toContain('Leaving it unchecked means you collect attendance for each subject separately.')
  })
})
