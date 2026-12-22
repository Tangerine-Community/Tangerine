/**
 * The server stamps who resolved a conflict in the `<groupId>-log` audit entry: it overwrites the
 * browser-supplied `user` with `req.user` (overwrite, not validate, so no client change is needed).
 */
jest.mock('axios', () => jest.fn())
const axios = require('axios')
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {} } }))

const GROUP = 'group-abc'
const proxy = require('./editor-couch-proxy.js')

const send = async (method, db, couchPath, body, user) => {
  axios.mockReset()
  axios.mockResolvedValue({ status: 201, data: { ok: true } })
  const res = { status () { return this }, send () { return this } }
  await proxy({ method, params: { groupId: GROUP, db, couchPath: couchPath.split('/').filter(Boolean) }, query: {}, body, user }, res)
  return axios.mock.calls[0] ? axios.mock.calls[0][0] : null
}

beforeEach(() => { process.env.T_COUCHDB_ENDPOINT = 'http://admin:pw@couch:5984/' })

describe('conflict-resolution attribution', () => {
  it('replaces a forged user with the session identity', async () => {
    const sent = await send('POST', `${GROUP}-log`, '', { action: 'MERGE', docId: 'd1', user: 'victim' }, { name: 'attacker' })
    expect(sent.data.user).toBe('attacker')
  })

  it('stamps the identity when the client sends none', async () => {
    const sent = await send('POST', `${GROUP}-log`, '', { action: 'ARCHIVE', docId: 'd1' }, { name: 'alice' })
    expect(sent.data.user).toBe('alice')
  })

  it('leaves the rest of the entry untouched', async () => {
    const sent = await send('POST', `${GROUP}-log`, '', { action: 'MERGE', docId: 'd1', comment: 'kept' }, { name: 'alice' })
    expect(sent.data.action).toBe('MERGE')
    expect(sent.data.comment).toBe('kept')
  })

  it('stamps a PUT as well as a POST', async () => {
    const sent = await send('PUT', `${GROUP}-log`, 'some-log-id', { action: 'MERGE', user: 'victim' }, { name: 'alice' })
    expect(sent.data.user).toBe('alice')
  })

  it('does not touch documents written to the group database', async () => {
    // A merged response document has its own `user`-shaped fields with unrelated meaning. Only the
    // audit log's attribution is ours to set.
    const sent = await send('PUT', GROUP, 'response-1', { _id: 'response-1', user: 'do-not-touch' }, { name: 'alice' })
    expect(sent.data.user).toBe('do-not-touch')
  })

  it('does not invent a body on a GET', async () => {
    const sent = await send('GET', `${GROUP}-log`, '_all_docs', undefined, { name: 'alice' })
    expect(sent.data).toBeUndefined()
  })

  it('survives an unexpectedly missing session without corrupting the entry', async () => {
    // Defence in depth: the route is behind isAuthenticated, so this should be unreachable. If it
    // ever is reachable, leaving the claim in place would be worse than recording nothing.
    const sent = await send('POST', `${GROUP}-log`, '', { action: 'MERGE', user: 'victim' }, undefined)
    expect(sent.data.user).toBeUndefined()
  })

  it('does not stamp a non-object body', async () => {
    const sent = await send('POST', `${GROUP}-log`, '_bulk_get', 'not-an-object', { name: 'alice' })
    expect(sent.data).toBe('not-an-object')
  })
})
