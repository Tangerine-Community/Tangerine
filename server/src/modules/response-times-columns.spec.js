/**
 * A lit input in a form with record-response-times saves startTime, firstSelectionTime and
 * selectionTime beside its value. Every exporter writes them as <input>.<key> columns, the names
 * tangy-eftouch's value object already flattens to.
 */
process.env.T_MODULES = "[]"

jest.mock('../db.js', () => jest.fn())
jest.mock('../create-group-database.js', () => jest.fn())
jest.mock('../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  clog: jest.fn()
}))

const TIMES = { startTime: 1000, firstSelectionTime: 2000, selectionTime: 3000 }
const response = (input) => ({
  _id: 'r1', type: 'response', form: { id: 'f1' },
  items: [{ id: 'sec1', inputs: [Object.assign({ name: 'q1', tagName: 'TANGY-INPUT', value: 'yes' }, input)] }]
})

const exporters = [
  ['csv', (doc) => require('./csv/index.js').generateFlatResponse(doc, false, 'group-x'), 'f1.sec1.q1.'],
  ['mysql-js', (doc) => require('./mysql-js/index.js').generateFlatResponse(doc, false, 'group-x'), 'q1_'],
  ['logstash', (doc) => require('./logstash/index.js').generateFlatResponse(doc, []), 'q1.'],
]

describe.each(exporters)('%s response time columns', (name, flatten, prefix) => {
  it('writes the three times beside the value (admit case: value column still there)', async () => {
    const flat = await flatten(response(TIMES))
    expect(flat[prefix.slice(0, -1)]).toBe('yes')
    for (const [key, time] of Object.entries(TIMES)) expect(flat[`${prefix}${key}`]).toBe(time)
  })

  it('a timed grid writes when it started and when it stopped', async () => {
    const grid = { tagName: 'TANGY-TIMED', value: [{ name: 'a', value: 'on' }, { name: 'b', value: '' }], duration: 60, timeRemaining: 40, startTime: 5000, endTime: 25000 }
    const flat = await flatten(response(grid))
    expect(flat[`${prefix}startTime`]).toBe(5000)
    expect(flat[`${prefix}endTime`]).toBe(25000)
  })

  it('adds no time column for an input that saved none', async () => {
    const flat = await flatten(response({}))
    for (const key of Object.keys(TIMES)) expect(`${prefix}${key}` in flat).toBe(false)
  })
})
