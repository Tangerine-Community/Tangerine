import { preserveProvenance } from './preserve-provenance'

// The permanent sync failure of 2026-08-26: a rebuilt document carried only `_rev`, the stamper
// claimed the orphaned record for the current user, and the server refused every push after that
// with "The createdBy stamp on an existing record is immutable."
describe('preserveProvenance', () => {

  let written: any

  function dbOver (prior: any) {
    return {
      get: async (id: string) => {
        if (!prior || prior._id !== id) { throw { status: 404, name: 'not_found' } }
        return { ...prior }
      }
    }
  }

  it('restores the stamps a rebuilt document dropped', async () => {
    const db = dbOver({ _id: 'student-log_a_b_c', _rev: '1-a', createdBy: 'teacher-one', collectedAt: 111 })
    // Exactly what the upsert writers hand over: a fresh object plus the revision.
    written = await preserveProvenance({ _id: 'student-log_a_b_c', _rev: '1-a', type: 'student-log', value: 2 }, db)
    expect(written.createdBy).toBe('teacher-one')
    expect(written.collectedAt).toBe(111)
    expect(written.value).toBe(2)
  })

  it('preserves, never overwrites — an explicit stamp on the incoming document wins', async () => {
    const db = dbOver({ _id: 'x', _rev: '1-a', createdBy: 'teacher-one', collectedAt: 111 })
    written = await preserveProvenance({ _id: 'x', _rev: '1-a', createdBy: 'teacher-two', collectedAt: 222 }, db)
    expect(written.createdBy).toBe('teacher-two')
    expect(written.collectedAt).toBe(222)
  })

  it('restores just the half that is missing', async () => {
    const db = dbOver({ _id: 'x', _rev: '1-a', createdBy: 'teacher-one', collectedAt: 111 })
    written = await preserveProvenance({ _id: 'x', _rev: '1-a', createdBy: 'teacher-two' }, db)
    expect(written.createdBy).toBe('teacher-two')
    expect(written.collectedAt).toBe(111)
  })

  it('reads nothing for a brand new document', async () => {
    let reads = 0
    const db = { get: async () => { reads++; throw { status: 404 } } }
    written = await preserveProvenance({ _id: 'new-one', type: 'student-log' }, db)
    expect(reads).toBe(0)
    expect(written.createdBy).toBeUndefined()
  })

  it('reads nothing when both stamps are already there', async () => {
    let reads = 0
    const db = { get: async () => { reads++; throw { status: 404 } } }
    await preserveProvenance({ _id: 'x', _rev: '1-a', createdBy: 'a', collectedAt: 1 }, db)
    expect(reads).toBe(0)
  })

  it('hands the document back when there is no prior document to read', async () => {
    written = await preserveProvenance({ _id: 'gone', _rev: '1-a', type: 'student-log' }, dbOver(null))
    expect(written._id).toBe('gone')
  })
})
