/**
 * Per-user last-sync stamp. The document is a projection of one server-observed fact and carries
 * nothing else; the device grain lives in sync-transport-readiness.spec.js.
 */
const { syncStampId, writeSyncStamp, readSyncStamps, stampLocationOf } = require('./sync-stamp.js')

const USER = 'b1f0c2de-0000-4000-8000-000000000001'
const OTHER = 'b1f0c2de-0000-4000-8000-000000000002'

describe('syncStampId', () => {
  test('is the user profile id under the server-owned prefix', () => {
    expect(syncStampId(USER)).toBe(`sync-stamp:${USER}`)
  })
})

describe('writeSyncStamp', () => {
  test('creates the stamp with the server clock', async () => {
    const put = []
    const written = await writeSyncStamp({
      userProfileId: USER,
      getDoc: async () => null,
      putDoc: async (doc) => { put.push(doc) },
      now: 1700000000000
    })
    expect(written).toBe(true)
    expect(put).toHaveLength(1)
    expect(put[0]._id).toBe(`sync-stamp:${USER}`)
    expect(put[0].lastSync).toBe(1700000000000)
  })

  test('carries nothing but the stamp: no device id, no inventory, no sync axes', async () => {
    const put = []
    await writeSyncStamp({
      userProfileId: USER,
      getDoc: async () => null,
      putDoc: async (doc) => { put.push(doc) },
      now: 1700000000000
    })
    expect(put).toHaveLength(1)
    expect(Object.keys(put[0]).sort()).toEqual(['_id', 'lastSync', 'type', 'userProfileId'])
    expect(put[0].type).toBe('sync-stamp')
    expect(put[0].userProfileId).toBe(USER)
  })

  test('updates in place, keeping the revision', async () => {
    const put = []
    await writeSyncStamp({
      userProfileId: USER,
      getDoc: async () => ({ _id: `sync-stamp:${USER}`, _rev: '3-abc', type: 'sync-stamp', userProfileId: USER, lastSync: 1 }),
      putDoc: async (doc) => { put.push(doc) },
      now: 1700000000000
    })
    expect(put).toHaveLength(1)
    expect(put[0]._rev).toBe('3-abc')
    expect(put[0].lastSync).toBe(1700000000000)
  })

  test('a failed write returns false and does not throw', async () => {
    const written = await writeSyncStamp({
      userProfileId: USER,
      getDoc: async () => null,
      putDoc: async () => { throw new Error('conflict') },
      now: 1700000000000
    })
    expect(written).toBe(false)
  })

  test('a failed read returns false and does not throw', async () => {
    const written = await writeSyncStamp({
      userProfileId: USER,
      getDoc: async () => { throw new Error('unavailable') },
      putDoc: async () => {},
      now: 1700000000000
    })
    expect(written).toBe(false)
  })

  test('refuses a missing user profile id', async () => {
    const put = []
    expect(await writeSyncStamp({ userProfileId: '', getDoc: async () => null, putDoc: async (d) => put.push(d) })).toBe(false)
    expect(await writeSyncStamp({ userProfileId: undefined, getDoc: async () => null, putDoc: async (d) => put.push(d) })).toBe(false)
    expect(put).toHaveLength(0)
  })
})

describe('readSyncStamps', () => {
  const dbWith = (docs, seen) => ({
    allDocs: async (options) => {
      if (seen) { seen.push(options) }
      return { rows: options.keys.map(key => (docs[key] ? { id: key, doc: docs[key] } : { key, error: 'not_found' })) }
    }
  })

  test('returns the epoch for each user that has a stamp', async () => {
    const db = dbWith({
      [`sync-stamp:${USER}`]: { _id: `sync-stamp:${USER}`, lastSync: 1700000000000 },
      [`sync-stamp:${OTHER}`]: { _id: `sync-stamp:${OTHER}`, lastSync: 1600000000000 }
    })
    const stamps = await readSyncStamps(db, [USER, OTHER])
    expect(stamps.get(USER)).toBe(1700000000000)
    expect(stamps.get(OTHER)).toBe(1600000000000)
  })

  test('a user with no stamp reads null, not zero', async () => {
    const stamps = await readSyncStamps(dbWith({}), [USER])
    expect(stamps.get(USER)).toBeNull()
  })

  test('asks only for the stamp ids of the users given', async () => {
    const seen = []
    await readSyncStamps(dbWith({}, seen), [USER, OTHER])
    expect(seen).toHaveLength(1)
    expect(seen[0].keys).toEqual([`sync-stamp:${USER}`, `sync-stamp:${OTHER}`])
    expect(seen[0].startkey).toBeUndefined()
    expect(seen[0].endkey).toBeUndefined()
  })

  test('no users means no read at all', async () => {
    const seen = []
    const stamps = await readSyncStamps(dbWith({}, seen), [])
    expect(seen).toHaveLength(0)
    expect(stamps.size).toBe(0)
  })

  test('a failed read yields an empty map and does not throw', async () => {
    const db = { allDocs: async () => { throw new Error('unavailable') } }
    expect((await readSyncStamps(db, [USER])).size).toBe(0)
  })
})

describe('writeSyncStamp location', () => {
  const LOCATION = [
    { level: 'Region', value: 'reg-1', label: 'Region One' },
    { level: 'School', value: 'sch-9', label: 'School Nine' }
  ]

  test('carries the location verbatim so the digest can place the stamp at a school', async () => {
    const put = []
    await writeSyncStamp({
      userProfileId: USER,
      location: LOCATION,
      getDoc: async () => null,
      putDoc: async (doc) => { put.push(doc) },
      now: 1700000000000
    })
    expect(put).toHaveLength(1)
    expect(put[0].location).toEqual(LOCATION)
    expect(Object.keys(put[0]).sort()).toEqual(['_id', 'lastSync', 'location', 'type', 'userProfileId'])
  })

  test('omits the key entirely when the user has no location', async () => {
    const put = []
    await writeSyncStamp({
      userProfileId: USER,
      getDoc: async () => null,
      putDoc: async (doc) => { put.push(doc) },
      now: 1700000000000
    })
    expect(put).toHaveLength(1)
    expect('location' in put[0]).toBe(false)
  })

  test('refuses a location that is neither an array nor an object', async () => {
    const put = []
    await writeSyncStamp({
      userProfileId: USER,
      location: 'School Nine',
      getDoc: async () => null,
      putDoc: async (doc) => { put.push(doc) },
      now: 1700000000000
    })
    expect(put).toHaveLength(1)
    expect('location' in put[0]).toBe(false)
  })

  test('replaces the stored location when the user moves school', async () => {
    const put = []
    await writeSyncStamp({
      userProfileId: USER,
      location: LOCATION,
      getDoc: async () => ({ _id: `sync-stamp:${USER}`, _rev: '3-aaa', location: [{ level: 'School', value: 'old' }] }),
      putDoc: async (doc) => { put.push(doc) },
      now: 1700000000000
    })
    expect(put).toHaveLength(1)
    expect(put[0]._rev).toBe('3-aaa')
    expect(put[0].location).toEqual(LOCATION)
  })
})

describe('stampLocationOf', () => {
  const TOP = [{ level: 'School', value: 'sch-9' }]
  const ANSWER = [{ level: 'region', value: 'zzr1' }, { level: 'school', value: 'zzs1' }]
  const answered = (value) => ({ items: [{ id: 'item1', inputs: [
    { name: 'first_name', tagName: 'TANGY-INPUT', value: 'A' },
    { name: 'location', tagName: 'TANGY-LOCATION', value }
  ] }] })

  test('a roster-imported profile uses its top-level location', () => {
    expect(stampLocationOf({ location: TOP, ...answered(ANSWER) })).toEqual(TOP)
  })

  test('a top-level location in the object shape is used as given', () => {
    expect(stampLocationOf({ location: { School: 'sch-9' } })).toEqual({ School: 'sch-9' })
  })

  test('a self-registered profile with an empty top-level location uses the location it answered', () => {
    expect(stampLocationOf({ location: {}, ...answered(ANSWER) })).toEqual(ANSWER)
  })

  test('no top-level location at all also uses the answered one', () => {
    expect(stampLocationOf(answered(ANSWER))).toEqual(ANSWER)
  })

  test('nothing anywhere gives no location', () => {
    expect(stampLocationOf({ location: {}, ...answered([]) })).toBeUndefined()
    expect(stampLocationOf(null)).toBeUndefined()
  })
})
