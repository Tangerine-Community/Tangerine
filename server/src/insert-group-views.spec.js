/**
 * The installer writes only the design docs whose code changed, and reports each written one.
 */
const mockDocs = {}
const mockPosts = []
let mockGetError = null
jest.mock('./db', () => class {
  constructor (name) { this.name = name }
  async get (id) {
    if (mockGetError) { throw mockGetError }
    const doc = mockDocs[`${this.name}/${id}`]
    if (!doc) { throw Object.assign(new Error('missing'), { status: 404 }) }
    return doc
  }
  async post (doc) { mockPosts.push(`${this.name}/${doc._id}`); mockDocs[`${this.name}/${doc._id}`] = { ...doc, _rev: '1-x' } }
})
jest.mock('tangy-log', () => ({ log: { info: () => {}, error: () => {} }, clog: () => {} }))
const insertGroupViews = require('./insert-group-views.js')
const views = require('./group-views.js')
const all = Object.keys(views).length

beforeEach(() => { Object.keys(mockDocs).forEach(k => delete mockDocs[k]); mockPosts.length = 0; mockGetError = null })

it('writes every view into a new group, the companion database ones included', async () => {
  const result = await insertGroupViews('group-a')
  expect(mockPosts).toHaveLength(all)
  expect(mockPosts).toContain('group-a-devices/_design/userTrustByToken')
  expect(result).toEqual({ written: all, unchanged: 0, failed: 0 })
})

it('writes nothing when only spacing and semicolons differ', async () => {
  await insertGroupViews('group-a')
  for (const doc of Object.values(mockDocs)) {
    for (const view of Object.values(doc.views)) { view.map = view.map.replace(/\n/g, '\r\n  ') + ';' }
  }
  mockPosts.length = 0
  expect(await insertGroupViews('group-a')).toEqual({ written: 0, unchanged: all, failed: 0 })
  expect(mockPosts).toEqual([])
})

it('writes only the changed view, and reports it before going on', async () => {
  await insertGroupViews('group-a')
  delete mockDocs['group-a/_design/responsesByUserProfileId'].views.responsesByUserProfileId.reduce
  mockPosts.length = 0
  const seen = []
  await insertGroupViews('group-a', async (database, view) => { seen.push([database, view, mockPosts.length]) })
  expect(mockPosts).toEqual(['group-a/_design/responsesByUserProfileId'])
  expect(seen).toEqual([['group-a', 'responsesByUserProfileId', 1]])
})

it('counts a view it could not read as failed and does not write it', async () => {
  mockGetError = Object.assign(new Error('timeout'), { status: 500 })
  expect(await insertGroupViews('group-a')).toEqual({ written: 0, unchanged: 0, failed: all })
  expect(mockPosts).toEqual([])
})
