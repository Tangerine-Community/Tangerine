/**
 * Every Teach register row in the CSV carries the register's curriculumId, as the MySQL export does.
 * It names the subject, or the session (morning / afternoon) in a custom Teach app.
 */

process.env.T_MODULES = "[]"

jest.mock('../../db.js', () => jest.fn())
jest.mock('../../create-group-database.js', () => jest.fn())
jest.mock('../../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  clog: jest.fn()
}))

const { generateFlatResponse, explodeTeachRegister } = require('./index.js')

const LISTS = { attendance: 'attendanceList', behavior: 'studentBehaviorList', scores: 'scoreList' }
const register = (type) => ({
  _id: 'reg1',
  type,
  form: { id: type },
  items: [],
  classId: 'c1',
  curriculumId: 'afternoon',
  reportDate: '2026-12-15',
  [LISTS[type]]: [{ id: 'st1', absent: false, behavior: { formResponseId: '', internal: 0, internalPercentage: 0 } }],
})
const noDb = { get: async () => { throw new Error('missing') } }

describe('CSV Teach register rows carry curriculumId', () => {
  it.each(Object.keys(LISTS))('a %s register keeps curriculumId on every per-student row', async (type) => {
    const flat = await generateFlatResponse(register(type), false, 'group-x')
    expect(flat.curriculumId).toBe('afternoon')
    const rows = await explodeTeachRegister(flat, LISTS[type], noDb, 'group-x', false)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ curriculumId: 'afternoon', sr_classId: 'c1', sr_student_id: 'st1', reportDate: '2026-12-15' })
  })

  it('the sanitized export keeps curriculumId too', async () => {
    const flat = await generateFlatResponse(register('attendance'), true, 'group-x')
    expect(flat.curriculumId).toBe('afternoon')
  })

  it('a register with no curriculumId gets no curriculumId cell', async () => {
    const reg = register('attendance')
    delete reg.curriculumId
    const flat = await generateFlatResponse(reg, false, 'group-x')
    expect(flat.curriculumId).toBeUndefined()
  })
})
