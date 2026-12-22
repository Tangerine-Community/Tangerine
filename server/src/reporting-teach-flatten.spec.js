const { registerFields, rowItems, rowId } = require('./reporting-teach-flatten')

describe('registerFields', () => {
  it('returns the plain values of a register, without its list, objects or couch internals', () => {
    const out = registerFields({
      _id: 'r', _rev: '1-a', collection: 'TangyFormResponse', timestamp: 1, type: 'attendance',
      submitted_at: 't', gps_lat: -1.2, closed: false, closed_reason: '', note: null,
      form: { id: 'attendance' }, items: [], attendanceList: [{ id: 's' }], location: { a: 1 }
    })
    expect(out).toEqual({ type: 'attendance', submitted_at: 't', gps_lat: -1.2, closed: false, closed_reason: '' })
  })

  it('returns {} for no register', () => {
    expect(registerFields(undefined)).toEqual({})
  })
})

describe('rowItems and rowId', () => {
  it('keeps a list that has learners', () => {
    const list = [{ id: 'a' }]
    expect(rowItems(list)).toBe(list)
  })

  it('gives one empty item for an empty or missing list', () => {
    expect(rowItems([])).toEqual([null])
    expect(rowItems(undefined)).toEqual([null])
  })

  it('keys a learner row by register and learner, and the register row by the register alone', () => {
    expect(rowId('reg', 'st')).toBe('reg-st')
    expect(rowId('reg', undefined)).toBe('reg')
  })
})
