/**
 * The response filter for `_changes` and `_bulk_get` (the whole pull path): a document failing
 * `docInPullScope` here reaches nobody.
 */
const { filterChangesBody, filterBulkGetBody, filterSingleDocBody, filterAllDocsBody } = require('./sync-proxy-filter.js')

const ME = 'user-profile-me'
const DETAILS = {
  createdByUserId: ME,
  pullOwnRecordsOnly: true,
  deviceSyncLocations: [],
  collectedAtLocations: [],
  syncCreatedByMe: true,
  formInfos: []
}

describe('filterChangesBody', () => {
  const body = () => ({
    last_seq: '99-abc',
    pending: 7,
    results: [
      { seq: '1-a', id: 'mine', changes: [{ rev: '1-x' }], doc: { _id: 'mine', createdBy: ME } },
      { seq: '2-b', id: 'theirs', changes: [{ rev: '1-y' }], doc: { _id: 'theirs', createdBy: 'someone-else' } },
      { seq: '3-c', id: 'assigned', changes: [{ rev: '1-z' }], doc: { _id: 'assigned', accessUserIds: [ME] } },
      { seq: '4-d', id: 'gone', changes: [{ rev: '2-q' }], deleted: true, doc: { _id: 'gone', _deleted: true } },
      { seq: '5-e', id: '_design/roster-guard', changes: [{ rev: '9-w' }], doc: { _id: '_design/roster-guard' } }
    ]
  })

  it('keeps only the in-scope documents', () => {
    const out = filterChangesBody(body(), DETAILS)
    expect(out.results.map(r => r.id)).toEqual(['mine', 'assigned'])
  })

  it('STRIPS the document off every surviving row — the device throws it away anyway', () => {
    // The proxy forces `include_docs=true` upstream, but the device never asked for it (it deletes the doc
    // and re-fetches through `_bulk_get`), so relaying it would double the bytes.
    const out = filterChangesBody(body(), DETAILS)
    expect(out.results.length).toBe(2)
    for (const row of out.results) {
      expect(row).not.toHaveProperty('doc')
    }
  })

  it('keeps the id and the revs the replicator actually reads', () => {
    // `getDiffs` builds its `revsDiff` request out of `change.id` and `change.changes[].rev` and
    // reads nothing else off the row, so those are the parts that must survive the strip.
    const out = filterChangesBody(body(), DETAILS)
    expect(out.results).toEqual([
      { seq: '1-a', id: 'mine', changes: [{ rev: '1-x' }] },
      { seq: '3-c', id: 'assigned', changes: [{ rev: '1-z' }] }
    ])
  })

  it('PRESERVES last_seq exactly — dropping results must never rewind the checkpoint', () => {
    // If the filter lowered last_seq to the last surviving row, every sync would re-walk the same
    // range forever and a device would never make progress.
    const out = filterChangesBody(body(), DETAILS)
    expect(out.last_seq).toBe('99-abc')
    expect(out.pending).toBe(7)
  })

  it('drops tombstones, and says why in one place', () => {
    // A tombstone has no fields to scope-check; stale local docs go via re-onboarding, not relayed deletions.
    const out = filterChangesBody(body(), DETAILS)
    expect(out.results.map(r => r.id)).not.toContain('gone')
  })

  it('drops design documents', () => {
    const out = filterChangesBody(body(), DETAILS)
    expect(out.results.map(r => r.id)).not.toContain('_design/roster-guard')
  })

  it('survives a body it does not recognise rather than passing it through', () => {
    // Fail closed: an unparsable feed becomes an empty feed, never an unfiltered one.
    expect(filterChangesBody(null, DETAILS).results).toEqual([])
    expect(filterChangesBody({}, DETAILS).results).toEqual([])
    expect(filterChangesBody({ results: 'not-an-array' }, DETAILS).results).toEqual([])
  })

  it('refuses everything when there is no scope to check against', () => {
    const out = filterChangesBody(body(), null)
    expect(out.results).toEqual([])
  })
})

describe('filterBulkGetBody', () => {
  const body = () => ({
    results: [
      { id: 'mine', docs: [{ ok: { _id: 'mine', _rev: '1-x', createdBy: ME } }] },
      { id: 'theirs', docs: [{ ok: { _id: 'theirs', _rev: '1-y', createdBy: 'someone-else' } }] },
      { id: 'missing', docs: [{ error: { id: 'missing', rev: '1-z', error: 'not_found', reason: 'missing' } }] }
    ]
  })

  it('returns the in-scope document', () => {
    const out = filterBulkGetBody(body(), DETAILS)
    const mine = out.results.find(r => r.id === 'mine')
    expect(mine.docs[0].ok._id).toBe('mine')
  })

  it('replaces an out-of-scope document with a not-found, never the document', () => {
    // The replicator asked for this id by name, so the response has to have an entry for it. It gets
    // CouchDB's own shape for "you cannot have this", and no part of the document.
    const out = filterBulkGetBody(body(), DETAILS)
    const theirs = out.results.find(r => r.id === 'theirs')
    expect(theirs.docs[0].ok).toBeUndefined()
    expect(theirs.docs[0].error).toBeDefined()
    expect(JSON.stringify(theirs)).not.toContain('someone-else')
  })

  it('leaves a genuine not-found alone', () => {
    const out = filterBulkGetBody(body(), DETAILS)
    const missing = out.results.find(r => r.id === 'missing')
    expect(missing.docs[0].error.error).toBe('not_found')
  })

  it('fails closed on a body it does not recognise', () => {
    expect(filterBulkGetBody(null, DETAILS).results).toEqual([])
    expect(filterBulkGetBody({ results: 'nope' }, DETAILS).results).toEqual([])
  })

  it('refuses everything when there is no scope to check against', () => {
    const out = filterBulkGetBody(body(), null)
    expect(out.results.every(r => r.docs.every(d => !d.ok))).toBe(true)
  })
})

describe('filterSingleDocBody', () => {

  const inScope = { _id: 'x', _rev: '1-a', createdBy: 'user-profile-me', form: { id: 'f' } }
  const outOfScope = { _id: 'y', _rev: '1-b', createdBy: 'user-profile-someone-else', form: { id: 'f' } }

  it('passes a document this user may read straight through', () => {
    expect(filterSingleDocBody(inScope, DETAILS)).toEqual(inScope)
  })

  it('answers exactly as CouchDB would for a document that is not there', () => {
    // Not a 403 and not an empty body: the caller must not be able to tell "you may not read this"
    // from "this does not exist", and a replicator already knows what to do with not_found.
    expect(filterSingleDocBody(outOfScope, DETAILS)).toEqual({ error: 'not_found', reason: 'missing' })
  })

  it('fails closed on anything that is not a document', () => {
    expect(filterSingleDocBody(null, DETAILS)).toEqual({ error: 'not_found', reason: 'missing' })
    expect(filterSingleDocBody('nonsense', DETAILS)).toEqual({ error: 'not_found', reason: 'missing' })
    expect(filterSingleDocBody({ rows: [] }, DETAILS)).toEqual({ error: 'not_found', reason: 'missing' })
  })

})

describe('filterAllDocsBody', () => {
  // The keyed `_all_docs` PouchDB replication issues before `_bulk_get` (`getRevisionOneDocs`).
  // Same job as filterBulkGetBody, different response shape: rows, not results.
  const body = () => ({
    total_rows: 6931,
    offset: 0,
    rows: [
      { id: 'mine', key: 'mine', value: { rev: '1-x' }, doc: { _id: 'mine', _rev: '1-x', createdBy: ME } },
      { id: 'theirs', key: 'theirs', value: { rev: '1-y' }, doc: { _id: 'theirs', _rev: '1-y', createdBy: 'someone-else' } },
      { id: 'assigned', key: 'assigned', value: { rev: '1-z' }, doc: { _id: 'assigned', _rev: '1-z', accessUserIds: [ME] } },
      { key: 'never-existed', error: 'not_found' }
    ]
  })

  it('passes an in-scope row through with its document intact', () => {
    // ADMIT CASE FIRST. A filter that emptied every row would pass every refusal test below and
    // still leave replication as broken as the outright refusal did.
    const out = filterAllDocsBody(body(), DETAILS)
    const mine = out.rows.find(r => r.key === 'mine')
    expect(mine.id).toBe('mine')
    expect(mine.doc).toEqual({ _id: 'mine', _rev: '1-x', createdBy: ME })
    expect(out.rows.find(r => r.key === 'assigned').doc._id).toBe('assigned')
  })

  it('replaces an out-of-scope row with CouchDB\'s own not_found, keeping the row', () => {
    // The replicator asked for these ids by name, so every key keeps a row — dropping one silently
    // changes the shape the caller is parsing. No part of the document survives.
    const out = filterAllDocsBody(body(), DETAILS)
    const theirs = out.rows.find(r => r.key === 'theirs')
    expect(theirs).toEqual({ key: 'theirs', error: 'not_found' })
    expect(JSON.stringify(out)).not.toContain('someone-else')
  })

  it('keeps a row CouchDB itself reported as missing', () => {
    const out = filterAllDocsBody(body(), DETAILS)
    expect(out.rows.find(r => r.key === 'never-existed')).toEqual({ key: 'never-existed', error: 'not_found' })
  })

  it('answers with as many rows as it was given, in the same order', () => {
    const out = filterAllDocsBody(body(), DETAILS)
    expect(out.rows.map(r => r.key)).toEqual(['mine', 'theirs', 'assigned', 'never-existed'])
  })

  it('does not report the size of the whole group back to the device', () => {
    // `total_rows` is the group's document count. The device asked about four ids; telling it there
    // are 6931 documents is a fact about everyone else's data.
    const out = filterAllDocsBody(body(), DETAILS)
    expect(out.total_rows).toBe(out.rows.length)
  })

  it('drops a row whose document was never fetched, rather than trusting it', () => {
    // No `doc` means nothing to evaluate the scope against. Fail closed.
    const out = filterAllDocsBody({ rows: [{ id: 'mine', key: 'mine', value: { rev: '1-x' } }] }, DETAILS)
    expect(out.rows).toEqual([{ key: 'mine', error: 'not_found' }])
  })

  it('fails closed on a body it cannot parse', () => {
    expect(filterAllDocsBody(null, DETAILS).rows).toEqual([])
    expect(filterAllDocsBody('nonsense', DETAILS).rows).toEqual([])
    expect(filterAllDocsBody({ rows: 'not-an-array' }, DETAILS).rows).toEqual([])
  })

  it('fails closed when there are no sync details to judge against', () => {
    const out = filterAllDocsBody(body(), null)
    expect(out.rows.every(r => r.error === 'not_found')).toBe(true)
  })
})
