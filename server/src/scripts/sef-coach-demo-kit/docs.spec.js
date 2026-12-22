const { buildPlan } = require('./plan')
const docs = require('./docs')

const plan = buildPlan({ teachers: 5, coaches: 1, seed: 1 })
const AT = 1790000000000
const template = () => ({
  response: { _rev: '1-x', items: [{ inputs: [{ name: 'x_score', value: '' }, { name: 'x_score_percent', value: '' }, { name: 'x_score_denominator', value: '' }] }] },
  log: {
    _rev: '1-x', itemId: 'x',
    items: [{ inputs: ['timestamp', 'studentId', 'studentName', 'classId', 'className', 'gradeId', 'gradeLabel', 'curriculumId',
      'sourceCurriculumId', 'destinationCurriculumId', 'destinationCurriculumLabel', 'sourceCurriculumLabel', 'score', 'numerator',
      'denominator', 'percentage', 'startDatetime', 'lastModified', 'sourceResponseId'].map((name) => ({ name, value: '' })) }]
  }
})
const input = (d, n) => d.items.flatMap((i) => i.inputs).find((i) => i.name === n).value
const studentCore = { _id: 'sid-1', items: [{ inputs: [{ name: 'student_name', value: 'Demo Child' }] }] }
const klass = { _id: 'class-1', location: { School: 'SKDM01' }, gradeNodeId: 'grade2', items: [{ inputs: [{ name: 'class_name', value: 'Grade 2 A' }] }] }
const klass2 = { _id: 'class-2', location: { School: 'SKDM01' }, gradeNodeId: 'grade2', groupNodeId: 'grade2-2herufi', items: [{ inputs: [{ name: 'class_name', value: 'Grade 2 B' }] }] }
const evalArgs = { student: plan.students[0], klass, studentCore, teacherProfileId: 'tp-1', formId: 'form-a', score: 85, at: AT }

describe('demo-kit docs builders', () => {
  it('orgRows chains region > district > shehia > school, teachers only on request', () => {
    const rows = docs.orgRows(plan, {})
    const types = rows.map((r) => r.type)
    expect(types.slice(0, 3)).toEqual(['region', 'district', 'shehia'])
    expect(rows.filter((r) => r.type === 'shehia')).toHaveLength(plan.locations.shehias.length)
    expect(rows.some((r) => r.type === 'ward')).toBe(false)
    expect(rows.filter((r) => r.type === 'school')).toHaveLength(5)
    expect(rows.some((r) => r.type === 'teacher')).toBe(false)
    expect(rows.find((r) => r.sourcedId === 'DEMO-D1').parentSourcedId).toBe('DEMO-R1')
    expect(rows.find((r) => r.type === 'school').parentSourcedId).toBe('DEMO-S1')
    const withT = docs.orgRows(plan, { withTeachers: true })
    const t = withT.find((r) => r.sourcedId === 'teacher_01')
    expect(t).toMatchObject({ type: 'teacher', parentSourcedId: plan.teachers[0].schoolId })
  })

  it('teacher, coach and student rows follow the import shapes', () => {
    const t = plan.teachers[0]
    expect(docs.teacherRows(plan)[0]).toEqual({
      sourcedId: t.username, name: t.name, first_name: t.name.split(' ')[0], last_name: t.name.split(' ').slice(1).join(' '),
      gender: t.gender === 'Female' ? '1' : '0', school: t.schoolId, teacher_no: t.username, phone: t.phone, username: t.username
    })
    const c = plan.coaches[0]
    expect(docs.coachRows(plan)[0]).toMatchObject({ sourcedId: 'coach_01', school: c.schoolIds[0], username: 'coach_01', teacher_no: 'coach_01' })
    const s = plan.students[0]
    expect(docs.studentRows(plan)[0]).toEqual({
      sourcedId: s.sourcedId, student_name: s.name, gender: s.gender, grade: s.grade, section: 'A', age: '', school: s.schoolId,
      startingGroup: s.awaliGroupNode
    })
    expect(docs.studentRows(plan)).toHaveLength(50)
  })

  it('teacher and coach rows use the profile form option codes: 1 for Female, 0 for Male', () => {
    const rows = [...docs.teacherRows(plan), ...docs.coachRows(plan)]
    const people = [...plan.teachers, ...plan.coaches]
    rows.forEach((r, i) => expect(r.gender).toBe(people[i].gender === 'Female' ? '1' : '0'))
    expect(new Set(rows.map((r) => r.gender))).toEqual(new Set(['0', '1']))
  })

  it('teacher and coach rows carry first_name and last_name that join back to name', () => {
    const rows = [...docs.teacherRows(plan), ...docs.coachRows(plan)]
    expect(rows).toHaveLength(plan.teachers.length + plan.coaches.length)
    rows.forEach((r) => {
      expect(r.first_name).not.toBe('')
      expect(r.last_name).not.toBe('')
      expect(`${r.first_name} ${r.last_name}`).toBe(r.name)
    })
  })

  it('classRows gives six groups per teacher', () => {
    const rows = docs.classRows(plan)
    expect(rows).toHaveLength(30)
    const t = plan.teachers[0]
    expect(rows.filter((r) => r.teacher === t.username).map((r) => r.group)).toEqual(
      ['awali-silabi', 'awali-maneno', '1herufi', '2herufi', '3kusimbua', '4kusimbua'].map((g) => `${t.grade}-${g}`))
    expect(rows[0]).toEqual({ school: t.schoolId, teacher: t.username, grade: t.grade, stream: 'A', group: `${t.grade}-awali-silabi` })
  })

  it('evalDocs stamps the target group and the student on a copied response', () => {
    const tpl = template()
    tpl.response.items[0].inputs.push({ name: 'currStudentName', value: '' })
    const { response, log } = docs.evalDocs({ ...evalArgs, template: tpl, groupId: 'group-target' })
    expect(response.groupId).toBe('group-target')
    expect(log.groupId).toBe('group-target')
    expect(input(response, 'currStudentName')).toBe('Demo Child')
  })

  it('evalDocs writes the score, the move and the log id; the template is reusable', () => {
    const tpl = template()
    const moved = docs.evalDocs({ ...evalArgs, template: tpl, moveTo: 'form-b' })
    expect(input(moved.log, 'destinationCurriculumId')).toBe('form-b')
    expect(input(moved.log, 'curriculumId')).toBe('form-a')
    expect(moved.log.curriculumId).toBe('form-a')
    expect(moved.log._id).toBe('student-log_sid-1_form-a_x')
    expect(input(moved.response, 'x_score_percent')).toBe(85)
    expect(input(moved.response, 'x_score_denominator')).toBe(100)
    expect(input(moved.log, 'sourceResponseId')).toBe(moved.response._id)
    expect(moved.log.studentId).toBe('sid-1')
    expect(moved.log.accessUserIds).toEqual(['tp-1'])
    expect(moved.response.classId).toBe('class-1')
    const stay = docs.evalDocs({ ...evalArgs, template: tpl })
    expect(input(stay.log, 'destinationCurriculumId')).toBe('form-a')
    expect(input(stay.log, 'curriculumId')).toBe('form-a')
    expect(moved.response._rev).toBeUndefined()
    expect(moved.log._rev).toBeUndefined()
    expect(tpl.log._id).toBeUndefined() // not mutated
    expect(input(tpl.response, 'x_score_percent')).toBe('')
    expect(docs.evalDocs({ ...evalArgs, template: tpl, moveTo: 'form-b' }).response._id).toBe(moved.response._id) // deterministic
  })

  it('placementDoc follows the app shape', () => {
    const d = docs.placementDoc({ student: studentCore, fromClass: klass, toClass: klass2, teacherProfileIds: ['tp-1'], at: AT, seq: 3 })
    expect(d._id).toBe(`placement-log_sid-1_${AT}_3`)
    expect(d).toMatchObject({ type: 'placement-log', form: { id: 'placement-log' }, studentId: 'sid-1', fromClassId: 'class-1',
      toClassId: 'class-2', groupNodeId: 'grade2-2herufi', at: AT, timestamp: AT, accessUserIds: ['tp-1'], demoSeed: 'demo-kit' })
    expect(input(d, 'fromClassId')).toBe('class-1')
    expect(input(d, 'toClassId')).toBe('class-2')
    expect(input(d, 'groupNodeId')).toBe('grade2-2herufi')
  })

  it('usageDocs makes session, activity-view and report-view per day', () => {
    const out = docs.usageDocs({ teacherProfileId: 'tp-1', location: { School: 'SKDM01' }, days: [1, 5, 9], now: AT })
    expect(out).toHaveLength(9)
    out.forEach((d) => {
      expect(d.location).toEqual({ School: 'SKDM01' })
      expect(d.demoSeed).toBe('demo-kit')
      expect(d.type).toBe('usage-log')
    })
    const sessions = out.filter((d) => d.eventType === 'session')
    expect(sessions).toHaveLength(3)
    sessions.forEach((d) => {
      expect(d.complete).toBe(true)
      expect(input(d, 'seconds')).toBeGreaterThanOrEqual(300)
      expect(input(d, 'seconds')).toBeLessThanOrEqual(1800)
      expect(input(d, 'localDate')).toMatch(/^\d{4}-\d\d-\d\d$/)
    })
    expect(out.filter((d) => d.eventType === 'activity-view')).toHaveLength(3)
    expect(out.filter((d) => d.eventType === 'report-view')).toHaveLength(3)
    expect(new Set(out.map((d) => d._id)).size).toBe(9)
  })

  it('stamp tags a doc for the teacher', () => {
    const d = docs.stamp({}, { teacherProfileId: 'tp-1', location: { School: 'S' }, at: AT })
    expect(d).toMatchObject({ demoSeed: 'demo-kit', deviceId: 'demo-kit', tangerineModifiedByDeviceId: 'demo-kit', createdBy: 'tp-1',
      tangerineModifiedByUserId: 'tp-1', accessUserIds: ['tp-1'], location: { School: 'S' }, collectedAt: { School: 'S' },
      tangerineModifiedOn: AT, lastModified: AT })
  })

  it('accountsCsv has the header and one row per teacher', () => {
    const lines = docs.accountsCsv(plan).split('\n')
    expect(lines).toHaveLength(6)
    expect(lines[0]).toBe('teacher_username,teacher_password,school,coach_username,coach_password')
    lines.slice(1).forEach((l) => expect(l.endsWith(',coach_01,Password.123')).toBe(true))
    expect(lines[1]).toBe(`teacher_01,Password.123,${plan.teachers[0].schoolId},coach_01,Password.123`)
  })
})
