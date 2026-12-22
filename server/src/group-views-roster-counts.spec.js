const views = require('./group-views.js')

/**
 * Run a view's map function against one document, capturing its emits.
 * @param {object} view the view definition
 * @param {object} doc the document to map
 * @returns {Array<Array>} the emitted [key, value] pairs
 */
function mapDoc (view, doc) {
  const emitted = []
  // `group-views.js:1` defines its own no-op `emit`, which shadows any global the test sets. CouchDB
  // runs the serialised source with `emit` supplied, so the test does the same.
  const run = new Function('emit', 'doc', '(' + view.map.toString() + ')(doc)')
  run((key, value) => emitted.push([key, value]), doc)
  return emitted
}

const activeClass = {
  _id: 'class-1', rosterClass: true, teacherProfileIds: ['t1', 't2']
}
const activeCore = {
  _id: 'core-1',
  rosterStudentCore: true,
  items: [{ inputs: [{ name: 'classId', value: 'class-1' }] }]
}

describe('rosterClassesByTeacher', () => {
  const view = views.rosterClassesByTeacher

  it('counts in the index rather than returning documents', () => {
    expect(view.reduce).toBe('_count')
  })

  it('emits one row per teacher of an active assignment', () => {
    expect(mapDoc(view, activeClass).map(e => e[0])).toEqual(['t1', 't2'])
  })

  it('emits nothing for an assignment archived under either flag', () => {
    expect(mapDoc(view, { ...activeClass, archive: true })).toEqual([])
    expect(mapDoc(view, { ...activeClass, archived: true })).toEqual([])
  })

  it('emits nothing for a closed assignment', () => {
    expect(mapDoc(view, { ...activeClass, closed: true })).toEqual([])
  })

  it('emits nothing for a document that is not a roster assignment', () => {
    expect(mapDoc(view, { _id: 'x', teacherProfileIds: ['t1'] })).toEqual([])
  })

  it('emits the assignment id as the value, so participants can be joined to it', () => {
    expect(mapDoc(view, activeClass)[0][1]).toBe('class-1')
  })
})

describe('rosterParticipantsByClass', () => {
  const view = views.rosterParticipantsByClass

  it('counts in the index rather than returning documents', () => {
    expect(view.reduce).toBe('_count')
  })

  it('emits one row keyed by the assignment a participant declares', () => {
    expect(mapDoc(view, activeCore).map(e => e[0])).toEqual(['class-1'])
  })

  it('emits a row per assignment when a participant declares several', () => {
    const core = { ...activeCore, items: [{ inputs: [{ name: 'classId', value: ['class-1', 'class-2'] }] }] }
    expect(mapDoc(view, core).map(e => e[0])).toEqual(['class-1', 'class-2'])
  })

  it('emits nothing for a participant archived under either flag', () => {
    expect(mapDoc(view, { ...activeCore, archive: true })).toEqual([])
    expect(mapDoc(view, { ...activeCore, archived: true })).toEqual([])
  })

  it('emits nothing for a participant that declares no assignment', () => {
    expect(mapDoc(view, { ...activeCore, items: [{ inputs: [] }] })).toEqual([])
  })
})
