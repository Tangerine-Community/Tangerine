/**
 * A re-sit is its own record (`repeatOf`, `repeatSection`) and gets its own CSV row with those two columns.
 * A record that is not a re-sit gets no new columns, so existing exports are unchanged.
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

const response = (over) => Object.assign({
  _id: 'main1',
  type: 'response',
  form: { id: 'f1' },
  items: [{ id: 'sec1', inputs: [{ name: 'q1', value: '1', tagName: 'TANGY-INPUT', required: true }] }],
}, over)

describe('re-sit columns in the CSV', () => {
  it('a re-sit row carries repeatOf and repeatSection beside its question columns', async () => {
    const flat = await generateFlatResponse(response({ _id: 'resit1', repeatOf: 'main1', repeatSection: 'sec1' }), false, 'group-x')
    expect(flat).toMatchObject({ _id: 'resit1', repeatOf: 'main1', repeatSection: 'sec1', 'f1.sec1.q1': '1' })
  })

  it('a main record gets no new columns (the export is unchanged)', async () => {
    const flat = await generateFlatResponse(response(), false, 'group-x')
    expect(flat['f1.sec1.q1']).toBe('1')
    expect({ repeatOf: 'repeatOf' in flat, repeatSection: 'repeatSection' in flat }).toEqual({ repeatOf: false, repeatSection: false })
  })

  it('the sanitized export keeps them too: they are record ids, not personal data', async () => {
    const flat = await generateFlatResponse(response({ _id: 'resit1', repeatOf: 'main1', repeatSection: 'sec1' }), true, 'group-x')
    expect(flat).toMatchObject({ repeatOf: 'main1', repeatSection: 'sec1' })
  })
})
