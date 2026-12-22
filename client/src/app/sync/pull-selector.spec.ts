import { getPullSelector, docMatchesFlatClause } from './pull-selector'

/**
 * The pull selector decides what a device downloads; the clause evaluator decides what the purge
 * pass deletes. Pure functions of `syncDetails`, tested directly with no TestBed or PouchDB.
 */
describe('getPullSelector / docMatchesFlatClause', () => {
  const selectorFor = (details) => getPullSelector(details, 'client')
  const clausesFor = (details) => selectorFor(details)['$or']
  const matches = (doc, clause) => docMatchesFlatClause(doc, clause)
  // What the purge pass asks: does ANY clause of the current selector still admit this doc?
  const inScope = (doc, details) => clausesFor(details).some(clause => matches(doc, clause))

  const ME = 'profile-me'
  const OTHER = 'profile-other'

  const pullForm = (id) => ({ id, couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } })

  const legacyDevice = {
    formInfos: [pullForm('student-registration')],
    deviceSyncLocations: [{ value: [{ level: 'School', value: 'school-1' }] }],
    deviceId: 'device-1'
    // No createdByUserId: the legacy device path leaves every improved axis undefined.
  }
  const improvedScoped = { ...legacyDevice, createdByUserId: ME, syncCreatedByMe: true, collectedAtLocations: [] }
  const improvedOwnOnly = { ...improvedScoped, deviceSyncLocations: [], pullOwnRecordsOnly: true }

  const ACCESS_CLAUSE = { accessUserIds: { $elemMatch: { $eq: ME } } }
  const hasAccessClause = (details) => clausesFor(details).some(c => JSON.stringify(c) === JSON.stringify(ACCESS_CLAUSE))

  describe('the assignment axis', () => {
    it('is emitted when the session resolved an identity', () => {
      expect(hasAccessClause(improvedScoped)).toBe(true)
    })

    it('is emitted on the own-records-only path too', () => {
      // The case that motivated the axis: a trusted user with no pull scope. Without the clause
      // here, a record assigned to them but written by someone else reaches them nowhere.
      expect(hasAccessClause(improvedOwnOnly)).toBe(true)
    })

    it('is absent on the legacy device path, leaving that selector byte-for-byte legacy', () => {
      expect(hasAccessClause(legacyDevice)).toBe(false)
      expect(JSON.stringify(clausesFor(legacyDevice)).indexOf('accessUserIds')).toBe(-1)
    })

    it('does not depend on the createdByMe toggle', () => {
      // `createdByUserId` is the profile id, which the server sets regardless of that toggle.
      // Assignment is not authorship, so an admin turning off "records created by me" must not
      // also stop delivering the records assigned to that user.
      const noCreatedByMe = { ...improvedScoped, syncCreatedByMe: false }
      expect(hasAccessClause(noCreatedByMe)).toBe(true)
      expect(JSON.stringify(clausesFor(noCreatedByMe)).indexOf('"createdBy"')).toBe(-1)
    })

    it('only ever widens: every clause the axis-free selector emits is still emitted', () => {
      const before = clausesFor({ ...improvedScoped, createdByUserId: undefined }).map(c => JSON.stringify(c))
      const after = clausesFor(improvedScoped).map(c => JSON.stringify(c))
      before.forEach(clause => expect(after).toContain(clause))
    })
  })

  describe('the local evaluator, which the purge pass deletes by', () => {
    const core = (accessUserIds) => ({
      _id: 'core-1', form: { id: 'student-registration' }, createdBy: 'profile-import-service', accessUserIds
    })

    it('keeps a record assigned to me that I did not write and is not at my location', () => {
      // Fails without $elemMatch support, and the failure mode is a tombstone, not a missing row.
      expect(inScope(core([ME]), improvedScoped)).toBe(true)
      expect(inScope(core([ME]), improvedOwnOnly)).toBe(true)
    })

    it('keeps a record assigned to several teachers including me', () => {
      expect(inScope(core([OTHER, ME]), improvedScoped)).toBe(true)
    })

    it('does not keep a record assigned only to someone else', () => {
      expect(inScope(core([OTHER]), improvedOwnOnly)).toBe(false)
    })

    it('does not keep an unassigned or empty-assignment record', () => {
      expect(inScope(core([]), improvedOwnOnly)).toBe(false)
      expect(inScope({ _id: 'x', form: { id: 'student-registration' }, createdBy: OTHER }, improvedOwnOnly)).toBe(false)
    })

    it('survives malformed assignment fields without matching or throwing', () => {
      // Field present but not an array, and an array of objects. Real data will contain both.
      expect(() => inScope(core(ME as any), improvedOwnOnly)).not.toThrow()
      expect(inScope(core(ME as any), improvedOwnOnly)).toBe(false)
      expect(inScope(core([{ id: ME }] as any), improvedOwnOnly)).toBe(false)
      expect(inScope(core(null), improvedOwnOnly)).toBe(false)
    })

    it('still evaluates the flat equality clauses exactly as before', () => {
      const atMySchool = { form: { id: 'student-registration' }, location: { School: 'school-1' } }
      const elsewhere = { form: { id: 'student-registration' }, location: { School: 'school-2' } }
      expect(inScope(atMySchool, improvedScoped)).toBe(true)
      expect(inScope(elsewhere, improvedScoped)).toBe(false)
      // A missing intermediate object must be a miss, not a crash.
      expect(matches({ form: { id: 'student-registration' } }, { 'location.School': 'school-1' })).toBe(false)
    })

    it('treats a clause naming a field the doc lacks as a miss', () => {
      expect(matches({}, ACCESS_CLAUSE)).toBe(false)
      expect(matches(null, ACCESS_CLAUSE)).toBe(false)
    })
  })
})
