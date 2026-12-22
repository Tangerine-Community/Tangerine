// Every group-document writer changes one part (sync settings, surveys, releases, roles) via this helper: re-read, change only
// its own part, retry on a CouchDB 409. Errors are thrown, never swallowed, so a route can tell the user.
const { mutateGroupDoc } = require('./mutate-group-doc.js')

const conflict = () => Object.assign(new Error('Document update conflict.'), { status: 409, name: 'conflict' })

// A tiny stand-in for PouchDB: get() returns a copy, put() refuses a stale _rev like CouchDB does.
function fakeDb(doc) {
  const db = {
    stored: { ...doc, _rev: '1' },
    puts: 0,
    async get(id) {
      if (id !== db.stored._id) throw Object.assign(new Error('missing'), { status: 404 })
      return JSON.parse(JSON.stringify(db.stored))
    },
    async put(next) {
      db.puts++
      if (next._rev !== db.stored._rev) throw conflict()
      db.stored = { ...next, _rev: String(Number(next._rev) + 1) }
      return { ok: true }
    }
  }
  return db
}

describe('mutateGroupDoc', () => {
  it('changes only the part the caller touches and saves it', async () => {
    const db = fakeDb({ _id: 'g1', label: 'Sunrise', roles: [{ role: 'Admin' }] })
    await mutateGroupDoc(db, 'g1', doc => { doc.label = 'Sunset' })
    expect(db.stored.label).toBe('Sunset')
    expect(db.stored.roles).toEqual([{ role: 'Admin' }])
  })

  it('re-reads and retries when another writer saved in between, keeping that writer\'s change', async () => {
    const db = fakeDb({ _id: 'g1', label: 'Sunrise', releases: [] })
    let first = true
    await mutateGroupDoc(db, 'g1', doc => {
      if (first) {
        first = false
        // Someone else saves a release between our read and our put.
        db.stored = { ...db.stored, releases: [{ buildId: 'b1' }], _rev: '2' }
      }
      doc.label = 'Sunset'
    })
    expect(db.stored.label).toBe('Sunset')
    expect(db.stored.releases).toEqual([{ buildId: 'b1' }])
  })

  it('gives up after a bounded number of conflicts and throws a 409', async () => {
    const db = fakeDb({ _id: 'g1', label: 'Sunrise' })
    db.put = async () => { db.puts++; throw conflict() }
    await expect(mutateGroupDoc(db, 'g1', doc => { doc.label = 'x' }, { attempts: 3 }))
      .rejects.toMatchObject({ status: 409 })
    expect(db.puts).toBe(3)
  })

  it('throws a 504 when the database does not answer in time, instead of hanging the request', async () => {
    const db = fakeDb({ _id: 'g1', label: 'Sunrise' })
    db.get = () => new Promise(() => {})
    await expect(mutateGroupDoc(db, 'g1', doc => { doc.label = 'x' }, { timeoutMs: 50 }))
      .rejects.toMatchObject({ status: 504 })
  })

  it('does not save after it has already reported the timeout, so the screen never lies', async () => {
    const db = fakeDb({ _id: 'g1', label: 'Sunrise' })
    const realGet = db.get
    db.get = (id) => new Promise(resolve => setTimeout(() => resolve(realGet(id)), 100))
    await expect(mutateGroupDoc(db, 'g1', doc => { doc.label = 'x' }, { timeoutMs: 20 }))
      .rejects.toMatchObject({ status: 504 })
    await new Promise(resolve => setTimeout(resolve, 150))
    expect(db.puts).toBe(0)
    expect(db.stored.label).toBe('Sunrise')
  })

  it('passes a non-conflict error straight through without retrying', async () => {
    const db = fakeDb({ _id: 'g1' })
    await expect(mutateGroupDoc(db, 'missing', () => {})).rejects.toMatchObject({ status: 404 })
  })

  it('returns what the change function returns, so a writer can hand back e.g. the minted key', async () => {
    const db = fakeDb({ _id: 'g1' })
    await expect(mutateGroupDoc(db, 'g1', () => 'k-1')).resolves.toBe('k-1')
  })
})
