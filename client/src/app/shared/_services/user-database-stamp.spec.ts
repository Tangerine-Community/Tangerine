import { UserDatabase } from '../_classes/user-database.class';

/**
 * Every record written is stamped with a real (non-empty) device id; a presence check alone passes on ''.
 */
describe('device stamping on records', () => {

  function dbWith (deviceId: string) {
    const db = new UserDatabase('u1', 'user-uuid', '', deviceId, false, 'build1', 'test', 'group1')
    const written: any = {}
    db.db = { put: async (doc) => { Object.assign(written, doc); return { ok: true } } }
    return { db, written }
  }

  it('stamps the device id on put', async () => {
    const { db, written } = dbWith('device-abc')
    await db.put({ _id: 'x' })
    expect(written.deviceId).toBe('device-abc')
    expect(written.tangerineModifiedByDeviceId).toBe('device-abc')
  })

  it('writes an empty stamp when the caller hands it one, which is the bug that happened', () => {
    // Kept as documentation of the failure mode: the class is not the guard. `getUserDatabase`
    // passing a literal '' produced exactly this, and no assertion about the FIELD can catch it —
    // only reading a document off the wire did. If that call is ever edited, check the 4th argument.
    const { db } = dbWith('')
    expect(db.deviceId).toBe('')
  })

})

describe('an edit clears the upload stamp', () => {
  // Every save of a record goes through UserDatabase.put/post: form player, Teach class form,
  // dashboard.saveDoc, eval/student/placement logs. An edited record must upload again, so the
  // stamp goes. Sync writes the stamp through the raw upsert, never through here.
  function db () {
    const userDb = new UserDatabase('u1', 'user-uuid', '', 'device-abc', false, 'build1', 'test', 'group1')
    const written: any = {}
    userDb.db = { put: async (doc) => { Object.assign(written, doc); return { ok: true } }, post: async (doc) => { Object.assign(written, doc); return { ok: true } } }
    return { userDb, written }
  }

  it('on put', async () => {
    const { userDb, written } = db()
    await userDb.put({ _id: 'x', _rev: '2-a', uploadDatetime: 1790180000000 })
    expect(written.uploadDatetime).toBe('')
  })

  it('on post', async () => {
    const { userDb, written } = db()
    await userDb.post({ uploadDatetime: 1790180000000 })
    expect(written.uploadDatetime).toBe('')
  })
})

describe('a save that races the sync stamper', () => {

  function conflictingDb (current: any) {
    const state: any = { current, puts: [] }
    state.db = {
      put: async (doc) => {
        state.puts.push(doc)
        if (doc._rev !== state.current._rev) { throw { status: 409, name: 'conflict' } }
        state.current = { ...doc, _rev: '9-after' }
        return { ok: true, rev: '9-after' }
      },
      get: async () => ({ ...state.current })
    }
    return state
  }

  function dbOn (state: any) {
    const db = new UserDatabase('u1', 'user-uuid', '', 'device-abc', false, 'build1', 'test', 'group1')
    db.db = state.db
    return db
  }

  it('retries the write against the revision that is actually there', async () => {
    // The form was opened at rev 3, sync stamped the record to rev 4 mid-edit, Submit writes rev 3
    // and CouchDB refuses. The user cannot do anything about that, so the save recovers itself.
    const state = conflictingDb({ _id: 'x', _rev: '4-now', createdBy: 'her', answer: 'old' })
    await dbOn(state).put({ _id: 'x', _rev: '3-stale', answer: 'new' })
    expect(state.puts.length).toBe(2)
    expect(state.current.answer).toBe('new')
  })

  it('keeps the stamps the other writer just set', async () => {
    // The whole point: a retry that wrote our stale document verbatim would strip `createdBy` and
    // make the record unpushable — the exact failure this arc started with.
    const state = conflictingDb({
      _id: 'x', _rev: '4-now', createdBy: 'her', collectedAt: {Region: 'TZ54'}, location: {School: 's1'}
    })
    await dbOn(state).put({ _id: 'x', _rev: '3-stale', answer: 'new' })
    expect(state.current.createdBy).toBe('her')
    expect(state.current.collectedAt).toEqual({Region: 'TZ54'})
    expect(state.current.location).toEqual({School: 's1'})
  })

  it('lets this write win on its own fields', async () => {
    const state = conflictingDb({ _id: 'x', _rev: '4-now', createdBy: 'her', answer: 'old' })
    await dbOn(state).put({ _id: 'x', _rev: '3-stale', answer: 'new', createdBy: 'me' })
    expect(state.current.answer).toBe('new')
    expect(state.current.createdBy).toBe('me')
  })

  it('does not swallow any other failure', async () => {
    const db = new UserDatabase('u1', 'user-uuid', '', 'device-abc', false)
    db.db = { put: async () => { throw { status: 500, name: 'boom' } } }
    await expectAsync(db.put({ _id: 'x' })).toBeRejected()
  })

})
