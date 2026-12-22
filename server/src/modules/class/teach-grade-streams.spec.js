// Core Teach treats a grade's streams as separate choices: grade + stream is the grade a teacher picks.
// Data without a stream keeps today's behaviour: one choice per grade, labelled with the grade.
const fs = require('fs')
const path = require('path')
const {
  streamKey, gradeStreamChoices, classesInStream, gradeTitle
} = require('../../../../client/src/app/class/_services/grade-streams')

const ROOT = path.join(__dirname, '..', '..', '..', '..')
const fact = (gradeId, stream, name, gradeLabel = gradeId === 'g2' ? 'Daraja 2' : 'Daraja 3') =>
  ({ gradeId, gradeLabel, stream, name })

describe('streamKey', () => {
  it('trims and upper-cases; missing is blank', () => {
    expect(streamKey(' b ')).toBe('B')
    expect(streamKey(undefined)).toBe('')
    expect(streamKey(null)).toBe('')
  })
})

describe('gradeStreamChoices', () => {
  it('one choice per grade and stream, labelled with the class name the stream shares', () => {
    const rows = [
      fact('g2', 'A', 'Daraja 2-A'), fact('g2', 'B', 'Daraja 2-B'),
      fact('g2', 'A', ' Daraja 2-A '), fact('g2', 'B', 'Daraja 2-B'),
      fact('g3', 'A', 'x1'), fact('g3', 'A', 'x2'),
    ]
    expect(gradeStreamChoices(rows)).toEqual([
      { id: 'g2', label: 'Daraja 2-A', stream: 'A' },
      { id: 'g2', label: 'Daraja 2-B', stream: 'B' },
      { id: 'g3', label: 'Daraja 3', stream: 'A' },
    ])
  })
  it('names that differ fall back to "<grade>-<stream>"', () => {
    const rows = [fact('g2', 'A', 'a1'), fact('g2', 'A', 'a2'), fact('g2', 'b', 'b1'), fact('g2', 'B', 'b2')]
    expect(gradeStreamChoices(rows).map(c => c.label)).toEqual(['Daraja 2-A', 'Daraja 2-B'])
  })
  it('ADMIT: classes without a stream get the grade label and never fail', () => {
    const rows = [
      fact('g2', undefined, 'n1'), fact('g2', null, 'n2'), fact('g2', '', ''),
      fact('g3', undefined, 'm1'), fact('g3', '', 'm2'), fact('g3', 'A', 'a1'), fact('g3', 'A', 'a2'),
    ]
    expect(gradeStreamChoices(rows)).toEqual([
      { id: 'g2', label: 'Daraja 2', stream: '' },
      { id: 'g3', label: 'Daraja 3', stream: '' },
      { id: 'g3', label: 'Daraja 3-A', stream: 'A' },
    ])
  })
  it('a row without a grade is skipped', () => {
    expect(gradeStreamChoices([fact('', 'A', 'x')])).toEqual([])
    expect(gradeStreamChoices(undefined)).toEqual([])
  })
})

describe('classesInStream', () => {
  const docs = [{ stream: 'A' }, { stream: 'b' }, { stream: 'A' }]
  it('keeps only the given stream when the grade has more than one', () => {
    expect(classesInStream(docs, d => d, ' B ')).toEqual([{ stream: 'b' }])
  })
  it('ADMIT: no stream given returns the whole grade', () => {
    expect(classesInStream(docs, d => d, undefined)).toEqual(docs)
  })
  it('ADMIT: a one-stream grade matches any stream', () => {
    const one = [{ stream: 'A' }, {}]
    expect(classesInStream([{ stream: 'A' }], d => d, 'B')).toEqual([{ stream: 'A' }])
    expect(classesInStream(one, d => d, 'A')).toEqual([{ stream: 'A' }])
  })
})

describe('gradeTitle', () => {
  const grade = [{ stream: 'A' }, { stream: 'B' }]
  it('adds the stream when the grade has more than one', () => {
    expect(gradeTitle('Daraja 2', { stream: 'b' }, grade)).toBe('Daraja 2-B')
  })
  it('ADMIT: one stream, or a class without one, keeps the grade label', () => {
    expect(gradeTitle('Daraja 2', { stream: 'A' }, [{ stream: 'A' }])).toBe('Daraja 2')
    expect(gradeTitle('Daraja 2', {}, grade)).toBe('Daraja 2')
    expect(gradeTitle('Daraja 2', null, undefined)).toBe('Daraja 2')
  })
})

describe('core Teach reads grades through grade-streams', () => {
  const read = f => fs.readFileSync(path.join(ROOT, f), 'utf8')
  it('dashboard.service builds grade choices, class lists and titles with the stream helpers', () => {
    const src = read('client/src/app/class/_services/dashboard.service.ts')
    expect(src).toMatch(/gradeStreamChoices\(/)
    expect(src).toMatch(/classesInStream\(/)
    expect(src).toMatch(/gradeTitle\(/)
  })
  it('listGrades stays one per grade with the bare grade label; listGradeStreams gives the stream choices', () => {
    const dash = read('client/src/app/class/_services/dashboard.service.ts')
    const api = read('client/src/app/class/_services/teach-api.service.ts')
    expect(dash).toMatch(/getGradesFromClasses\(enabledClasses[\s\S]{0,300}?seen\.set\(id, this\.getGradeOnlyLabel\(klass\.doc\)\)/)
    expect(dash).toMatch(/getGradeStreamsFromClasses\(enabledClasses: any\[\]\)/)
    expect(api).toMatch(/async listGrades\(\)[\s\S]{0,200}getGradesFromClasses\(classes\)/)
    expect(api).toMatch(/async listGradeStreams\(\)[\s\S]{0,200}getGradeStreamsFromClasses\(classes\)/)
  })
  it('teach-api passes the stream to listClasses and the grade report', () => {
    const src = read('client/src/app/class/_services/teach-api.service.ts')
    expect(src).toMatch(/async listClasses\(gradeId\?: string, stream\?: string\)/)
    expect(src).toMatch(/getClassesForGrade\(classes, gradeId, stream\)/)
    expect(src).toMatch(/async getGroupingReportForGrade\(gradeId: string, stream\?: string\)/)
    expect(src).toMatch(/this\.listClasses\(gradeId, stream\)/)
  })
  it('the class header picks a grade by grade and stream', () => {
    const src = read('client/src/app/class/class-header/class-header.component.ts')
    const html = read('client/src/app/class/class-header/class-header.component.html')
    expect(html).toMatch(/onSelectGrade\(grade\.id, grade\.stream\)/)
    expect(src).toMatch(/this\.grades = await this\.teach\.listGradeStreams\(\)/)
    expect(src).not.toMatch(/this\.grades\.find\(x => x\.id === gradeId\)/)
  })
})
