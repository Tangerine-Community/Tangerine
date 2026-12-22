/**
 * The CSV's readable date columns are ISO 8601 in UTC (see util/export-date.js); the millisecond
 * columns stay raw. A row with no start time gets an empty cell, not the time the export ran.
 */

process.env.T_MODULES = "[]"

jest.mock('../../db.js', () => jest.fn())
jest.mock('../../create-group-database.js', () => jest.fn())
jest.mock('../../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  clog: jest.fn()
}))

const { generateFlatResponse } = require('./index.js')

const START = Date.UTC(2026, 10, 26, 15, 4, 5)
const END = Date.UTC(2026, 10, 26, 15, 30, 0)
const response = (over) => Object.assign({
  _id: 'r1',
  type: 'response',
  form: { id: 'f1' },
  items: [{ id: 'sec1', inputs: [{ name: 'q1', value: '1', tagName: 'TANGY-INPUT' }] }],
}, over)

describe('CSV date columns', () => {
  it('startDatetime and endDatetime are ISO 8601 in UTC; the millisecond columns stay raw', async () => {
    const flat = await generateFlatResponse(response({ startUnixtime: START, endUnixtime: END, lastSaveUnixtime: END }), false, 'group-x')
    expect(flat).toMatchObject({
      startDatetime: '2026-11-26T15:04:05.000Z',
      endDatetime: '2026-11-26T15:30:00.000Z',
      startUnixtime: START,
      endUnixtime: END,
      lastSaveUnixtime: END,
    })
  })

  it('a row with no start or end time gets empty cells, not the time of the export', async () => {
    const flat = await generateFlatResponse(response(), false, 'group-x')
    expect({ start: flat.startDatetime, end: flat.endDatetime }).toEqual({ start: '', end: '' })
  })

  it('a legacy Teach register with only `timestamp` still gets both columns', async () => {
    const flat = await generateFlatResponse(response({ type: 'attendance', timestamp: START, attendanceList: [] }), false, 'group-x')
    expect({ start: flat.startDatetime, end: flat.endDatetime }).toEqual({ start: '2026-11-26T15:04:05.000Z', end: '2026-11-26T15:04:05.000Z' })
  })
})
