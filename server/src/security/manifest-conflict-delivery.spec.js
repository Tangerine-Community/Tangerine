/**
 * The conflict revisions a manifest-seeded device needs: the winner must still carry `_conflicts` through
 * `filterAllDocsBody`, and a NAMED revision (`_bulk_get`) is scope-checked on its OWN body, never the winner's.
 * Asserted on all three axis configurations: location only, assigned user id only, and both.
 */
const { filterAllDocsBody, filterBulkGetBody } = require('./sync-proxy-filter.js')

const ME = 'profile-me'
const SCHOOL = { level: 'School', value: 'school-1' }
const OTHER_SCHOOL = { level: 'School', value: 'school-9' }

const FORMS = [{ id: 'assessment', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } }]

// The three postures, built the way `resolveSyncDetails` builds them.
const AXES = {
  // Scoped to a school. The access clause is emitted too (it always is, server-side), but nothing in
  // this posture's documents carries an assignment, so location is the only axis that can deliver.
  'by location only': {
    pullOwnRecordsOnly: false,
    createdByUserId: ME,
    deviceSyncLocations: [{ value: [SCHOOL] }],
    formInfos: FORMS,
    // in scope here, and NOT by assignment or authorship
    inScope: { _id: 'd1', form: { id: 'assessment' }, location: { School: 'school-1' }, createdBy: 'somebody-else' },
    outOfScope: { _id: 'd2', form: { id: 'assessment' }, location: { School: 'school-9' }, createdBy: 'somebody-else' }
  },
  // Own-records-only: no location clause exists at all on this branch. The record arrives purely
  // because it names this user in `accessUserIds` — the assignment axis, which is how an imported
  // identity written by a service account reaches the teachers who teach that child.
  'by assigned user id only': {
    pullOwnRecordsOnly: true,
    createdByUserId: ME,
    syncCreatedByMe: false,
    deviceSyncLocations: [],
    collectedAtLocations: [],
    formInfos: FORMS,
    inScope: { _id: 'd1', form: { id: 'assessment' }, location: { School: 'school-9' }, createdBy: 'somebody-else', accessUserIds: [ME] },
    outOfScope: { _id: 'd2', form: { id: 'assessment' }, location: { School: 'school-9' }, createdBy: 'somebody-else', accessUserIds: ['someone-else'] }
  },
  // Both axes live. The document satisfies each of them independently.
  'by location and assigned user id': {
    pullOwnRecordsOnly: false,
    createdByUserId: ME,
    deviceSyncLocations: [{ value: [SCHOOL] }],
    formInfos: FORMS,
    inScope: { _id: 'd1', form: { id: 'assessment' }, location: { School: 'school-1' }, createdBy: 'somebody-else', accessUserIds: [ME] },
    outOfScope: { _id: 'd2', form: { id: 'assessment' }, location: { School: 'school-9' }, createdBy: 'somebody-else', accessUserIds: ['someone-else'] }
  }
}

const withConflicts = (doc, rev, conflicts) => ({ ...doc, _rev: rev, _conflicts: conflicts })

Object.keys(AXES).forEach(axisName => {
  const axis = AXES[axisName]
  // `inScope` / `outOfScope` are fixtures, not part of what the filter is handed.
  const syncDetails = { ...axis }
  delete syncDetails.inScope
  delete syncDetails.outOfScope

  describe(`conflict delivery for a user scoped ${axisName}`, () => {
    describe('the winner arrives knowing it has another leaf', () => {
      it('keeps `_conflicts` on an in-scope keyed _all_docs row', () => {
        // Without this the device is never told a second revision exists and cannot ask for it. The
        // manifest would then seed a tablet with half a history and report success.
        const winner = withConflicts(axis.inScope, '2-aaa', ['2-bbb'])
        const out = filterAllDocsBody({ total_rows: 900, rows: [{ id: winner._id, key: winner._id, doc: winner }] }, syncDetails)
        expect(out.rows[0].doc._conflicts).toEqual(['2-bbb'])
        expect(out.rows[0].error).toBeUndefined()
      })

      it('refuses an out-of-scope row outright, so its `_conflicts` never travel either', () => {
        // A revision id is a readable handle: leaking one from a refused document would hand the
        // caller something to name on `_bulk_get`.
        const winner = withConflicts(axis.outOfScope, '2-aaa', ['2-bbb'])
        const out = filterAllDocsBody({ total_rows: 900, rows: [{ id: winner._id, key: winner._id, doc: winner }] }, syncDetails)
        expect(out.rows[0].error).toBe('not_found')
        expect(out.rows[0].doc).toBeUndefined()
      })
    })

    describe('the losing revision, asked for by name on _bulk_get', () => {
      it('serves an in-scope losing leaf, so the device can merge', () => {
        const losing = { ...axis.inScope, _rev: '2-bbb' }
        const out = filterBulkGetBody({ results: [{ id: losing._id, docs: [{ ok: losing }] }] }, syncDetails)
        expect(out.results[0].docs[0].ok._rev).toBe('2-bbb')
      })

      it('serves BOTH leaves of one document in one answer', () => {
        // First-wins and second-wins are both ordinary — CouchDB picks by rev-tree depth then rev
        // hash, never by recency — so neither ordering may lose data.
        const a = { ...axis.inScope, _rev: '2-aaa' }
        const b = { ...axis.inScope, _rev: '2-bbb' }
        const out = filterBulkGetBody({ results: [{ id: a._id, docs: [{ ok: a }, { ok: b }] }] }, syncDetails)
        expect(out.results[0].docs.map(entry => entry.ok && entry.ok._rev)).toEqual(['2-aaa', '2-bbb'])
      })

      it('⛔ REFUSES a losing leaf whose OWN body is out of scope, even when the winner is in scope', () => {
        // The two leaves are different bodies (a record can move school); the revision is judged on itself.
        const out = filterBulkGetBody({
          results: [{ id: axis.inScope._id, docs: [{ ok: { ...axis.outOfScope, _id: axis.inScope._id, _rev: '2-bbb' } }] }]
        }, syncDetails)
        expect(out.results[0].docs[0].ok).toBeUndefined()
        expect(out.results[0].docs[0].error.error).toBe('not_found')
      })

      it('keeps the entry count, so a refusal reads as a short answer and not as a failure', () => {
        // The client counts what came back and carries on; it must not see a refused revision as a
        // broken response and abandon a manifest that was otherwise complete.
        const good = { ...axis.inScope, _rev: '2-aaa' }
        const bad = { ...axis.outOfScope, _id: axis.inScope._id, _rev: '2-bbb' }
        const out = filterBulkGetBody({ results: [{ id: good._id, docs: [{ ok: good }, { ok: bad }] }] }, syncDetails)
        expect(out.results[0].docs.length).toBe(2)
        expect(out.results[0].docs.filter(entry => entry.ok).length).toBe(1)
      })
    })
  })
})

describe('the location axis really is what delivers in the location-only posture', () => {
  // Guards the fixtures above: if `by location only` were quietly matching on some other clause, its
  // whole axis assertion would be vacuous. Moving the document to another school must refuse it.
  const syncDetails = { ...AXES['by location only'] }
  delete syncDetails.inScope
  delete syncDetails.outOfScope

  it('refuses the same document at another school', () => {
    const moved = { ...AXES['by location only'].inScope, location: { School: OTHER_SCHOOL.value } }
    const out = filterAllDocsBody({ rows: [{ key: moved._id, doc: withConflicts(moved, '2-aaa', ['2-bbb']) }] }, syncDetails)
    expect(out.rows[0].error).toBe('not_found')
  })
})

describe('the client actually asks for the losing revisions', () => {
  // Karma cannot read source text, so the WIRING is pinned here: the module is pure and its own spec
  // proves the policy, but nothing in the client suite can see which URL the transport posts to.
  const fs = require('fs')
  const path = require('path')
  const read = (file) => fs.readFileSync(path.join(__dirname, '../../../client/src/app/sync', file), 'utf8')

  it('wires a conflict fetcher into the manifest pull, pointing at _bulk_get', () => {
    const service = read('sync-couchdb.service.ts')
    expect(service).toContain('fetchConflictRevs:')
    const block = service.slice(service.indexOf('fetchConflictRevs:'))
    expect(block.slice(0, block.indexOf('writeDocs:'))).toContain('_bulk_get')
  })

  it('refuses to bank a checkpoint when conflicts exist and no fetcher was supplied', () => {
    // - THE ORPHANING RULE. The changes feed does not re-report a conflict that predates the banked
    // sequence, so a run that checkpointed without these revisions strands them permanently.
    expect(read('manifest-initial-pull.ts')).toContain("fail('no-conflict-fetcher'")
  })
})
