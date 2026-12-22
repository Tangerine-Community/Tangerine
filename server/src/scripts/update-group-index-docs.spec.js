/**
 * update-group-search-index.js / update-group-archived-index.js: only a 404 means "no design doc yet".
 * A failed read must not be followed by a blind write; the function returns false so the CLI exits non-zero.
 */
const mockDb = { get: jest.fn(), put: jest.fn() }
jest.mock('../db.js', () => jest.fn(() => mockDb))
jest.mock('fs-extra', () => ({ readJSON: jest.fn(async () => [{ id: 'f', searchSettings: { shouldIndex: true, variablesToIndex: ['name'] } }]) }))

const cases = [
  ['search', require('./update-group-search-index.js').updateGroupSearchIndex, '_design/search'],
  ['archived', require('./update-group-archived-index.js').updateGroupArchivedIndex, '_design/archived']
]

beforeEach(() => { mockDb.get.mockReset(); mockDb.put.mockReset(); jest.spyOn(console, 'log').mockImplementation(() => {}); jest.spyOn(console, 'error').mockImplementation(() => {}) })
afterEach(() => jest.restoreAllMocks())

describe.each(cases)('%s index', (name, update, ddocId) => {
  it('creates the design doc when it is missing (admit case)', async () => {
    mockDb.get.mockRejectedValue(Object.assign(new Error('missing'), { status: 404 }))
    mockDb.put.mockResolvedValue({ ok: true })
    expect(await update('group-x')).toBe(true)
    expect(mockDb.put).toHaveBeenCalledTimes(1)
    expect(mockDb.put.mock.calls[0][0]._id).toBe(ddocId)
    expect(mockDb.put.mock.calls[0][0]._rev).toBeUndefined()
  })

  it('updates an existing design doc with its _rev (admit case)', async () => {
    mockDb.get.mockResolvedValue({ _id: ddocId, _rev: '3-a', views: { [name]: { map: 'old' } } })
    mockDb.put.mockResolvedValue({ ok: true })
    expect(await update('group-x')).toBe(true)
    expect(mockDb.put.mock.calls[0][0]._rev).toBe('3-a')
  })

  it('does not write, and reports failure, when the read fails for a reason other than 404', async () => {
    mockDb.get.mockRejectedValue(Object.assign(new Error('couch down'), { status: 500 }))
    expect(await update('group-x')).toBe(false)
    expect(mockDb.put).not.toHaveBeenCalled()
  })

  it('reports failure when the write fails', async () => {
    mockDb.get.mockRejectedValue(Object.assign(new Error('missing'), { status: 404 }))
    mockDb.put.mockRejectedValue(Object.assign(new Error('conflict'), { status: 409 }))
    expect(await update('group-x')).toBe(false)
  })
})

describe.each([['update-group-search-index.js'], ['update-group-archived-index.js']])('%s CLI', (file) => {
  it('sets a non-zero exit code when the update fails', () => {
    const src = require('fs').readFileSync(require('path').join(__dirname, file), 'utf8')
    expect(src).toMatch(/if \(!ok\) process\.exitCode = 1/)
  })
})
