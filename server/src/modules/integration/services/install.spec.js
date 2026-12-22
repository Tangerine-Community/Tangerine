/**
 * What enabling the `integration` module does to a destination group.
 * Deps are injected; the three states to prove are created, updated (healed), unchanged.
 */

const {
  MARKER_DOC_ID, installDigestForm, installPipelineMarker, flattenLocationList, updateMarkerLocations
} = require('./install.js')

/** Keyed by document id. A mock keyed any coarser cannot detect the thing under test. */
function fakeDb (seed = {}) {
  const store = { ...seed }
  const puts = []
  return {
    store,
    puts,
    async get (id) { if (!store[id]) { const e = new Error('missing'); e.status = 404; throw e } return store[id] },
    async put (doc) { puts.push(doc); store[doc._id] = { ...doc, _rev: '2-x' }; return { ok: true } }
  }
}

const ENTRY = {
  title: 'Integration Digest',
  src: './assets/integration-digest/form.html',
  id: 'integration-digest',
  listed: false,
  archived: true,
  couchdbSyncSettings: { enabled: true, push: false, pull: true, filterByLocation: true }
}

describe('installDigestForm', () => {

  it('appends the entry to a group that does not have it', () => {
    const { forms, outcome } = installDigestForm([{ id: 'attendance' }], ENTRY)
    expect(outcome).toBe('created')
    expect(forms.map(f => f.id)).toEqual(['attendance', 'integration-digest'])
  })

  it('is a no-op on the second run -- enable?force=true must not duplicate the entry', () => {
    const first = installDigestForm([], ENTRY)
    const second = installDigestForm(first.forms, ENTRY)
    expect(second.outcome).toBe('unchanged')
    expect(second.forms.filter(f => f.id === 'integration-digest').length).toBe(1)
    expect(second.forms).toBe(first.forms)   // nothing rewritten, so nothing written to disk
  })

  // THE HAZARD, healed. filterByLocation:false degrades the pull clause to a bare form.id and every
  // coach in the group pulls every node's digest -- see pull-scope-integration-digest.spec.js.
  it('HEALS a hand-edited filterByLocation:false back to true', () => {
    const broken = [{ ...ENTRY, couchdbSyncSettings: { ...ENTRY.couchdbSyncSettings, filterByLocation: false } }]
    const { forms, outcome } = installDigestForm(broken, ENTRY)
    expect(outcome).toBe('updated')
    expect(forms[0].couchdbSyncSettings.filterByLocation).toBe(true)
  })

  it('heals an entry that lost its sync settings entirely', () => {
    const { forms, outcome } = installDigestForm([{ id: 'integration-digest' }], ENTRY)
    expect(outcome).toBe('updated')
    expect(forms[0]).toEqual(ENTRY)
  })

  it('leaves every other form untouched and keeps their order', () => {
    const existing = [{ id: 'a' }, { id: 'integration-digest' }, { id: 'b' }]
    const { forms } = installDigestForm(existing, ENTRY)
    expect(forms.map(f => f.id)).toEqual(['a', 'integration-digest', 'b'])
    expect(forms[0]).toBe(existing[0])
  })

  // BOUNDARY: a group whose forms.json is absent, empty or corrupt-shaped.
  it('treats a missing or non-array forms list as empty rather than throwing', () => {
    expect(installDigestForm(undefined, ENTRY).forms).toEqual([ENTRY])
    expect(installDigestForm([], ENTRY).forms).toEqual([ENTRY])
    expect(installDigestForm({ not: 'an array' }, ENTRY).forms).toEqual([ENTRY])
  })

  it('survives a null hole in the form list', () => {
    expect(installDigestForm([null, { id: 'a' }], ENTRY).outcome).toBe('created')
  })
})

describe('installPipelineMarker', () => {

  it('creates the marker, device-read-only, with an empty status', () => {
    const db = fakeDb()
    return installPipelineMarker(db, { groupId: 'group-1', now: '2026-09-15T00:00:00Z' }).then(res => {
      expect(res.outcome).toBe('created')
      const marker = db.store[MARKER_DOC_ID]
      expect(marker.rosterOwned).toBe(true)
      expect(marker.groupId).toBe('group-1')
      expect(marker.status).toEqual({})
    })
  })

  // The worker owns `status` on this document. A blind upsert on every enable?force=true would erase
  // the lag and dead-letter counts, which are the only way to tell a stuck pipeline from a quiet one.
  it('does NOT clobber an existing marker, heartbeat included', async () => {
    const db = fakeDb({ [MARKER_DOC_ID]: { _id: MARKER_DOC_ID, _rev: '1-a', status: { lag: 42 } } })
    const res = await installPipelineMarker(db, { groupId: 'group-1', now: 'now' })
    expect(res.outcome).toBe('unchanged')
    expect(db.puts).toEqual([])
    expect(db.store[MARKER_DOC_ID].status).toEqual({ lag: 42 })
  })

  it('propagates a non-404 read failure instead of writing over an unknown state', async () => {
    const db = fakeDb()
    db.get = async () => { const e = new Error('boom'); e.status = 500; throw e }
    await expect(installPipelineMarker(db, { groupId: 'g', now: 'now' })).rejects.toThrow('boom')
    expect(db.puts).toEqual([])
  })
})

describe('flattenLocationList', () => {

  const LIST = {
    locationsLevels: ['county', 'school'],
    locations: {
      county1: { id: 'county1', label: 'County 1', children: {
        school1: { id: 'school1' }, school2: { id: 'school2' }
      } },
      county2: { id: 'county2', label: 'County 2', children: { school3: { id: 'school3' } } }
    }
  }

  it('flattens a nested list to node ids per level', () => {
    expect(flattenLocationList(LIST)).toEqual({
      levels: ['county', 'school'],
      nodesByLevel: { county: ['county1', 'county2'], school: ['school1', 'school2', 'school3'] }
    })
  })

  it('dedupes an id that appears under two parents', () => {
    const shared = { ...LIST, locations: {
      a: { id: 'a', children: { x: { id: 'x' } } },
      b: { id: 'b', children: { x: { id: 'x' } } }
    } }
    expect(flattenLocationList(shared).nodesByLevel.school).toEqual(['x'])
  })

  // BOUNDARY: a tree deeper than the declared levels, and a level with no nodes at all.
  it('ignores nodes deeper than the declared levels, and keeps an empty level present', () => {
    const deep = { locationsLevels: ['county'], locations: { a: { id: 'a', children: { x: { id: 'x' } } } } }
    expect(flattenLocationList(deep)).toEqual({ levels: ['county'], nodesByLevel: { county: ['a'] } })
    expect(flattenLocationList({ locationsLevels: ['county'], locations: {} }))
      .toEqual({ levels: ['county'], nodesByLevel: { county: [] } })
  })

  it('coerces a numeric id to a string, because that is how it is compared later', () => {
    const numeric = { locationsLevels: ['county'], locations: { a: { id: 12210175 } } }
    expect(flattenLocationList(numeric).nodesByLevel.county).toEqual(['12210175'])
  })

  it('survives an empty, null or holed list', () => {
    expect(flattenLocationList(null)).toEqual({ levels: [], nodesByLevel: {} })
    expect(flattenLocationList({})).toEqual({ levels: [], nodesByLevel: {} })
    expect(flattenLocationList({ locationsLevels: ['a'], locations: { x: null } }).nodesByLevel.a).toEqual([])
  })
})

describe('updateMarkerLocations', () => {

  const locations = { levels: ['county'], nodesByLevel: { county: ['c1'] } }

  it('writes the snapshot and stamps when it was taken', async () => {
    const db = fakeDb({ [MARKER_DOC_ID]: { _id: MARKER_DOC_ID, _rev: '1-a', status: { lag: 7 } } })
    const res = await updateMarkerLocations(db, { locations, now: '2026-09-15T00:00:00Z' })
    expect(res.outcome).toBe('updated')
    expect(db.store[MARKER_DOC_ID].locations)
      .toEqual({ ...locations, stampedAt: '2026-09-15T00:00:00Z' })
    // The worker's half of the document survives.
    expect(db.store[MARKER_DOC_ID].status).toEqual({ lag: 7 })
  })

  it('writes nothing when the list has not changed, so re-enabling costs no revision', async () => {
    const db = fakeDb({ [MARKER_DOC_ID]: {
      _id: MARKER_DOC_ID, _rev: '1-a', locations: { ...locations, stampedAt: 'older' }
    } })
    const res = await updateMarkerLocations(db, { locations, now: 'newer' })
    expect(res.outcome).toBe('unchanged')
    expect(db.puts).toEqual([])
  })

  it('reports `absent` rather than creating a marker behind the installers back', async () => {
    const db = fakeDb()
    expect((await updateMarkerLocations(db, { locations, now: 'now' })).outcome).toBe('absent')
    expect(db.puts).toEqual([])
  })
})
