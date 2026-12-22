/** A reporting batch covers every group in the `groups` database, also one made after the server started. */
const fs = require('fs')
const os = require('os')
const path = require('path')

const mockDir = fs.mkdtempSync(path.join(os.tmpdir(), 'reporting-worker-'))
const mockGroupsDb = { allDocs: jest.fn() }
const mockChanges = {}
const mockProcessor = jest.fn(async () => {})

jest.mock('./constants', () => ({
  REPORTING_WORKER_PAUSE_LENGTH: 1,
  REPORTING_WORKER_STATE: `${mockDir}/state.json`,
  REPORTING_WORKER_RUNNING: `${mockDir}/running`,
  REPORTING_WORKER_PAUSE: `${mockDir}/pause`
}))
jest.mock('./data-processing', () => ({ changeProcessor: (...args) => mockProcessor(...args) }))
jest.mock('tangy-log', () => ({ log: { info: jest.fn(), debug: jest.fn(), warn: jest.fn(), error: jest.fn() } }))
jest.mock('pouchdb', () => ({
  defaults: () => function (name) {
    if (name === 'groups') return mockGroupsDb
    return { name, changes: async ({ since }) => ({ results: (mockChanges[name] || []).filter(c => c.seq > since) }) }
  }
}))

const { log } = require('tangy-log')
const { batch } = require('./reporting-worker')

const STATE = `${mockDir}/state.json`
const readState = () => JSON.parse(fs.readFileSync(STATE, 'utf8'))
const groupRows = (...ids) => ({ rows: ids.map(id => ({ id })) })

beforeEach(() => {
  jest.clearAllMocks()
  for (const name of Object.keys(mockChanges)) delete mockChanges[name]
  fs.writeFileSync(STATE, JSON.stringify({ databases: [{ name: 'group-old', sequence: 5 }], pouchDbDefaults: { prefix: 'x' } }))
})
afterAll(() => fs.rmSync(mockDir, { recursive: true, force: true }))

it('processes a group made after the server started, from its first change', async () => {
  mockGroupsDb.allDocs.mockResolvedValue(groupRows('_design/x', 'group-new', 'group-old'))
  mockChanges['group-new'] = [{ seq: 1, id: 'a' }, { seq: 2, id: 'b' }]
  await batch()
  expect(mockProcessor.mock.calls.map(([change, db]) => [db.name, change.id])).toEqual([['group-new', 'a'], ['group-new', 'b']])
  expect(readState().databases).toEqual([{ name: 'group-old', sequence: 5 }, { name: 'group-new', sequence: 2 }])
})

it('keeps the position of a group it already knows', async () => {
  mockGroupsDb.allDocs.mockResolvedValue(groupRows('group-old'))
  mockChanges['group-old'] = [{ seq: 4, id: 'done' }, { seq: 6, id: 'next' }]
  await batch()
  expect(mockProcessor.mock.calls.map(([change]) => change.id)).toEqual(['next'])
  expect(readState().databases).toEqual([{ name: 'group-old', sequence: 6 }])
})

it('still processes the known groups when the list of groups cannot be read', async () => {
  mockGroupsDb.allDocs.mockRejectedValue(new Error('down'))
  mockChanges['group-old'] = [{ seq: 6, id: 'next' }]
  await batch()
  expect(mockProcessor).toHaveBeenCalledTimes(1)
  expect(log.error).toHaveBeenCalledWith(expect.stringContaining('down'))
})
