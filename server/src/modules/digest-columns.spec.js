/**
 * A tangy-digest input saves the window the coach picked and the figures that were on screen
 * beside its value. Every exporter writes them as <input>.<prop> columns, and the digestCounts
 * map as one column per figure, so no exporter needs a list of digest property names.
 */
process.env.T_MODULES = "[]"

jest.mock('../db.js', () => jest.fn())
jest.mock('../create-group-database.js', () => jest.fn())
jest.mock('../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  clog: jest.fn()
}))

const DIGEST = {
  name: 'app_usage',
  tagName: 'TANGY-DIGEST',
  value: '1',
  label: 'Matumizi ya mwalimu',
  hintText: 'Taarifa hizi zinatoka kwenye kifaa cha mwalimu.',
  show: 'evals.students,usage.n',
  period: 'week4',
  periodLabel: 'Wiki 4 zilizopita',
  locationInput: 'teacher',
  overdue: 'evals.students',
  threshold: '3',
  digestFound: true,
  digestLevel: 'School',
  digestNode: 'SKMS259',
  digestTeacherKey: 'fd541d66-5396-4e28-876e-a63ad93ad280',
  digestTeacherNo: 'teacher02',
  digestSuggested: '1',
  digestCounts: { 'evals.n': 11, 'usage.days': 2, 'evals.students.overdue': 1 }
}

const response = (input) => ({
  _id: 'r1', type: 'response', form: { id: 'f1' },
  items: [{ id: 'sec1', inputs: [input] }]
})

const exporters = [
  ['csv', (doc) => require('./csv/index.js').generateFlatResponse(doc, false, 'group-x'), 'f1.sec1.app_usage.'],
  ['mysql-js', (doc) => require('./mysql-js/index.js').generateFlatResponse(doc, false, 'group-x'), 'app_usage_'],
  ['logstash', (doc) => require('./logstash/index.js').generateFlatResponse(doc, []), 'app_usage.']
]

describe.each(exporters)('%s digest columns', (name, flatten, prefix) => {
  it('writes each digest property beside the value (admit case: value column still there)', async () => {
    const flat = await flatten(response(DIGEST))
    expect(flat[prefix.slice(0, -1)]).toBe('1')
    expect(flat[`${prefix}period`]).toBe('week4')
    expect(flat[`${prefix}periodLabel`]).toBe('Wiki 4 zilizopita')
    expect(flat[`${prefix}digestLevel`]).toBe('School')
    expect(flat[`${prefix}digestNode`]).toBe('SKMS259')
    expect(flat[`${prefix}digestTeacherNo`]).toBe('teacher02')
    expect(flat[`${prefix}digestFound`]).toBe(true)
  })

  it('writes one column per digestCounts figure, named by the figure', async () => {
    const flat = await flatten(response(DIGEST))
    expect(flat[`${prefix}digestCounts.evals.n`]).toBe(11)
    expect(flat[`${prefix}digestCounts.usage.days`]).toBe(2)
    expect(flat[`${prefix}digestCounts.evals.students.overdue`]).toBe(1)
  })

  it('leaves the authored wording out, so a column is a figure and not a caption', async () => {
    const flat = await flatten(response(DIGEST))
    for (const prop of ['label', 'hintText', 'show', 'tagName', 'name']) {
      expect(`${prefix}${prop}` in flat).toBe(false)
    }
  })

  it('adds no digest column for an input that is not a digest', async () => {
    const flat = await flatten(response({ name: 'app_usage', tagName: 'TANGY-INPUT', value: '1', period: 'week4' }))
    expect(flat[prefix.slice(0, -1)]).toBe('1')
    expect(`${prefix}period` in flat).toBe(false)
  })
})
