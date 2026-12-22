/**
 * The module's reads. Two things are worth pinning: the filters that used to be each caller's job, and
 * the fact that the four canonical readers are CORE's -- because two definitions of "every roster class"
 * is how the reconciler and the import come to disagree about who is enrolled.
 */

const repo = require('./roster-repository')
const core = require('../../../access-user-ids/reconcile')
const { SERVICE_ACCOUNT_ID: SA } = require('./service-account')

/** A fake honouring `limit`/`skip` so paging is exercised, not bypassed. */
const fakeDb = docs => ({
  find: async query => {
    const matches = docs.filter(doc => Object.entries(query.selector).every(([key, want]) => {
      if (want && want.$exists !== undefined) return (doc[key] !== undefined) === want.$exists
      return doc[key] === want
    }))
    return { docs: matches.slice(query.skip || 0, (query.skip || 0) + query.limit) }
  }
})

describe('roster-repository', () => {
  it('re-exports CORE\'s readers rather than defining its own', () => {
    // Identity, not equivalence: a second implementation would pass any behavioural test right up to the
    // day one of them changed.
    expect(repo.readStudentCores).toBe(core.readStudentCores)
    expect(repo.readRosterClasses).toBe(core.readRosterClasses)
    expect(repo.readTeacherProfiles).toBe(core.readTeacherProfiles)
    expect(repo.readCases).toBe(core.readCases)
  })

  it('readPlacementRows drops archived rows', async () => {
    const db = fakeDb([
      { _id: 'p1', type: 'placement-log' },
      { _id: 'p2', type: 'placement-log', archive: true },
      { _id: 'p3', type: 'placement-log' },
      { _id: 'other', type: 'usage-log' }
    ])
    expect((await repo.readPlacementRows(db)).map(d => d._id)).toEqual(['p1', 'p3'])
  })

  it('readPlacementRows drops a row archived by `archived` alone (finding 7; `archive` is to be dropped)', async () => {
    const db = fakeDb([
      { _id: 'p1', type: 'placement-log' },
      { _id: 'p2', type: 'placement-log', archived: true }
    ])
    expect((await repo.readPlacementRows(db)).map(d => d._id)).toEqual(['p1'])
  })

  it('readStudentLogRows returns the flat eval-log rows only', async () => {
    const db = fakeDb([
      { _id: 'l1', type: 'student-log' },
      { _id: 'r1', type: 'placement-log' }
    ])
    expect((await repo.readStudentLogRows(db)).map(d => d._id)).toEqual(['l1'])
  })

  it('readAnnexesByCoreId keys by the core and keeps the FIRST annex per core', async () => {
    // Latest-wins is a fold over annex CONTENT; which document represents a core is a separate question,
    // and every caller answered it the same way, so it belongs here.
    const db = fakeDb([
      { _id: 'a1', annexOf: 'core-1', createdBy: SA },
      { _id: 'a2', annexOf: 'core-1', createdBy: SA },
      { _id: 'a3', annexOf: 'core-2', createdBy: SA },
      { _id: 'nope' }
    ])
    const byCore = await repo.readAnnexesByCoreId(db)
    expect(byCore.get('core-1')._id).toBe('a1')
    expect(byCore.get('core-2')._id).toBe('a3')
    expect(byCore.size).toBe(2)
  })

  it('readAnnexesByCoreId takes only annexes the roster import wrote, never a device-made one', async () => {
    const db = fakeDb([
      { _id: '0-planted', annexOf: 'core-1', createdBy: 'teacher-profile' },
      { _id: 'a1', annexOf: 'core-1', createdBy: SA },
      { _id: 'b-planted', annexOf: 'core-2', createdBy: 'teacher-profile' }
    ])
    const byCore = await repo.readAnnexesByCoreId(db)
    expect(byCore.get('core-1')._id).toBe('a1')
    expect(byCore.has('core-2')).toBe(false)
  })

  it('readClassGroupNodeIds maps every class, empty string when it names no group', async () => {
    const db = fakeDb([
      { _id: 'c1', rosterClass: true, groupNodeId: 'g-awali' },
      { _id: 'c2', rosterClass: true }
    ])
    const map = await repo.readClassGroupNodeIds(db)
    expect(map.get('c1')).toBe('g-awali')
    expect(map.get('c2')).toBe('')
  })

  it('pages -- a table larger than one page is returned whole', async () => {
    const docs = Array.from({ length: 2500 }, (unused, i) => ({ _id: `p${i}`, type: 'placement-log' }))
    expect((await repo.readPlacementRows(fakeDb(docs))).length).toBe(2500)
  })
})
