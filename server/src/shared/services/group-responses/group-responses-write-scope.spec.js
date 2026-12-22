/**
 * GroupResponsesService create/update write with the admin credential, so the roster-guard never runs;
 * writeRefusal applies its rules to the final document against the stored one before any put (403, nothing written).
 */
jest.mock('tangy-log', () => ({ log: { info () {}, warn () {}, error () {}, debug () {} }, clog () {} }))
jest.mock('../../../scripts/update-group-search-index.js', () => ({ updateGroupSearchIndex: async () => {} }))
jest.mock('../../../scripts/update-group-archived-index.js', () => ({ updateGroupArchivedIndex: async () => {} }))
jest.mock('../../../modules/index.js', () => () => ({}))
jest.mock('../../../db', () => function DB () { return {} })

const { ForbiddenException } = require('@nestjs/common')
const { GroupResponsesService } = require('./group-responses.service')

const G = 'group-a'
let stored
const fakeDb = {
  get: async (id) => {
    if (stored.has(id)) return { ...stored.get(id) }
    throw Object.assign(new Error('missing'), { status: 404 })
  },
  put: async (doc) => {
    const prev = stored.get(doc._id)
    if (prev && prev._rev !== doc._rev) throw Object.assign(new Error('conflict'), { status: 409 })
    stored.set(doc._id, { ...doc, _rev: `${prev ? 2 : 1}-x` })
    return { ok: true, id: doc._id }
  }
}
const service = new GroupResponsesService({ instantiate: () => fakeDb })

beforeEach(() => { stored = new Map() })

const refusal = async (promise) => {
  const e = await promise.then(() => null, (err) => err)
  expect(e).toBeInstanceOf(ForbiddenException)
  expect(e.getResponse()).toEqual({ error: 'write_refused', reason: expect.any(String) })
  return e.getResponse().reason
}

describe('create', () => {
  test('refuses _design/roster-guard and writes nothing', async () => {
    expect(await refusal(service.create(G, { _id: '_design/roster-guard', validate_doc_update: 'x' }))).toMatch(/id/i)
    expect(stored.size).toBe(0)
  })
  test('refuses a server-owned id', async () => {
    expect(await refusal(service.create(G, { _id: 'module-registry', modules: [] }))).toMatch(/maintained by the server/)
    expect(stored.size).toBe(0)
  })
  test('refuses overwriting a roster-owned record by passing its _rev', async () => {
    stored.set('s1', { _id: 's1', _rev: '1-x', rosterOwned: true, name: 'A' })
    expect(await refusal(service.create(G, { _id: 's1', _rev: '1-x', rosterOwned: false, name: 'B' }))).toMatch(/roster import/)
    expect(stored.get('s1').name).toBe('A')
  })
  test('admits a new ordinary response', async () => {
    const doc = await service.create(G, { _id: 'r1', form: { id: 'f' } })
    expect(doc._id).toBe('r1')
  })
})

describe('update (and patch, which calls it)', () => {
  test('refuses a roster-owned record sent with rosterOwned:false', async () => {
    stored.set('s1', { _id: 's1', _rev: '1-x', rosterOwned: true, name: 'A' })
    expect(await refusal(service.update(G, { _id: 's1', rosterOwned: false, name: 'B' }))).toMatch(/roster import/)
    expect(stored.get('s1').name).toBe('A')
  })
  test('refuses before the no-_rev fallback put too', async () => {
    expect(await refusal(service.update(G, { _id: 'roster-template:student', fields: [] }))).toMatch(/maintained by the server/)
    expect(stored.size).toBe(0)
  })
  test('refuses setting a roster selector', async () => {
    stored.set('p1', { _id: 'p1', _rev: '1-x', form: { id: 'user-profile' } })
    expect(await refusal(service.update(G, { _id: 'p1', form: { id: 'user-profile' }, sisId: 'T-1' }))).toMatch(/cannot set sisId/)
  })
  test('writes against the revision it checked: a change after the check is a conflict, not an overwrite', async () => {
    stored.set('s9', { _id: 's9', _rev: '1-x', a: 1 })
    const realGet = fakeDb.get
    let reads = 0
    fakeDb.get = async (id) => {
      const doc = await realGet(id)
      // The roster import adopts the record right after the check read it.
      if (++reads === 1) stored.set('s9', { _id: 's9', _rev: '2-x', rosterOwned: true, a: 1 })
      return doc
    }
    let error
    try {
      await service.update(G, { _id: 's9', a: 2 }).catch((e) => { error = e })
    } finally {
      fakeDb.get = realGet
    }
    // The caller is told, never answered 200 with nothing saved.
    expect(error).toBeInstanceOf(require('@nestjs/common').ConflictException)
    expect(stored.get('s9')).toEqual({ _id: 's9', _rev: '2-x', rosterOwned: true, a: 1 })
  })

  test('admits an edit of an ordinary response', async () => {
    stored.set('r1', { _id: 'r1', _rev: '1-x', a: 1 })
    const doc = await service.update(G, { _id: 'r1', a: 2 })
    expect(doc.a).toBe(2)
  })
  test('admits archiving an ordinary response', async () => {
    stored.set('r1', { _id: 'r1', _rev: '1-x', a: 1 })
    const doc = await service.update(G, { _id: 'r1', a: 1, archived: true, archive: true })
    expect(doc.archived).toBe(true)
  })
})
