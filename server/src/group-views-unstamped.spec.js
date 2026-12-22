/**
 * `unstampedResponsesByUserProfileId` is the only way the sync-session backfill finds a user's records that reached
 * the server without `createdBy` (an unconfirmed user's `/upload`). The map is run from its source, as CouchDB runs it.
 */
const views = require('./group-views.js')

function rowsFor (doc) {
  const rows = []
  const map = new Function('emit', `return (${views.unstampedResponsesByUserProfileId.toString()})`)((k, v) => rows.push([k, v]))
  map(doc)
  return rows
}

function legacyUpload (overrides = {}) {
  return {
    _id: 'r1',
    collection: 'TangyFormResponse',
    form: { id: 'example' },
    items: [
      { id: 'i1', inputs: [{ name: 'q1', value: 'a' }, { name: 'userProfileId', value: 'p-1' }, { name: 'tabletUserName', value: 'u1' }] },
      { id: 'i2', inputs: [{ name: 'q2', value: 'b' }] }
    ],
    ...overrides
  }
}

describe('unstampedResponsesByUserProfileId', () => {
  test('ADMIT: emits a record as the legacy /upload writes it, keyed by its userProfileId input', () => {
    expect(rowsFor(legacyUpload())).toEqual([['p-1', true]])
  })

  test('finds the userProfileId input in a later item too', () => {
    const doc = legacyUpload({ items: [{ id: 'i1', inputs: [] }, { id: 'i2', inputs: [{ name: 'userProfileId', value: 'p-2' }] }] })
    expect(rowsFor(doc)).toEqual([['p-2', true]])
  })

  test('trims the key', () => {
    const doc = legacyUpload({ items: [{ id: 'i1', inputs: [{ name: 'userProfileId', value: '  p-1 ' }] }] })
    expect(rowsFor(doc)).toEqual([['p-1', true]])
  })

  test.each([
    ['already stamped', legacyUpload({ createdBy: 'p-1' })],
    ['a user-profile', legacyUpload({ form: { id: 'user-profile' } })],
    ['not a response', legacyUpload({ collection: 'other' })],
    ['no items', legacyUpload({ items: undefined })],
    ['no userProfileId input', legacyUpload({ items: [{ id: 'i1', inputs: [{ name: 'q1', value: 'a' }] }] })],
    ['an empty userProfileId', legacyUpload({ items: [{ id: 'i1', inputs: [{ name: 'userProfileId', value: '' }] }] })]
  ])('emits nothing for %s', (label, doc) => {
    expect(rowsFor(doc)).toEqual([])
  })
})
