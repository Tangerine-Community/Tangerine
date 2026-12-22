/**
 * A pull-selector clause must narrow, or not be emitted at all: a missing interpolated piece makes `JSON.stringify` drop the key and widen
 * the clause silently. The guard sits where the clause is emitted (not at each producer); the user axis is already ternary-guarded.
 * Both halves are asserted: each refusal is paired with the well-formed case it must leave untouched.
 */
const { getPullSelector } = require('../../../shared/sync/pull-selector.js')

const ME = 'profile-me'
const SCHOOL = { level: 'School', value: 'school-1' }

const PULLED_FORM = {
  id: 'obs',
  couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true }
}

function detailsWith (overrides) {
  return {
    createdByUserId: ME,
    syncCreatedByMe: true,
    pullOwnRecordsOnly: false,
    deviceId: 'device-1',
    deviceSyncLocations: [{ value: [SCHOOL] }],
    collectedAtLocations: [],
    formInfos: [PULLED_FORM],
    ...overrides
  }
}

// What actually crosses the wire. Asserting on the in-memory object would miss the entire defect,
// because the undefined value is still a property until it is serialised.
function onTheWire (syncDetails) {
  return JSON.parse(JSON.stringify(getPullSelector(syncDetails, 'client'))).$or
}

describe('a pull-selector clause either narrows or is not emitted', () => {
  describe('the admit case — a well-formed scope still produces its clauses', () => {
    it('emits the per-form location clause for a well-formed entry', () => {
      const clauses = onTheWire(detailsWith({}))
      expect(clauses).toContainEqual({ 'form.id': 'obs', 'location.School': 'school-1' })
    })

    it('emits the unfiltered per-form clause when the form does not filter by location', () => {
      const clauses = onTheWire(detailsWith({
        formInfos: [{ id: 'obs', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: false } }]
      }))
      expect(clauses).toContainEqual({ 'form.id': 'obs' })
    })

    it('still emits the caller own-profile and own-records clauses', () => {
      const clauses = onTheWire(detailsWith({}))
      expect(clauses).toContainEqual({ _id: ME })
      expect(clauses).toContainEqual({ createdBy: ME })
    })

    it('leaves the assignment clause, whose value is deliberately not a flat string, alone', () => {
      const clauses = onTheWire(detailsWith({}))
      expect(clauses).toContainEqual({ accessUserIds: { $elemMatch: { $eq: ME } } })
    })
  })

  describe('the refuse case — a clause that cannot narrow is dropped, not widened', () => {
    // The canonical finding-100 shape: a bare string id where `{level, value}` belongs.
    it('drops the location clause when the scope element is a bare string', () => {
      const clauses = onTheWire(detailsWith({ deviceSyncLocations: [{ value: ['school-1'] }] }))
      expect(clauses).not.toContainEqual({ 'form.id': 'obs' })
      for (const clause of clauses) {
        expect(Object.keys(clause).some(k => k.startsWith('location.'))).toBe(
          Object.keys(clause).includes('location.School')
        )
      }
    })

    it('drops the location clause when the element carries a level but no value', () => {
      const clauses = onTheWire(detailsWith({ deviceSyncLocations: [{ value: [{ level: 'School' }] }] }))
      expect(clauses).not.toContainEqual({ 'form.id': 'obs' })
      expect(clauses).not.toContainEqual({ 'form.id': 'obs', 'location.School': undefined })
    })

    // The worst one: with no id, `{ "form.id": undefined }` serialises to `{}` — every document.
    it('never emits an empty clause, which would match the whole database', () => {
      const clauses = onTheWire(detailsWith({
        formInfos: [{ couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: false } }]
      }))
      for (const clause of clauses) {
        expect(Object.keys(clause).length).toBeGreaterThan(0)
      }
    })

    it('drops the form clause when the form has no id but does filter by location', () => {
      const clauses = onTheWire(detailsWith({
        formInfos: [{ couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } }]
      }))
      expect(clauses).not.toContainEqual({ 'location.School': 'school-1' })
    })

    // Same class as the manifest key `['issue-device', level, value, null]` that `fce72c004` fixed:
    // without a device id the clause stops being addressed to anyone and becomes every issue here.
    it('drops the device-addressed issue clause when no device id is supplied', () => {
      const clauses = onTheWire(detailsWith({ deviceId: undefined }))
      const issueClauses = clauses.filter(c => c.type === 'issue')
      for (const clause of issueClauses) {
        const addressed = clause.sendToAllDevices === true || typeof clause.sendToDeviceById === 'string'
        expect(addressed).toBe(true)
      }
    })

    it('drops the collectedAt clause when its element is malformed', () => {
      const clauses = onTheWire(detailsWith({
        collectedAtLocations: [{ value: [{ value: 'school-1' }] }]
      }))
      for (const clause of clauses) {
        expect(Object.keys(clause).some(k => k.startsWith('collectedAt.'))).toBe(false)
      }
    })
  })

  describe('the invariant, stated once over every branch', () => {
    const cases = {
      'bare string element': { deviceSyncLocations: [{ value: ['school-1'] }] },
      'level without value': { deviceSyncLocations: [{ value: [{ level: 'School' }] }] },
      'value without level': { deviceSyncLocations: [{ value: [{ value: 'school-1' }] }] },
      'empty strings': { deviceSyncLocations: [{ value: [{ level: '', value: '' }] }] },
      'form without an id': { formInfos: [{ couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } }] },
      'no device id': { deviceId: undefined },
      'own-records-only branch': { pullOwnRecordsOnly: true, collectedAtLocations: [{ value: [{ level: 'School' }] }] }
    }

    for (const [name, overrides] of Object.entries(cases)) {
      it(`emits no empty clause and no undefined-keyed clause: ${name}`, () => {
        const built = getPullSelector(detailsWith(overrides), 'client')
        for (const clause of built.$or) {
          for (const key of Object.keys(clause)) {
            expect(`${key}=${clause[key]}`).not.toMatch(/undefined/)
          }
          expect(Object.keys(clause).length).toBeGreaterThan(0)
        }
      })
    }
  })
})
