// Pure builders for the demo kit: a Plan (plus docs read back from the server) in, import rows and CouchDB docs out.
// No I/O and no clock: callers pass absolute times (`at`, `now`).
const crypto = require('crypto')

const TAG = 'demo-kit'
const PASSWORD = 'Password.123'
const DAY = 86400000
const GROUPS = ['awali-silabi', 'awali-maneno', '1herufi', '2herufi', '3kusimbua', '4kusimbua']

const clone = (d) => { const c = JSON.parse(JSON.stringify(d)); delete c._rev; return c }
const inputsOf = (d) => (d.items || []).flatMap((i) => i.inputs || [])
const valueOf = (d, n) => (inputsOf(d).find((i) => i.name === n) || {}).value
const setInput = (d, n, v) => inputsOf(d).filter((i) => i.name === n).forEach((i) => { i.value = v })
const pad = (n) => (n < 10 ? '0' + n : String(n))

// Every doc the kit writes directly carries these, so it can be found and removed.
function stamp(doc, { teacherProfileId, location, at }) {
  return Object.assign(doc, {
    demoSeed: TAG, deviceId: TAG, tangerineModifiedByDeviceId: TAG,
    createdBy: teacherProfileId, tangerineModifiedByUserId: teacherProfileId, accessUserIds: [teacherProfileId],
    location, collectedAt: location, tangerineModifiedOn: at, lastModified: at
  })
}

function orgRows(plan, { withTeachers = false } = {}) {
  const { region, district, shehias } = plan.locations
  const rows = [
    { sourcedId: region.id, name: region.label, type: 'region' },
    { sourcedId: district.id, name: district.label, type: 'district', parentSourcedId: region.id },
    ...shehias.map((w) => ({ sourcedId: w.id, name: w.label, type: 'shehia', parentSourcedId: district.id })),
    ...plan.schools.map((s) => ({ sourcedId: s.id, name: s.label, type: 'school', parentSourcedId: s.shehiaId }))
  ]
  if (withTeachers) {
    plan.teachers.forEach((t) => rows.push({ sourcedId: t.username, name: t.name, type: 'teacher', parentSourcedId: t.schoolId }))
  }
  return rows
}

// The roster import reads first_name/last_name from the template; `name` stays for the username fallback.
const personRow = (p, school) => {
  const [first_name, ...rest] = p.name.split(' ')
  return {
    sourcedId: p.username, name: p.name, first_name, last_name: rest.join(' '),
    // the profile form's option values: 1 = Mwanamke (female), 0 = Mwanamme (male)
    gender: p.gender === 'Female' ? '1' : '0', school, teacher_no: p.username, phone: p.phone, username: p.username
  }
}
const teacherRows = (plan) => plan.teachers.map((t) => personRow(t, t.schoolId))
const coachRows = (plan) => plan.coaches.map((c) => personRow(c, c.schoolIds[0]))

const classRows = (plan) => plan.teachers.flatMap((t) =>
  GROUPS.map((g) => ({ school: t.schoolId, teacher: t.username, grade: t.grade, stream: 'A', group: `${t.grade}-${g}` })))

const studentRows = (plan) => plan.students.map((s) => ({
  sourcedId: s.sourcedId, student_name: s.name, gender: s.gender, grade: s.grade, section: 'A', age: '', school: s.schoolId,
  startingGroup: s.awaliGroupNode
}))

// One eval: the curriculum response plus its student-log row, cloned from a real pair (`template`) and filled in.
// `student` is accepted for symmetry with the caller; identity comes from `studentCore`.
function evalDocs({ student, klass, studentCore, teacherProfileId, template, formId, score, at, moveTo, moveToLabel, groupId }) {
  const core = studentCore || student
  const item = template.log.itemId
  const sid = core._id
  const iso = new Date(at).toISOString()
  const startDatetime = new Date(at).toLocaleString('en-GB')
  // deterministic, so a re-run writes the same ids instead of piling up
  const rid = crypto.createHash('md5').update(`${sid}|${formId}|${item}|${at}`).digest('hex')
  const s = { teacherProfileId, location: klass.location, at }

  const response = stamp(Object.assign(clone(template.response), {
    _id: rid, classId: klass._id, startDatetime,
    startUnixtime: at - 60000, lastSaveUnixtime: at, endUnixtime: at, uploadDatetime: at
  }), s)
  response.metadata = {
    studentRegistrationDoc: Object.assign(Object.fromEntries(inputsOf(core).map((i) => [i.name, i.value])), { id: sid, classId: klass._id })
  }
  setInput(response, 'currStudentName', valueOf(core, 'student_name'))
  setInput(response, `${item}_score`, score)
  setInput(response, `${item}_score_percent`, score)
  setInput(response, `${item}_score_denominator`, 100)

  const logId = `student-log_${sid}_${formId}_${item}`
  const log = stamp(Object.assign(clone(template.log), {
    _id: logId, studentId: sid, classId: klass._id, curriculumId: formId, itemId: item, timestamp: at, startDatetime, complete: true
  }), s)
  // bundled templates carry no group; the target's own id goes on both docs
  if (groupId) response.groupId = log.groupId = groupId
  const sameGrade = valueOf(template.log, 'gradeId') === klass.gradeNodeId
  const destination = moveTo || formId
  const destinationLabel = moveTo ? (moveToLabel || moveTo) : valueOf(template.log, 'sourceCurriculumLabel')
  Object.entries({
    timestamp: iso, studentId: sid, studentName: valueOf(core, 'student_name'), classId: klass._id,
    className: valueOf(klass, 'class_name'), gradeId: klass.gradeNodeId,
    gradeLabel: sameGrade ? valueOf(template.log, 'gradeLabel') : `Darasa ${String(klass.gradeNodeId).replace(/\D/g, '')}`,
    curriculumId: formId, sourceCurriculumId: formId, destinationCurriculumId: destination,
    destinationCurriculumLabel: destinationLabel, score, numerator: score, denominator: 100, percentage: score,
    startDatetime, lastModified: iso, sourceResponseId: rid
  }).forEach(([n, v]) => setInput(log, n, v))
  return { response, log }
}

// The doc teach-api.service.ts logPlacement writes. `groupNodeId` defaults to the destination class's own group.
function placementDoc({ student, fromClass, toClass, teacherProfileIds, at, seq, groupNodeId }) {
  const sid = student._id
  const group = groupNodeId || toClass.groupNodeId
  const d = new Date(at)
  const inputs = [
    ['studentId', sid], ['studentName', valueOf(student, 'student_name') || ''], ['groupNodeId', group],
    ['fromClassId', fromClass._id], ['fromClassLabel', valueOf(fromClass, 'class_name') || ''],
    ['toClassId', toClass._id], ['toClassLabel', valueOf(toClass, 'class_name') || ''],
    ['reason', ''], ['at', d.toISOString()],
    ['localDate', `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`],
    ['localTime', `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`],
    ['by', teacherProfileIds[0]], ['deviceId', TAG], ['gradeId', toClass.gradeNodeId || ''],
    ['schoolId', (toClass.location || {}).School || '']
  ].map(([name, value]) => ({ name, value }))
  const doc = {
    _id: `placement-log_${sid}_${at}_${seq}`, collection: 'TangyFormResponse', type: 'placement-log',
    form: { id: 'placement-log', title: 'Placement Log' },
    studentId: sid, groupNodeId: group, fromClassId: fromClass._id, toClassId: toClass._id,
    at, timestamp: at, startDatetime: d.toISOString(), complete: true,
    items: [{ id: 'item1', title: 'Placement Log', inputs }]
  }
  return stamp(doc, { teacherProfileId: teacherProfileIds[0], location: toClass.location, at })
}

// Per day (days ago): one session plus one activity-view and one report-view inside it, as logUsage writes them.
function usageDocs({ teacherProfileId, location, days, now }) {
  const out = []
  days.forEach((daysAgo, i) => {
    const endedAt = now - daysAgo * DAY
    const seconds = 300 + ((daysAgo * 97 + i * 211) % 1501) // 300-1800
    const startedAt = endedAt - seconds * 1000
    const make = (type, at, extra) => {
      const ts = extra.endedAt || at
      const d = new Date(ts)
      const inputs = [
        ['type', type], ['timestamp', d.toISOString()],
        ['localDate', `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`],
        ['localTime', `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`],
        ['userId', teacherProfileId], ['deviceId', TAG], ['report', extra.report || ''], ['title', extra.title || ''],
        ['startDatetime', new Date(at).toISOString()], ['endDatetime', extra.endedAt ? new Date(extra.endedAt).toISOString() : ''],
        ['seconds', extra.seconds === undefined ? '' : extra.seconds]
      ].map(([name, value]) => ({ name, value }))
      return stamp({
        _id: `usage-log_${type}_${at}_${teacherProfileId}_${i}`, collection: 'TangyFormResponse', type: 'usage-log',
        form: { id: 'usage-log', title: 'Usage Log' }, eventType: type, classId: '', curriculumId: '',
        timestamp: ts, startDatetime: new Date(at).toISOString(), complete: !!extra.endedAt,
        items: [{ id: 'item1', title: 'Usage Log', inputs }]
      }, { teacherProfileId, location, at: ts })
    }
    out.push(
      make('session', startedAt, { endedAt, seconds }),
      make('activity-view', startedAt + 60000, { title: 'Demo activity' }),
      make('report-view', startedAt + 120000, { report: 'class' })
    )
  })
  return out
}

function accountsCsv(plan) {
  const lines = ['teacher_username,teacher_password,school,coach_username,coach_password']
  plan.teachers.forEach((t) => lines.push([t.username, PASSWORD, t.schoolId, t.coach, PASSWORD].join(',')))
  return lines.join('\n')
}

module.exports = { PASSWORD, orgRows, teacherRows, coachRows, classRows, studentRows, evalDocs, placementDoc, usageDocs, stamp, accountsCsv }
