/**
 * Admin-credential group writes skip `_design/roster-guard` (CouchDB never validates `_admin`), so `writeRefusal`
 * runs the SAME guard function in Node as a non-admin: those routes refuse exactly what a device push would.
 */
const { writeRefusal } = require('./write-scope.js')

const G = 'group-a'
const response = (extra = {}) => ({ _id: 'r1', form: { id: 'class-registration' }, items: [], ...extra })

describe('writeRefusal admits ordinary writes', () => {
  test('a new response', () => {
    expect(writeRefusal(response(), null, G)).toBeNull()
  })
  test('an edit of a stored response', () => {
    expect(writeRefusal(response({ a: 2 }), response({ _rev: '1-x', a: 1 }), G)).toBeNull()
  })
  test('archiving a stored response', () => {
    expect(writeRefusal(response({ archived: true }), response({ _rev: '1-x' }), G)).toBeNull()
  })
  test('a profile edit that relays an unchanged roster selector', () => {
    const stored = { _id: 'p1', form: { id: 'user-profile' }, sisId: 'T-9', _rev: '1-x' }
    expect(writeRefusal({ ...stored, name: 'new' }, stored, G)).toBeNull()
  })
})

describe('writeRefusal refuses what the guard refuses, with its reason', () => {
  test.each([
    ['a design document', { _id: '_design/roster-guard', validate_doc_update: 'function () {}' }],
    ['a local document', { _id: '_local/x' }],
    ['a traversal id', { _id: '../zz' }],
    ['no id at all', { a: 1 }]
  ])('%s', (label, doc) => {
    expect(writeRefusal(doc, null, G)).toMatch(/id/i)
  })

  test.each(['module-registry', 'roster-active', 'roster-template:student', 'digest:x'])('server-owned id %s', (id) => {
    expect(writeRefusal({ _id: id }, null, G)).toMatch(/maintained by the server/)
  })

  test('changing a roster-owned record, even by sending rosterOwned:false', () => {
    const stored = { _id: 's1', rosterOwned: true, _rev: '1-x', name: 'A' }
    expect(writeRefusal({ ...stored, rosterOwned: false, name: 'B' }, stored, G)).toMatch(/roster import/)
  })

  test('deleting a roster-owned record', () => {
    const stored = { _id: 's1', rosterOwned: true, _rev: '1-x' }
    expect(writeRefusal({ _id: 's1', _rev: '1-x', _deleted: true }, stored, G)).toMatch(/roster import/)
  })

  test('creating a roster-owned record', () => {
    expect(writeRefusal({ _id: 's2', rosterOwned: true }, null, G)).toMatch(/roster import/)
  })

  // Owner 2026-11-25: the editor cannot change who created a record. CouchDB's guard skips this rule
  // for a write with no device identity, so writeRefusal applies it itself.
  test('changing createdBy on a stored record', () => {
    expect(writeRefusal(response({ createdBy: 'u2' }), response({ _rev: '1-x', createdBy: 'u1' }), G)).toMatch(/createdBy/)
  })
  test('clearing createdBy on a stored record', () => {
    expect(writeRefusal(response(), response({ _rev: '1-x', createdBy: 'u1' }), G)).toMatch(/createdBy/)
  })
  test('ADMIT: an edit that keeps createdBy', () => {
    expect(writeRefusal(response({ createdBy: 'u1', a: 2 }), response({ _rev: '1-x', createdBy: 'u1' }), G)).toBeNull()
  })

  test('setting a protected field', () => {
    expect(writeRefusal(response({ sisId: 'T-1' }), response({ _rev: '1-x' }), G)).toMatch(/cannot set sisId/)
  })
})
