/**
 * Teach register export: register-level values (submit time, GPS, closed day) reach every row, and a
 * register with no learners still gives one row, for the register itself.
 */

process.env.T_MODULES = "[]"

jest.mock('../../db.js', () => jest.fn())
jest.mock('../../create-group-database.js', () => jest.fn())
jest.mock('../../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  clog: jest.fn()
}))

const fs = require('fs')
const path = require('path')
const { generateFlatResponse, explodeTeachRegister } = require('./index.js')

const register = (list) => ({
  _id: 'reg1',
  _rev: '3-abc',
  type: 'attendance',
  collection: 'TangyFormResponse',
  form: { id: 'attendance' },
  items: [],
  timestamp: 1797582407777,
  classId: 'c1',
  curriculumId: 'morning',
  reportDate: '2026-12-18',
  submitted_at: '2026-12-18T09:30:08.121Z',
  gps_lat: -1.29,
  gps_lng: 36.82,
  gps_accuracy: 5,
  changed_after_submit: true,
  location: { region: 'r1' },
  attendanceList: list
})
const noDb = { get: async () => { throw new Error('missing') } }

describe('CSV Teach register-level values', () => {
  it('copies submit time, GPS and changed-after-submit onto every learner row', async () => {
    const flat = await generateFlatResponse(register([{ id: 'st1', status: '1' }, { id: 'st2', status: '2' }]), false, 'group-x')
    const rows = await explodeTeachRegister(flat, 'attendanceList', noDb, 'group-x', false)
    expect(rows).toHaveLength(2)
    rows.forEach(r => expect(r).toMatchObject({
      submitted_at: '2026-12-18T09:30:08.121Z', gps_lat: -1.29, gps_lng: 36.82, gps_accuracy: 5, changed_after_submit: true
    }))
    expect(rows.map(r => r._id)).toEqual(['reg1-st1', 'reg1-st2'])
  })

  it('leaves out couch internals, objects and the timestamp', async () => {
    const flat = await generateFlatResponse(register([{ id: 'st1', status: '1' }]), false, 'group-x')
    const [row] = await explodeTeachRegister(flat, 'attendanceList', noDb, 'group-x', false)
    expect(row).not.toHaveProperty('_rev')
    expect(row).not.toHaveProperty('collection')
    expect(row).not.toHaveProperty('timestamp')
    expect(row).not.toHaveProperty('location')
  })

  it('the sanitized export keeps the register values too', async () => {
    const flat = await generateFlatResponse(register([{ id: 'st1', status: '1' }]), true, 'group-x')
    expect(flat).toMatchObject({ submitted_at: '2026-12-18T09:30:08.121Z', gps_lat: -1.29 })
  })

  it('a register with no learners gives one row for the register, keyed by its own id', async () => {
    const reg = Object.assign(register([]), { closed: true, closed_reason: 'weekend' })
    const flat = await generateFlatResponse(reg, false, 'group-x')
    const rows = await explodeTeachRegister(flat, 'attendanceList', noDb, 'group-x', false)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ _id: 'reg1', closed: true, closed_reason: 'weekend', reportDate: '2026-12-18', sr_classId: 'c1' })
    expect(rows[0]).not.toHaveProperty('sr_student_id')
  })

  it('the MySQL worker uses the same register values and the same empty-register row', () => {
    const src = fs.readFileSync(path.join(__dirname, '../mysql-js/index.js'), 'utf8')
    expect(src).toMatch(/teachFlatten\.registerFields\(doc\)/)
    expect(src).toMatch(/teachFlatten\.rowItems\(list\)/)
    expect(src).toMatch(/teachFlatten\.rowId\(doc\._id, sid\)/)
  })
})
