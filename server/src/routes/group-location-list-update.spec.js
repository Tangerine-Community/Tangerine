/**
 * POST /app/:groupId/location-list/update — writes a location node (or the whole list) into the group's
 * content dir. fs is mocked so nothing touches disk; the containment guard is asserted so a traversal in
 * the body cannot escape the group dir.
 */
jest.mock('tangy-log', () => ({ log: { error () {}, info () {}, warn () {} } }))
const mockWriteFile = jest.fn((p, d, cb) => cb(null))
jest.mock('fs', () => ({ writeFile: mockWriteFile, existsSync: () => true, mkdir: (p, cb) => cb && cb(null) }))

const path = require('path')
const update = require('./group-location-list-update.js')

const GROUP_DIR = '/tangerine/client/content/groups/group-A/'
function mockRes () {
  return { code: 200, payload: undefined, sendStatus (c) { this.code = c; return this }, status (c) { this.code = c; return this }, send (p) { this.payload = p; return this } }
}
const run = (body, groupId = 'group-A') => {
  const res = mockRes()
  return Promise.resolve(update({ body, params: { groupId } }, res)).then(() => res)
}

beforeEach(() => mockWriteFile.mockClear())

describe('group-location-list-update', () => {
  it('writes a normal node to locations/<id>.json', async () => {
    const res = await run({ id: 'D1', label: 'Alpha' })
    expect(res.code).toBe(200)
    expect(mockWriteFile.mock.calls[0][0]).toBe(path.posix.join(GROUP_DIR, 'locations', 'D1.json'))
    expect(mockWriteFile.mock.calls[0][1]).toBe(JSON.stringify({ id: 'D1', label: 'Alpha' }))
  })

  it('writes the whole list to the locationId path when id is location-list.json', async () => {
    const res = await run({ id: 'location-list.json', locationId: 'location-list.json' })
    expect(res.code).toBe(200)
    expect(mockWriteFile.mock.calls[0][0]).toBe(path.posix.join(GROUP_DIR, 'location-list.json'))
  })

  it('refuses a path-traversal id with 400 and does not write', async () => {
    const res = await run({ id: '../../../../etc/evil', label: 'x' })
    expect(res.code).toBe(400)
    expect(mockWriteFile).not.toHaveBeenCalled()
  })

  it('refuses a path-traversal locationId with 400 and does not write', async () => {
    const res = await run({ id: 'location-list.json', locationId: '../../../../etc/evil' })
    expect(res.code).toBe(400)
    expect(mockWriteFile).not.toHaveBeenCalled()
  })

  // Audit run-1 #17: the containment guard only kept writes inside the group dir, and that dir holds
  // forms.json, app-config.json and every form.html. A location editor could overwrite any of them.
  it('writes a whole list to locations/<id>.json', async () => {
    const res = await run({ id: 'location-list.json', locationId: 'locations/region-2.json' })
    expect(res.code).toBe(200)
    expect(mockWriteFile.mock.calls[0][0]).toBe(path.posix.join(GROUP_DIR, 'locations', 'region-2.json'))
  })
  it.each([['forms.json'], ['client/app-config.json'], ['form-1/form.html'], ['locations/../forms.json'], ['locations/x.html']])('refuses whole-list locationId %s', async (locationId) => {
    const res = await run({ id: 'location-list.json', locationId })
    expect(res.code).toBe(400)
    expect(mockWriteFile).not.toHaveBeenCalled()
  })
  it.each([['../forms'], ['../app-config'], ['a/b'], [undefined]])('refuses node id %j', async (id) => {
    const res = await run({ id, label: 'x' })
    expect(res.code).toBe(400)
    expect(mockWriteFile).not.toHaveBeenCalled()
  })

  it('reports a write failure as 500', async () => {
    mockWriteFile.mockImplementationOnce((p, d, cb) => cb(new Error('disk full')))
    const res = await run({ id: 'D1', label: 'x' })
    expect(res.code).toBe(500)
  })
})
