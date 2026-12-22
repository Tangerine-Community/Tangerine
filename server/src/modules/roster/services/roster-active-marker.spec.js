const { markRosterActive, isRosterActive, MARKER_ID, _knownEmpty } = require('./roster-active-marker')

/**
 * A group database with the three calls the marker uses. `probeHit` decides whether a `rosterClass` probe
 * finds anything; `probeCount` proves the self-heal scans at most once.
 */
const fakeDb = (name, docs = [], { probeHit = false } = {}) => {
  const store = new Map(docs.map(d => [d._id, d]))
  let probes = 0
  return {
    name,
    get: async (id) => {
      if (store.has(id)) return store.get(id)
      const err = new Error('missing'); err.status = 404; err.name = 'not_found'; throw err
    },
    put: async (doc) => { store.set(doc._id, Object.assign({}, doc, { _rev: '2-x' })); return { ok: true } },
    find: async ({ selector }) => {
      if (selector.rosterClass === true) { probes++; return { docs: probeHit ? [{ _id: 'c1', rosterClass: true }] : [] } }
      return { docs: [] }
    },
    read: (id) => store.get(id),
    probeCount: () => probes
  }
}

beforeEach(() => _knownEmpty.clear())

describe('markRosterActive', () => {
  it('creates the marker active on a group that has none', async () => {
    const db = fakeDb('g1')
    const result = await markRosterActive(db)
    expect(result.outcome).toBe('created')
    expect(db.read(MARKER_ID)).toMatchObject({ _id: MARKER_ID, type: 'roster-active', active: true })
  })

  it('overwrites a stale negative marker, reusing its rev', async () => {
    const db = fakeDb('g1', [{ _id: MARKER_ID, _rev: '1-a', type: 'roster-active', active: false }])
    const result = await markRosterActive(db)
    expect(result.outcome).toBe('updated')
    expect(db.read(MARKER_ID).active).toBe(true)
  })

  it('is a no-op when already active', async () => {
    const db = fakeDb('g1', [{ _id: MARKER_ID, _rev: '1-a', type: 'roster-active', active: true }])
    const result = await markRosterActive(db)
    expect(result.outcome).toBe('unchanged')
  })
})

describe('isRosterActive', () => {
  it('true when the marker is present and active', async () => {
    const db = fakeDb('g1', [{ _id: MARKER_ID, active: true }])
    expect(await isRosterActive(db)).toBe(true)
    expect(db.probeCount()).toBe(0) // O(1), no scan
  })

  it('false when the marker says inactive', async () => {
    const db = fakeDb('g1', [{ _id: MARKER_ID, active: false }])
    expect(await isRosterActive(db)).toBe(false)
    expect(db.probeCount()).toBe(0)
  })

  it('self-heals a pre-marker roster group: probes once, writes the marker, returns true', async () => {
    const db = fakeDb('g1', [], { probeHit: true })
    expect(await isRosterActive(db)).toBe(true)
    expect(db.probeCount()).toBe(1)
    expect(db.read(MARKER_ID)).toMatchObject({ active: true }) // now O(1) next time
  })

  it('caches a non-roster group negative in-process — scans at most once, writes NO document', async () => {
    const db = fakeDb('g1', [], { probeHit: false })
    expect(await isRosterActive(db)).toBe(false)
    expect(await isRosterActive(db)).toBe(false) // second call
    expect(db.probeCount()).toBe(1)               // did not scan again
    expect(db.read(MARKER_ID)).toBeUndefined()    // no doc written to a bystander group
  })

  it('a later import clears the negative cache so the group is picked up', async () => {
    const db = fakeDb('g1', [], { probeHit: false })
    expect(await isRosterActive(db)).toBe(false)   // cached empty
    await markRosterActive(db)                     // an import lands
    expect(await isRosterActive(db)).toBe(true)    // marker present, cache cleared
  })
})
