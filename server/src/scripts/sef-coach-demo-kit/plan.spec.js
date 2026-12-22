const { buildPlan } = require('./plan')
const names = require('./names')

const NOW = 1790000000000
const plan = buildPlan({ teachers: 50, coaches: 20, seed: 1, now: NOW })
const studentsOf = (t) => plan.students.filter((s) => s.teacher === t.username)
const targetOf = (s) => s.targetGroupNode.replace(/^grade\d-/, '')

describe('demo-kit planner', () => {
  it('spreads teachers over coaches, earlier coaches take the extra', () => {
    expect(plan.coaches.map((c) => c.teacherUsernames.length))
      .toEqual([...Array(10).fill(3), ...Array(10).fill(2)])
    plan.teachers.forEach((t) => {
      const c = plan.coaches.find((x) => x.username === t.coach)
      expect(c.teacherUsernames).toContain(t.username)
      expect(c.schoolIds).toContain(t.schoolId)
    })
  })

  it('pads usernames to the digit count of the total', () => {
    expect(plan.teachers[0].username).toBe('teacher_01')
    expect(plan.teachers[49].username).toBe('teacher_50')
    expect(plan.coaches[0].username).toBe('coach_01')
    expect(plan.coaches[19].username).toBe('coach_20')
    const big = buildPlan({ teachers: 120, coaches: 4 })
    expect(big.teachers[0].username).toBe('teacher_001')
    expect(big.teachers[119].username).toBe('teacher_120')
    expect(big.schools[119].id).toBe('SKDM120')
  })

  it('rejects bad counts', () => {
    expect(() => buildPlan({ teachers: 5, coaches: 6 })).toThrow(/teachers/)
    expect(() => buildPlan({ teachers: 0 })).toThrow()
    expect(() => buildPlan({ coaches: -1 })).toThrow()
    expect(() => buildPlan({ teachers: NaN })).toThrow()
  })

  it('lays out one school per teacher and one shehia per 10 schools', () => {
    expect(plan.schools).toHaveLength(50)
    expect(plan.schools[0]).toMatchObject({ id: 'SKDM01', shehiaId: 'DEMO-S1' })
    expect(plan.schools[49].shehiaId).toBe('DEMO-S5')
    expect(plan.locations.shehias.map((s) => s.id)).toEqual(['DEMO-S1', 'DEMO-S2', 'DEMO-S3', 'DEMO-S4', 'DEMO-S5'])
    expect(plan.locations.region.id).toBe('DEMO-R1')
    expect(plan.locations.district.id).toBe('DEMO-D1')
    expect(plan.teachers.map((t) => t.grade).slice(0, 3)).toEqual(['grade2', 'grade3', 'grade2'])
    expect(plan.teachers[0].phone).toMatch(/^07\d{8}$/)
  })

  it('gives every teacher 10 students with the 3/2/3/2 target mix', () => {
    plan.teachers.forEach((t) => {
      const ss = studentsOf(t)
      expect(ss).toHaveLength(10)
      const mix = {}
      ss.forEach((s) => { mix[targetOf(s)] = (mix[targetOf(s)] || 0) + 1 })
      expect(mix).toEqual({ '1herufi': 3, '2herufi': 2, '3kusimbua': 3, '4kusimbua': 2 })
      ss.forEach((s) => {
        expect(s.grade).toBe(t.grade.replace('grade', ''))
        expect(s.schoolId).toBe(t.schoolId)
        expect(s.targetGroupNode.startsWith(t.grade + '-')).toBe(true)
        expect(s.awaliGroupNode.startsWith(t.grade + '-')).toBe(true)
        expect(['1', '0']).toContain(s.gender)
      })
    })
  })

  it('places students by the PASS=80 rule onto the right forms', () => {
    const FORMS = {
      '1herufi': 'form-e3f6c6bf-1458-440b-8de5-4780cb650fa9',
      '2herufi': 'form-0f6aded1-cf75-4e46-aff5-506f0fef16a8',
      '3kusimbua': 'form-52ea0c44-326b-4faf-8cd7-3bf313da7e5c',
      '4kusimbua': 'form-5dec4a81-08c9-4026-a92b-3775e92c9aa9'
    }
    plan.students.forEach((s) => {
      const t = targetOf(s)
      expect(s.awaliScore >= 80).toBe(t === '2herufi' || t === '4kusimbua')
      expect(s.awaliScore >= 40 && s.awaliScore <= 100).toBe(true)
      expect(s.awaliScore >= 79.5 && s.awaliScore < 80).toBe(false)
      expect(s.targetForm).toBe(FORMS[t])
      if (t.endsWith('herufi')) {
        expect(s.awaliForm).toBe('form-2e851d9a-2f7c-467f-abf6-7374d0ef5ac1')
        expect(s.awaliGroupNode).toMatch(/^grade\d-awali-silabi$/)
      } else {
        expect(s.awaliForm).toBe('form-39b0cd84-5ec3-4f8e-8ae8-aa6c805c74ed')
        expect(s.awaliGroupNode).toMatch(/^grade\d-awali-maneno$/)
      }
    })
  })

  it('keeps current-group evals in 40..79 and newer than the awali', () => {
    plan.students.forEach((s) => s.groupEvals.forEach((e) => {
      expect(Number.isInteger(e.score) && e.score >= 40 && e.score <= 79).toBe(true)
      expect(e.daysAgo).toBeLessThan(s.awaliDaysAgo)
    }))
  })

  it('gives every teacher due, not-due, stuck and fresh students', () => {
    const newest = (s) => Math.min(s.awaliDaysAgo, ...s.groupEvals.map((e) => e.daysAgo))
    plan.teachers.forEach((t) => {
      const ss = studentsOf(t)
      expect(ss.some((s) => newest(s) >= 16)).toBe(true)
      expect(ss.some((s) => newest(s) <= 10)).toBe(true)
      expect(ss.some((s) => s.awaliDaysAgo >= 28)).toBe(true)
      expect(ss.some((s) => s.awaliDaysAgo <= 13)).toBe(true)
    })
  })

  it('keeps every student clear of the due boundary, for any seed', () => {
    const newest = (s) => Math.min(s.awaliDaysAgo, ...s.groupEvals.map((e) => e.daysAgo))
    for (let seed = 1; seed <= 20; seed++) {
      const p = buildPlan({ teachers: 50, coaches: 20, seed, now: NOW })
      p.students.forEach((s) => {
        if (!(newest(s) <= 10 || newest(s) >= 16)) {
          throw new Error(`seed ${seed} ${s.teacher} ${s.sourcedId}: newest event ${newest(s)} days ago sits in the 11-15 band`)
        }
      })
    }
  })

  it('is deterministic per seed and now', () => {
    expect(buildPlan({ teachers: 50, coaches: 20, seed: 1, now: NOW })).toEqual(plan)
    const other = buildPlan({ teachers: 50, coaches: 20, seed: 2, now: NOW })
    expect(other.teachers.map((t) => t.name)).not.toEqual(plan.teachers.map((t) => t.name))
  })

  it('mints unique 10-digit sourcedIds starting 31', () => {
    const ids = plan.students.map((s) => s.sourcedId)
    expect(new Set(ids).size).toBe(ids.length)
    ids.forEach((id) => expect(id).toMatch(/^31\d{8}$/))
  })

  it('ships wide-enough name lists', () => {
    expect(names.first.female.length).toBeGreaterThanOrEqual(40)
    expect(names.first.male.length).toBeGreaterThanOrEqual(40)
    expect(names.last.length).toBeGreaterThanOrEqual(40)
  })
})
