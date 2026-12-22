/**
 * Pins a gap, does not close it: `direction` is honoured on pull and ignored on push (a scoped push filter would trap records on the device).
 * A download-only user can still push changes; when server-side enforcement lands these assertions fail.
 * The dormant `getPushFilter` is also asserted, as the reference implementation for that enforcement.
 */
const { isPushableDoc, isPushableDocLegacy } = require('../../../client/src/app/sync/push-doc-filter.ts')
const { getPushFilter } = require('../../../client/src/app/sync/get-push-selector.ts')
const fs = require('fs')
const path = require('path')

const ME = 'profile-me'
const DOWN_ONLY_SCHOOL = { level: 'School', value: 'school-down' }
const PUSHABLE_SCHOOL = { level: 'School', value: 'school-up' }

const docAt = (school, overrides) => ({
  _id: 'response-1',
  location: { School: school.value },
  createdBy: 'someone-else',
  ...overrides
})

describe('what the push filter actually refuses', () => {
  describe('the admit case', () => {
    it('offers an ordinary record', () => {
      expect(isPushableDoc(docAt(PUSHABLE_SCHOOL))).toBe(true)
    })

    it('offers a record the device authored', () => {
      expect(isPushableDoc(docAt(PUSHABLE_SCHOOL, { createdBy: ME }))).toBe(true)
    })
  })

  describe('the refuse case — the three it does exclude', () => {
    it('refuses a design document', () => {
      expect(isPushableDoc({ _id: '_design/roster-guard' })).toBe(false)
      expect(isPushableDocLegacy({ _id: '_design/roster-guard' })).toBe(false)
    })

    it('refuses a local purge tombstone, which would delete the record on the SERVER', () => {
      expect(isPushableDoc(docAt(PUSHABLE_SCHOOL, { localPurge: true }))).toBe(false)
    })

    it('refuses a roster-owned document, which the roster guard would reject anyway', () => {
      expect(isPushableDoc(docAt(PUSHABLE_SCHOOL, { rosterOwned: true }))).toBe(false)
    })

    it('legacy semantics exclude only _design, so a roster-owned doc still goes up there', () => {
      expect(isPushableDocLegacy(docAt(PUSHABLE_SCHOOL, { rosterOwned: true }))).toBe(true)
    })
  })

  describe('THE GAP — a download-only location does not stop an upload', () => {
    it('offers a record located at a download-only assignment', () => {
      expect(isPushableDoc(docAt(DOWN_ONLY_SCHOOL))).toBe(true)
    })

    it('does not consult a scope at all: the filter takes one argument, the document', () => {
      expect(isPushableDoc.length).toBe(1)
    })

    it('the wiring carries no scope either', () => {
      const source = fs.readFileSync(
        path.join(__dirname, '../../../client/src/app/sync/sync-couchdb.service.ts'), 'utf8')
      const body = source.slice(source.indexOf('private buildPushFilter'))
        .slice(0, source.slice(source.indexOf('private buildPushFilter')).indexOf('\n  }'))
      expect(body).toContain('isPushableDoc')
      // The whole finding in one assertion: the function that decides what may be pushed never
      // mentions the scope that carries `direction`.
      expect(body).not.toContain('pushScope')
      expect(body).not.toContain('direction')
    })
  })

  describe('the dormant reference implementation still means what it says', () => {
    const downOnly = [{ path: [PUSHABLE_SCHOOL], direction: 'up' }]

    it('refuses a document outside every push-capable entry', () => {
      const filter = getPushFilter(downOnly)
      expect(filter(docAt(DOWN_ONLY_SCHOOL))).toBe(false)
    })

    it('admits a document inside a push-capable entry', () => {
      const filter = getPushFilter(downOnly)
      expect(filter(docAt(PUSHABLE_SCHOOL))).toBe(true)
    })

    // The trapping problem that got it shelved, stated as a test so the trade-off is not forgotten:
    // without this exemption a teacher's OWN record outside her push scope could never leave.
    it('always admits a record the user authored, wherever it sits', () => {
      const filter = getPushFilter(downOnly, true, ME)
      expect(filter(docAt(DOWN_ONLY_SCHOOL, { createdBy: ME }))).toBe(true)
    })

    it('falls back to push-everything when no scope is supplied, which is why enabling it was a no-op', () => {
      const filter = getPushFilter([])
      expect(filter(docAt(DOWN_ONLY_SCHOOL))).toBe(true)
    })
  })
})
