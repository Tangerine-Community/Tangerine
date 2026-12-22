/**
 * `doesUserExist` answered `true` on ANY database error ("assume user exists"). The register route then
 * refused a free username as taken (409) and the editor's username check said "taken" during an outage --
 * an outage reported as a fact about the name. It now throws; its callers answer 500 or refuse login.
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} } }))
const mockFind = jest.fn()
jest.mock('./db.js', () => function FakeDB () {
  return { find: (...a) => mockFind(...a), createIndex: async () => ({}) }
})
const { doesUserExist } = require('./auth')

beforeEach(() => mockFind.mockReset())

describe('doesUserExist', () => {
  it('a database failure throws instead of answering "exists"', async () => {
    mockFind.mockRejectedValue(Object.assign(new Error('down'), { status: 500 }))
    await expect(doesUserExist('free-name')).rejects.toThrow('down')
  })
  it('ADMIT: an unknown username answers false', async () => {
    mockFind.mockResolvedValue({ docs: [] })
    expect(await doesUserExist('free-name')).toBeFalsy()
  })
  it('ADMIT: a known username answers true', async () => {
    mockFind.mockResolvedValue({ docs: [{ username: 'taken' }] })
    expect(await doesUserExist('taken')).toBe(true)
  })
})
