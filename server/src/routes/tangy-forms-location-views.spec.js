/**
 * The tablet's two location views must skip a response with no `items` (an integration-digest record), not
 * throw (PouchDB swallows it silently). Maps are rebuilt from source text with `emit` in scope.
 */
const { TangyFormsQueries } = require('../../../client/src/app/tangy-forms/tangy-forms.queries.ts')

const VIEWS = ['responsesByLocationId', 'responsesByYearMonthLocationId']

function run(view, doc) {
  const emitted = []
  const map = new Function('emit', `return (${TangyFormsQueries[view].map})`)((key, value) => emitted.push([key, value]))
  map(doc)
  return emitted
}

const located = {
  _id: 'r1',
  collection: 'TangyFormResponse',
  form: { id: 'class-registration' },
  startUnixtime: Date.UTC(2026, 9, 27, 12),
  items: [{ inputs: [{ name: 'location', tagName: 'TANGY-LOCATION', value: [{ level: 'region', value: 'R1' }, { level: 'school', value: 'S1' }] }] }]
}

describe.each(VIEWS)('%s', (view) => {

  it('skips a response with no items, without throwing', () => {
    const digest = { _id: 'd1', collection: 'TangyFormResponse', form: { id: 'integration-digest' }, startUnixtime: 0 }
    expect(() => run(view, digest)).not.toThrow()
    expect(run(view, digest)).toEqual([])
  })

  it('ADMIT: still indexes a response by its lowest location', () => {
    const emitted = run(view, JSON.parse(JSON.stringify(located)))
    expect(emitted).toHaveLength(1)
    expect(String(emitted[0][0]).startsWith('S1')).toBe(true)
  })

  it('ADMIT: still indexes a response with items but no location as noLocation', () => {
    const emitted = run(view, { ...located, items: [{ inputs: [{ name: 'q1', value: 'a' }] }] })
    expect(String(emitted[0][0]).startsWith('noLocation')).toBe(true)
  })
})
