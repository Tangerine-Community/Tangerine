// `accessRevision` on `user-trust:<id>` is bumped when a reconcile removes the user from any `accessUserIds`;
// the tablet re-onboards when it moves (a tablet never receives the revision that drops its own user).
const store = new Map()
jest.mock('../routes/device-credential-issue', () => ({
  trustDocId: (id) => `user-trust:${id}`,
  ensureDevicesDb: async () => {},
  devicesDb: () => ({
    get: async (id) => {
      if (!store.has(id)) throw Object.assign(new Error('missing'), { status: 404 })
      return JSON.parse(JSON.stringify(store.get(id)))
    },
    put: async (doc) => { store.set(doc._id, doc); return { ok: true } }
  })
}))

const { removedTeachers, bumpAccessRevision, noteAccessRemoved } = require('./access-revision')

beforeEach(() => store.clear())

describe('removedTeachers', () => {
  it('unions every teacher a pass took off a list', () => {
    expect(removedTeachers([
      { _id: 'a', extra: ['t1'], missing: ['t9'] },
      { _id: 'b', extra: ['t2', 't1'] },
      { _id: 'c', extra: [] }
    ]).sort()).toEqual(['t1', 't2'])
  })
  it('ADMIT: a teacher only ADDED to a list is not a removal', () => {
    expect(removedTeachers([{ _id: 'a', extra: [], missing: ['t1'] }])).toEqual([])
  })
})

describe('bumpAccessRevision', () => {
  it('moves each named teacher\'s counter by one, keeping the rest of her trust document', async () => {
    store.set('user-trust:t1', { _id: 'user-trust:t1', syncTrustState: 'trusted' })
    store.set('user-trust:t2', { _id: 'user-trust:t2', syncTrustState: 'trusted', accessRevision: 3 })
    await bumpAccessRevision('group-x', ['t1', 't2'])
    expect(store.get('user-trust:t1')).toMatchObject({ syncTrustState: 'trusted', accessRevision: 1 })
    expect(store.get('user-trust:t2').accessRevision).toBe(4)
  })
  it('ADMIT: a teacher not named keeps her counter', async () => {
    store.set('user-trust:t1', { _id: 'user-trust:t1', syncTrustState: 'trusted', accessRevision: 2 })
    store.set('user-trust:t2', { _id: 'user-trust:t2', syncTrustState: 'trusted', accessRevision: 5 })
    await bumpAccessRevision('group-x', ['t1'])
    expect(store.get('user-trust:t2').accessRevision).toBe(5)
  })
  it('creates no trust document for a teacher who has none -- she has no tablet to rebuild', async () => {
    await bumpAccessRevision('group-x', ['ghost'])
    expect(store.has('user-trust:ghost')).toBe(false)
  })
  it('does nothing without a group or without removals', async () => {
    store.set('user-trust:t1', { _id: 'user-trust:t1', accessRevision: 1 })
    await bumpAccessRevision(undefined, ['t1'])
    await bumpAccessRevision('group-x', [])
    expect(store.get('user-trust:t1').accessRevision).toBe(1)
  })
})

describe('noteAccessRemoved', () => {
  it('reads the group from the database handle', async () => {
    store.set('user-trust:t1', { _id: 'user-trust:t1' })
    await noteAccessRemoved({ name: 'group-x' }, [{ extra: ['t1'] }])
    expect(store.get('user-trust:t1').accessRevision).toBe(1)
  })
  it('a failed bump THROWS 503: a lost bump leaves the record on her tablet for good', async () => {
    store.set('user-trust:t1', { _id: 'user-trust:t1' })
    const broken = { name: 'group-x' }
    jest.spyOn(require('../routes/device-credential-issue'), 'devicesDb').mockReturnValueOnce({
      get: async () => { throw Object.assign(new Error('down'), { status: 500 }) }, put: async () => {}
    })
    await expect(noteAccessRemoved(broken, [{ extra: ['t1'] }])).rejects.toMatchObject({ status: 503, code: 'access_revision_failed' })
  })
})
