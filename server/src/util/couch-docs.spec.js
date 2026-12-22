// `mutateDoc` re-reads the stored copy, lets `change(doc)` touch its own part and saves, retrying on a
// 409 against the fresh copy so neither writer loses the other's change. It never waits forever.
const { isNotFound, getOrNull, mutateDoc } = require('./couch-docs.js')

const conflict = () => Object.assign(new Error('Document update conflict.'), { status: 409, name: 'conflict' })
const missing = () => Object.assign(new Error('missing'), { status: 404, name: 'not_found' })

// A stand-in for PouchDB: get() returns a copy, put() refuses a stale or missing _rev like CouchDB.
function fakeDb (docs = {}) {
  const db = {
    stored: Object.fromEntries(Object.entries(docs).map(([id, d]) => [id, { ...d, _id: id, _rev: '1' }])),
    puts: 0,
    beforePut: null,
    async get (id) {
      if (!db.stored[id]) throw missing()
      return JSON.parse(JSON.stringify(db.stored[id]))
    },
    async put (next) {
      db.puts++
      if (db.beforePut) { const f = db.beforePut; db.beforePut = null; await f() }
      const current = db.stored[next._id]
      if ((current && next._rev !== current._rev) || (!current && next._rev)) throw conflict()
      const rev = String(Number(current ? current._rev : 0) + 1)
      db.stored[next._id] = { ...next, _rev: rev }
      return { ok: true, id: next._id, rev }
    }
  }
  return db
}

describe('isNotFound', () => {
  it('knows every shape PouchDB and CouchDB use for a missing document', () => {
    expect(isNotFound({ status: 404 })).toBe(true)
    expect(isNotFound({ statusCode: 404 })).toBe(true)
    expect(isNotFound({ name: 'not_found' })).toBe(true)
    expect(isNotFound({ error: 'not_found' })).toBe(true)
  })
  it('is false for every other failure, and for no error at all', () => {
    expect(isNotFound({ status: 500 })).toBe(false)
    expect(isNotFound({ status: 409, name: 'conflict' })).toBe(false)
    expect(isNotFound(new Error('ECONNREFUSED'))).toBe(false)
    expect(isNotFound(undefined)).toBe(false)
    expect(isNotFound(null)).toBe(false)
  })
})

describe('getOrNull', () => {
  it('returns the document', async () => {
    expect((await getOrNull(fakeDb({ a: { x: 1 } }), 'a')).x).toBe(1)
  })
  it('returns null for a missing document', async () => {
    expect(await getOrNull(fakeDb(), 'a')).toBeNull()
  })
  it('throws any other failure: a database blink is not "no document"', async () => {
    const db = { get: async () => { throw Object.assign(new Error('boom'), { status: 500 }) } }
    await expect(getOrNull(db, 'a')).rejects.toMatchObject({ status: 500 })
  })
})

describe('mutateDoc', () => {
  it('changes only the part the caller touches, and returns what change returned', async () => {
    const db = fakeDb({ a: { mine: 1, theirs: 1 } })
    expect(await mutateDoc(db, 'a', d => { d.mine = 2; return 'done' })).toBe('done')
    expect(db.stored.a).toMatchObject({ mine: 2, theirs: 1, _rev: '2' })
  })

  it('creates a missing document from the seed', async () => {
    const db = fakeDb()
    await mutateDoc(db, 'a', d => { d.mine = 1 }, { seed: () => ({ type: 'user-trust' }) })
    expect(db.stored.a).toMatchObject({ _id: 'a', type: 'user-trust', mine: 1, _rev: '1' })
  })

  it('without a seed, a missing document is an error, not a new one', async () => {
    const db = fakeDb()
    await expect(mutateDoc(db, 'a', d => { d.mine = 1 })).rejects.toMatchObject({ status: 404 })
    expect(db.stored.a).toBeUndefined()
  })

  it('re-reads and re-applies after a 409, keeping the other writer\'s change', async () => {
    const db = fakeDb({ a: { mine: 0, theirs: 0 } })
    db.beforePut = async () => { const d = await db.get('a'); d.theirs = 1; await db.put(d) }
    let calls = 0
    await mutateDoc(db, 'a', d => { calls++; d.mine = 1 })
    expect(calls).toBe(2)
    expect(db.stored.a).toMatchObject({ mine: 1, theirs: 1 })
  })

  it('a racing CREATE is a 409 too: the second creator re-reads and merges', async () => {
    const db = fakeDb()
    db.beforePut = async () => { await db.put({ _id: 'a', theirs: 1 }) }
    await mutateDoc(db, 'a', d => { d.mine = 1 }, { seed: () => ({}) })
    expect(db.stored.a).toMatchObject({ mine: 1, theirs: 1 })
  })

  it('gives up with a 409 after `attempts` conflicts, never looping forever', async () => {
    const db = fakeDb({ a: {} })
    db.put = async () => { db.puts++; throw conflict() }
    await expect(mutateDoc(db, 'a', d => { d.mine = 1 }, { attempts: 3 })).rejects.toMatchObject({ status: 409 })
    expect(db.puts).toBe(3)
  })

  it('throws a read failure that is not "missing" instead of overwriting the stored copy with a seed', async () => {
    const db = fakeDb({ a: { keep: 1 } })
    db.get = async () => { throw Object.assign(new Error('boom'), { status: 500 }) }
    await expect(mutateDoc(db, 'a', d => { d.keep = 0 }, { seed: () => ({}) })).rejects.toMatchObject({ status: 500 })
    expect(db.stored.a.keep).toBe(1)
  })

  it('throws any put failure that is not a conflict at once', async () => {
    const db = fakeDb({ a: {} })
    db.put = async () => { db.puts++; throw Object.assign(new Error('forbidden'), { status: 403 }) }
    await expect(mutateDoc(db, 'a', d => { d.mine = 1 })).rejects.toMatchObject({ status: 403 })
    expect(db.puts).toBe(1)
  })

  it('answers 504 when the database does not answer in time, and then writes nothing', async () => {
    let release
    const db = fakeDb({ a: {} })
    const realGet = db.get
    db.get = () => new Promise(resolve => { release = () => resolve(realGet('a')) })
    await expect(mutateDoc(db, 'a', d => { d.mine = 1 }, { timeoutMs: 20 })).rejects.toMatchObject({ status: 504 })
    release()
    await new Promise(r => setTimeout(r, 10))
    expect(db.puts).toBe(0)
  })
})
