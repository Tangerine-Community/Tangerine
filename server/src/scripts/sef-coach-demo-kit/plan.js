// Pure planner for the demo kit: who exists and what each student has done. No I/O.
const names = require('./names')

const FORMS = {
  silabi: 'form-2e851d9a-2f7c-467f-abf6-7374d0ef5ac1',
  maneno: 'form-39b0cd84-5ec3-4f8e-8ae8-aa6c805c74ed',
  '1herufi': 'form-e3f6c6bf-1458-440b-8de5-4780cb650fa9',
  '2herufi': 'form-0f6aded1-cf75-4e46-aff5-506f0fef16a8',
  '3kusimbua': 'form-52ea0c44-326b-4faf-8cd7-3bf313da7e5c',
  '4kusimbua': 'form-5dec4a81-08c9-4026-a92b-3775e92c9aa9'
}
// Per teacher, by position: the first four positions are the fixed archetypes below.
const TARGETS = ['1herufi', '1herufi', '1herufi', '2herufi', '2herufi', '3kusimbua', '3kusimbua', '3kusimbua', '4kusimbua', '4kusimbua']
const USAGE = 'usage: buildPlan({ teachers >= 1, coaches >= 1 and <= teachers })'

// mulberry32
function rng(seed) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

// `now` is accepted for callers' convenience; the plan only holds relative day counts, so it is unused here.
function buildPlan({ teachers = 50, coaches = 20, seed = 1 } = {}) {
  if (!Number.isInteger(teachers) || !Number.isInteger(coaches) || teachers < 1 || coaches < 1 || coaches > teachers) {
    throw new Error(`${USAGE}; got teachers=${teachers} coaches=${coaches}`)
  }
  const rand = rng(seed)
  const int = (lo, hi) => lo + Math.floor(rand() * (hi - lo + 1))
  const pick = (list) => list[int(0, list.length - 1)]
  const pad = (n, total) => String(n).padStart(Math.max(2, String(total).length), '0')
  const person = () => {
    const gender = rand() < 0.5 ? 'Female' : 'Male'
    return { name: `${pick(names.first[gender.toLowerCase()])} ${pick(names.last)}`, gender }
  }
  const unique = (make, seen) => { let v; do { v = make() } while (seen.has(v)); seen.add(v); return v }
  const phones = new Set()
  const phone = () => unique(() => '07' + String(int(0, 99999999)).padStart(8, '0'), phones)
  const sourcedIds = new Set()
  const sourcedId = () => unique(() => '31' + String(int(0, 99999999)).padStart(8, '0'), sourcedIds)
  // up to k distinct day counts in [lo, hi], oldest first
  const days = (k, lo, hi) => {
    const set = new Set()
    while (set.size < Math.min(k, hi - lo + 1)) set.add(int(lo, hi))
    return [...set].sort((x, y) => y - x)
  }
  const evals = (k, lo, hi) => days(k, lo, hi).map((d) => ({ score: int(40, 79), daysAgo: d }))

  const locations = {
    region: { id: 'DEMO-R1', label: 'Demo Region' },
    district: { id: 'DEMO-D1', label: 'Demo District' },
    shehias: Array.from({ length: Math.ceil(teachers / 10) }, (_, i) => ({ id: `DEMO-S${i + 1}`, label: `Demo Shehia ${i + 1}` }))
  }
  const schools = []
  const teacherList = []
  const students = []
  const coachList = Array.from({ length: coaches }, (_, i) => ({
    username: `coach_${pad(i + 1, coaches)}`, ...person(), phone: phone(), teacherUsernames: [], schoolIds: []
  }))
  const base = Math.floor(teachers / coaches)
  const extra = teachers % coaches
  // the first `extra` coaches hold base+1 teachers each, the rest hold base
  const coachOf = (i) => (i < extra * (base + 1) ? Math.floor(i / (base + 1)) : extra + Math.floor((i - extra * (base + 1)) / base))

  for (let i = 0; i < teachers; i++) {
    const school = { id: `SKDM${pad(i + 1, teachers)}`, label: `Demo School ${i + 1}`, shehiaId: locations.shehias[Math.floor(i / 10)].id }
    schools.push(school)
    const coach = coachList[coachOf(i)]
    const teacher = {
      username: `teacher_${pad(i + 1, teachers)}`, ...person(), phone: phone(), schoolId: school.id,
      grade: i % 2 === 0 ? 'grade2' : 'grade3', coach: coach.username
    }
    teacherList.push(teacher)
    coach.teacherUsernames.push(teacher.username)
    coach.schoolIds.push(school.id)

    TARGETS.forEach((target, j) => {
      const silabi = target.endsWith('herufi')
      const p = person()
      let awaliDaysAgo
      let groupEvals
      // archetypes guarantee every teacher has a stuck, a fresh, a due and a not-due student
      if (j === 0) { awaliDaysAgo = int(28, 56); groupEvals = [] } // stuck, and due
      else if (j === 1) { awaliDaysAgo = int(3, 10); groupEvals = [] } // fresh, not due
      else if (j === 2) { awaliDaysAgo = int(40, 70); groupEvals = evals(2, 16, awaliDaysAgo - 1) } // due
      else if (j === 3) { awaliDaysAgo = int(30, 60); groupEvals = [...evals(1, 11, awaliDaysAgo - 1), ...evals(1, 1, 10)] } // not due
      else if (rand() < 0.5) { awaliDaysAgo = int(16, 70); groupEvals = evals(int(0, 3), 16, awaliDaysAgo - 1) } // due
      else { awaliDaysAgo = int(14, 70); groupEvals = [...evals(int(0, 2), 11, awaliDaysAgo - 1), ...evals(1, 1, 10)] } // not due
      // no student's newest event falls in 11-15 days: due/not-due must not flip with the viewer's time zone
      const pass = target === '2herufi' || target === '4kusimbua'
      students.push({
        sourcedId: sourcedId(),
        name: p.name,
        gender: p.gender === 'Female' ? '1' : '0',
        teacher: teacher.username,
        schoolId: school.id,
        grade: teacher.grade.replace('grade', ''),
        awaliForm: silabi ? FORMS.silabi : FORMS.maneno,
        awaliGroupNode: `${teacher.grade}-awali-${silabi ? 'silabi' : 'maneno'}`,
        targetGroupNode: `${teacher.grade}-${target}`,
        targetForm: FORMS[target],
        awaliScore: pass ? int(80, 100) : int(40, 79),
        awaliDaysAgo,
        groupEvals
      })
    })
  }
  return { locations, schools, teachers: teacherList, coaches: coachList, students }
}

module.exports = { buildPlan, FORMS }
