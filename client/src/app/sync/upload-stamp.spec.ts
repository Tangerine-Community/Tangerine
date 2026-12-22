import { uploadWithStamp } from './upload-stamp'
import PouchDB from 'pouchdb'
import { UserDatabase } from '../shared/_classes/user-database.class'
import { TangyFormsQueries } from '../tangy-forms/tangy-forms.queries'

describe('uploadWithStamp', () => {
  const NOW = 1790190000000
  let docs: any
  const db = {
    upsert: async (id, diff) => {
      const current = docs[id] ? { ...docs[id] } : { _id: id }
      const next = diff(current)
      if (next) { docs[id] = { ...next, _rev: 'next' } }
    }
  }

  beforeEach(() => {
    docs = {
      a: { _id: 'a', _rev: '1-a', uploadDatetime: '' },
      b: { _id: 'b', _rev: '1-b' }
    }
  })

  it('stamps BEFORE the upload, so the stamp travels inside what is uploaded', async () => {
    let seenDuringUpload
    await uploadWithStamp(db, ['a', 'b'], async () => { seenDuringUpload = [docs.a.uploadDatetime, docs.b.uploadDatetime] }, undefined, NOW)
    expect(seenDuringUpload).toEqual([NOW, NOW])
  })

  it('keeps the stamp when the upload succeeds', async () => {
    const result = await uploadWithStamp(db, ['a'], async () => 'ok', undefined, NOW)
    expect(result).toBe('ok')
    expect(docs.a.uploadDatetime).toBe(NOW)
  })

  it('rolls the stamp back when the upload throws, and rethrows', async () => {
    await expectAsync(uploadWithStamp(db, ['a', 'b'], async () => { throw new Error('offline') }, undefined, NOW)).toBeRejectedWithError('offline')
    expect(docs.a.uploadDatetime).toBe('')
    expect(docs.b.uploadDatetime).toBe('')
  })

  it('rolls the stamp back when the upload reports a failure', async () => {
    const result = await uploadWithStamp(db, ['a'], async () => ({ pushError: 'denied' }), r => !!r.pushError, NOW)
    expect(result).toEqual({ pushError: 'denied' })
    expect(docs.a.uploadDatetime).toBe('')
  })

  it('rolls back only the ids the failure check names', async () => {
    await uploadWithStamp(db, ['a', 'b'], async () => 'partly', () => ['b'], NOW)
    expect(docs.a.uploadDatetime).toBe(NOW)
    expect(docs.b.uploadDatetime).toBe('')
  })

  it('accepts an async failure check', async () => {
    await uploadWithStamp(db, ['a'], async () => 'x', async () => true, NOW)
    expect(docs.a.uploadDatetime).toBe('')
  })

  it('does not touch a record that was edited during a failed upload', async () => {
    // The edit cleared the stamp and wrote new content; the rollback must not write over it.
    await uploadWithStamp(db, ['a'], async () => {
      docs.a = { ...docs.a, _rev: '3-edit', answer: 'new', uploadDatetime: '' }
      throw new Error('offline')
    }, undefined, NOW).catch(() => null)
    expect(docs.a._rev).toBe('3-edit')
  })

  it('never stamps a roster-owned record', async () => {
    // A stamp is a revision the server's roster guard refuses, and that refusal fails the whole push.
    docs.r = { _id: 'r', _rev: '1-r', rosterOwned: true }
    await uploadWithStamp(db, ['r'], async () => 'ok', undefined, NOW)
    expect(docs.r._rev).toBe('1-r')
    expect(docs.r.uploadDatetime).toBeUndefined()
  })

  it('never creates a record that does not exist', async () => {
    await uploadWithStamp(db, ['gone'], async () => 'ok', undefined, NOW)
    expect(docs.gone).toBeUndefined()
  })
})

describe('uploadWithStamp against real PouchDB: one device, one server', () => {
  // The two-way sync as far as the stamp is concerned: the real upload-queue view, then a
  // checkpointed push. Edits go through the real UserDatabase.put, which is what clears the stamp.
  const FORM = 'form1'
  const IDS = ['a', 'b', 'c']
  let userDb: UserDatabase
  let device: any
  let server: any

  const response = (id: string) => ({ _id: id, collection: 'TangyFormResponse', complete: true, form: { id: FORM }, items: [] })

  async function queue () {
    const result = await device.query('tangy-form/responsesLockedAndNotUploaded', { keys: [FORM] })
    return result.rows.map(row => row.id).sort()
  }

  async function sync () {
    const queued = await queue()
    const result: any = await uploadWithStamp(device, queued, () => device.replicate.to(server, { filter: doc => !doc._id.startsWith('_design/') }))
    return { queued, written: result.docs_written }
  }

  async function revs (db: any) {
    return (await db.allDocs({ keys: IDS })).rows.map(row => row.value && row.value.rev)
  }

  beforeEach(async () => {
    const suffix = Date.now() + '-' + Math.random().toString(36).slice(2)
    userDb = new UserDatabase('stamp-device-' + suffix, 'user-uuid', '', 'device-abc', false, 'build1', 'test', 'group1')
    device = userDb.db
    server = new PouchDB('stamp-server-' + suffix)
    await device.put({ _id: '_design/tangy-form', views: { responsesLockedAndNotUploaded: TangyFormsQueries.responsesLockedAndNotUploaded } })
    for (const id of IDS) { await userDb.put(response(id)) }
    const first = await sync()
    expect(first.queued).toEqual(IDS)
    expect(first.written).toBe(3)
  })

  afterEach(async () => {
    await device.destroy()
    await server.destroy()
  })

  it('uploads each new record once, with the stamp inside the uploaded revision', async () => {
    expect(await revs(server)).toEqual(await revs(device))
    for (const id of IDS) { expect((await server.get(id)).uploadDatetime).toBeGreaterThan(0) }
  })

  it('a sync with nothing edited stamps nothing and uploads nothing', async () => {
    const before = await revs(device)
    const again = await sync()
    expect(again.queued).toEqual([])
    expect(again.written).toBe(0)
    expect(await revs(device)).toEqual(before)
    expect(await revs(server)).toEqual(before)
  })

  it('an edited record is queued and uploaded stamped, and it is the only one', async () => {
    const [aBefore, , cBefore] = await revs(device)
    await userDb.put({ ...(await device.get('b')), answer: 'edited' })
    expect(await queue()).toEqual(['b'])

    const afterEdit = await sync()
    expect(afterEdit.written).toBe(1)
    const [aAfter, , cAfter] = await revs(device)
    expect([aAfter, cAfter]).toEqual([aBefore, cBefore])
    expect(await revs(server)).toEqual(await revs(device))
    const serverB = await server.get('b')
    expect(serverB.answer).toBe('edited')
    expect(serverB.uploadDatetime).toBeGreaterThan(0)

    const quiet = await sync()
    expect(quiet.queued).toEqual([])
    expect(quiet.written).toBe(0)
  })

  it('an edit in the same millisecond as the stamp is still queued, because the edit clears the stamp', async () => {
    // Time alone cannot see this edit: tangerineModifiedOn equals uploadDatetime, and the queue view
    // only compares the two. Only UserDatabase.put clearing the stamp puts the record back in the queue.
    const b = await device.get('b')
    const nowSpy = spyOn(Date, 'now').and.returnValue(b.uploadDatetime)
    await userDb.put({ ...b, answer: 'edited' })
    nowSpy.and.callThrough()
    expect((await device.get('b')).tangerineModifiedOn).toBe(b.uploadDatetime)
    expect(await queue()).toEqual(['b'])
    expect((await sync()).written).toBe(1)
  })
})
