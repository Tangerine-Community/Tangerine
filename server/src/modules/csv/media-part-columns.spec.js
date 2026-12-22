/**
 * A resumed background audio recording is saved as one file per part (<name>_<id>.weba, _p2, _p3 ...).
 * The CSV links each part: the input's own column is part 1, and <name>_p2 ... link the rest.
 */

process.env.T_MODULES = "[]"
process.env.T_PROTOCOL = 'https'
process.env.T_HOST_NAME = 'host.test'

jest.mock('../../db.js', () => jest.fn())
jest.mock('../../create-group-database.js', () => jest.fn())
jest.mock('../../groups-list.js', () => jest.fn(async () => []))
jest.mock('tangy-log', () => ({
  log: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
  clog: jest.fn()
}))

const { generateFlatResponse } = require('./index.js')
const URL = 'https://host.test/group-responses/variable/group-x/r1/bg'

const response = (input) => ({
  _id: 'r1',
  type: 'response',
  form: { id: 'f1' },
  items: [{ id: 'sec1', inputs: [Object.assign({ name: 'bg', tagName: 'TANGY-AUDIO-RECORDING', dataType: 'audio/webm' }, input)] }],
})

describe('audio part columns in the CSV', () => {
  it('a recording in three parts links part 1 in its own column and parts 2 and 3 beside it', async () => {
    const flat = await generateFlatResponse(response({ value: 'blob:https://x/1', recordingPart: 3 }), false, 'group-x')
    expect(flat['f1.sec1.bg']).toBe(URL)
    expect(flat['f1.sec1.bg_p2']).toBe(URL + '?part=2')
    expect(flat['f1.sec1.bg_p3']).toBe(URL + '?part=3')
  })

  it('a recording in one part gets no part columns (admit case: link still there)', async () => {
    const flat = await generateFlatResponse(response({ value: 'blob:https://x/1', recordingPart: 1 }), false, 'group-x')
    expect(flat['f1.sec1.bg']).toBe(URL)
    expect('f1.sec1.bg_p2' in flat).toBe(false)
  })

  it('a background recording with parts but no saved answer still gets its links', async () => {
    const flat = await generateFlatResponse(response({ value: '', recordingPart: 2 }), false, 'group-x')
    expect(flat['f1.sec1.bg']).toBe(URL)
    expect(flat['f1.sec1.bg_p2']).toBe(URL + '?part=2')
  })

  it('an unanswered recording has no link', async () => {
    const flat = await generateFlatResponse(response({ value: '', recordingPart: 0 }), false, 'group-x')
    expect(String(flat['f1.sec1.bg'])).not.toContain('group-responses/variable')
    expect('f1.sec1.bg_p2' in flat).toBe(false)
  })

  it('a part count a device made up is capped, so one record cannot stall the export', async () => {
    const flat = await generateFlatResponse(response({ value: 'blob:https://x/1', recordingPart: 1e9 }), false, 'group-x')
    const partColumns = Object.keys(flat).filter(key => /^f1.sec1.bg_pd+$/.test(key))
    expect(partColumns.length).toBeLessThanOrEqual(99)
    expect(flat['f1.sec1.bg_p2']).toBe(URL + '?part=2')
  })
})
