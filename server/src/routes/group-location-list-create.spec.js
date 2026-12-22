/**
 * POST /app/:groupId/location-list/create — writes a new location node into the group's locations dir.
 * fs is mocked; the containment guard is asserted so a traversal in the body id cannot escape the dir.
 */
jest.mock('tangy-log', () => ({ log: { error () {}, info () {}, warn () {} } }))
const mockWriteFile = jest.fn((p, d, cb) => cb(null))
jest.mock('fs', () => ({ writeFile: mockWriteFile, existsSync: () => true, mkdir: (p, cb) => cb && cb(null) }))

const path = require('path')
const create = require('./group-location-list-create.js')

const LOCATIONS_DIR = '/tangerine/client/content/groups/group-A/locations'
function mockRes () {
  return { code: 200, payload: undefined, sendStatus (c) { this.code = c; return this }, status (c) { this.code = c; return this }, send (p) { this.payload = p; return this } }
}
const run = (body, groupId = 'group-A') => {
  const res = mockRes()
  return Promise.resolve(create({ body, params: { groupId } }, res)).then(() => res)
}

beforeEach(() => mockWriteFile.mockClear())

describe('group-location-list-create', () => {
  it('writes a new node to locations/<id>.json', async () => {
    const res = await run({ id: 'D9', label: 'New' })
    expect(res.code).toBe(200)
    expect(mockWriteFile.mock.calls[0][0]).toBe(path.posix.join(LOCATIONS_DIR, 'D9.json'))
  })

  it('refuses a path-traversal id with 400 and does not write', async () => {
    const res = await run({ id: '../../../../etc/evil', label: 'x' })
    expect(res.code).toBe(400)
    expect(mockWriteFile).not.toHaveBeenCalled()
  })

  it('reports a write failure as 500', async () => {
    mockWriteFile.mockImplementationOnce((p, d, cb) => cb(new Error('disk full')))
    const res = await run({ id: 'D9', label: 'x' })
    expect(res.code).toBe(500)
  })
})
