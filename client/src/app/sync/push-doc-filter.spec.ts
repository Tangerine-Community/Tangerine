import { isPushableDoc, isPushableDocLegacy } from './push-doc-filter'

/**
 * Regression specs: a pulled roster-owned record must not be stamped with `uploadDatetime` and re-pushed
 * (the roster guard refuses it and every push from the device then fails).
 */
describe('isPushableDoc', () => {
  const response = (extra = {}) => ({ _id: 'r1', collection: 'TangyFormResponse', form: { id: 'student-registration' }, ...extra })

  it('pushes an ordinary local response', () => {
    expect(isPushableDoc(response())).toBe(true)
  })

  it('never pushes a roster-owned document', () => {
    // The one that mattered. A device cannot legitimately change these, so offering one is a
    // guaranteed per-document rejection — and one rejection fails the entire push.
    expect(isPushableDoc(response({ rosterOwned: true }))).toBe(false)
  })

  it('still pushes a document whose rosterOwned is false or absent', () => {
    expect(isPushableDoc(response({ rosterOwned: false }))).toBe(true)
    expect(isPushableDoc(response())).toBe(true)
  })

  it('does not treat a truthy-but-not-true rosterOwned as protected', () => {
    // Deliberate: the guard tests `=== true`, and client and server must agree exactly, or a
    // document is filtered here and accepted there (or worse, the reverse).
    expect(isPushableDoc(response({ rosterOwned: 'yes' }))).toBe(true)
  })

  it('never pushes a local purge tombstone', () => {
    // Replicating one would delete the record on the SERVER — the opposite of a scope change.
    expect(isPushableDoc(response({ localPurge: true, _deleted: true }))).toBe(false)
  })

  it('never pushes a design document', () => {
    expect(isPushableDoc({ _id: '_design/tangy-form' })).toBe(false)
  })

  it('survives a malformed doc instead of throwing mid-replication', () => {
    expect(isPushableDoc(null)).toBe(false)
    expect(isPushableDoc({})).toBe(false)
    expect(isPushableDoc({ _id: 42 })).toBe(false)
  })
})

describe('isPushableDocLegacy', () => {
  it('is unchanged: everything but _design', () => {
    // Legacy groups must stay byte-for-byte legacy — including still pushing a roster-owned doc,
    // since a legacy group has no roster guard to refuse it.
    expect(isPushableDocLegacy({ _id: 'r1' })).toBe(true)
    expect(isPushableDocLegacy({ _id: 'r1', rosterOwned: true })).toBe(true)
    expect(isPushableDocLegacy({ _id: 'r1', localPurge: true })).toBe(true)
    expect(isPushableDocLegacy({ _id: '_design/x' })).toBe(false)
  })
})
