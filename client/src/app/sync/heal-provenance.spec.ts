import { healImmutableStampErrors, isImmutableStampError } from './heal-provenance';

const REASON = 'The createdBy stamp on an existing record is immutable.'

function fakeDb (docs: any) {
  return {
    docs,
    get: async (id) => { if (!docs[id]) { throw new Error('missing') } return { ...docs[id] } },
    put: async (doc) => { docs[doc._id] = doc; return { ok: true } }
  }
}

// The server read is a plain function on purpose — see the header of heal-provenance.ts. Anything
// not readable (out of scope, absent, offline) resolves null, which is what the proxy's filter
// produces for a document this user may not have.
function serverWith (docs: any) {
  return async (id) => docs[id] || null
}

describe('healImmutableStampErrors', () => {

  it('recognises only the provenance refusal', () => {
    expect(isImmutableStampError({reason: REASON})).toBe(true)
    expect(isImmutableStampError({reason: 'A record cannot be attributed to another user.'})).toBe(false)
    expect(isImmutableStampError({})).toBe(false)
    expect(isImmutableStampError(null)).toBe(false)
  })

  it('adopts the server stamp and keeps the local edit', async () => {
    const local = fakeDb({a: {_id: 'a', _rev: '2-x', createdBy: 'me', score: 9}})
    const healed = await healImmutableStampErrors(
      [{id: 'a', reason: REASON}], local, serverWith({a: {_id: 'a', createdBy: 'her', score: 4}}))
    expect(healed).toBe(1)
    expect(local.docs['a'].createdBy).toBe('her')
    expect(local.docs['a'].score).toBe(9)
  })

  it('leaves documents refused for any other reason alone, and reads nothing for them', async () => {
    const local = fakeDb({a: {_id: 'a', createdBy: 'me'}})
    let reads = 0
    const read = async (id) => { reads++; return {_id: id, createdBy: 'her'} }
    expect(await healImmutableStampErrors([{id: 'a', reason: 'forbidden'}], local, read)).toBe(0)
    expect(local.docs['a'].createdBy).toBe('me')
    expect(reads).toBe(0)
  })

  it('does nothing when the record is unreadable, or the stamps already agree', async () => {
    const local = fakeDb({a: {_id: 'a', createdBy: 'me'}, b: {_id: 'b', createdBy: 'her'}})
    const read = serverWith({b: {_id: 'b', createdBy: 'her'}})   // 'a' is out of scope
    expect(await healImmutableStampErrors(
      [{id: 'a', reason: REASON}, {id: 'b', reason: REASON}], local, read)).toBe(0)
    expect(local.docs['a'].createdBy).toBe('me')
  })

  it('keeps going when one document throws, and repairs the rest', async () => {
    const local = fakeDb({b: {_id: 'b', createdBy: 'me'}})
    const read = async (id) => {
      if (id === 'boom') { throw new Error('network') }
      return {_id: id, createdBy: 'her'}
    }
    const healed = await healImmutableStampErrors(
      [{id: 'boom', reason: REASON}, {id: 'b', reason: REASON}], local, read)
    expect(healed).toBe(1)
    expect(local.docs['b'].createdBy).toBe('her')
  })

  it('is inert without errors, a database, or a reader', async () => {
    const read = serverWith({})
    expect(await healImmutableStampErrors(null, fakeDb({}), read)).toBe(0)
    expect(await healImmutableStampErrors([{id: 'a', reason: REASON}], null, read)).toBe(0)
    expect(await healImmutableStampErrors([{id: 'a', reason: REASON}], fakeDb({}), null)).toBe(0)
  })

})
