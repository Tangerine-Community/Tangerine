/**
 * Server-owned ids: documents the server reads by fixed id and trusts without a provenance check.
 * No device or upload-token caller may create, change or delete one. The roster guard runs inside
 * CouchDB and cannot require this module, so it carries an inlined copy; this spec keeps the two equal.
 */
const { SERVER_OWNED_IDS, SERVER_OWNED_PREFIXES, isServerOwnedId } = require('./server-owned-ids.js')
const { validateDocUpdateSource } = require('./validate-doc-update.js')

const validate = validateDocUpdateSource()
const asDevice = { name: 'teacher-1', roles: ['tablet-user'] }
const asServer = { name: 'admin', roles: ['_admin'] }

const guardSource = validateDocUpdateSource().toString()
const inlined = (name) => {
  const m = guardSource.match(new RegExp(`var ${name} = (\\[[^\\]]*\\])`))
  if (!m) throw new Error(`${name} is not inlined in the roster guard`)
  return JSON.parse(m[1].replace(/'/g, '"'))
}

describe('server-owned ids', () => {
  test('the roster guard inlines exactly the same fixed ids', () => {
    expect(inlined('SERVER_OWNED_IDS')).toEqual(SERVER_OWNED_IDS)
  })

  test('the roster guard inlines exactly the same prefixes', () => {
    expect(inlined('SERVER_OWNED_PREFIXES')).toEqual(SERVER_OWNED_PREFIXES)
  })

  test('admit: an ordinary response id is not server-owned', () => {
    expect(isServerOwnedId('b1f0c2de-0000-4000-8000-000000000001')).toBe(false)
    expect(isServerOwnedId('attendance-class-1/2026/11/12')).toBe(false)
  })

  test.each(['module-registry', 'roster-active', 'integration-pipeline', 'roster-import-service-account',
    'roster-template:student-registration', 'digest:class-1',
    'sync-stamp:b1f0c2de-0000-4000-8000-000000000001'])('%s is server-owned', (id) => {
    expect(isServerOwnedId(id)).toBe(true)
  })

  test('a non-string id is not server-owned (no throw)', () => {
    expect(isServerOwnedId(undefined)).toBe(false)
  })
})

describe('roster guard (validate_doc_update) on server-owned ids', () => {
  test('admit: an ordinary response from a device', () => {
    expect(() => validate({ _id: 'r1', form: { id: 'form-maths' } }, null, asDevice)).not.toThrow()
  })

  test.each(['module-registry', 'roster-active', 'roster-template:student-registration',
    'sync-stamp:b1f0c2de-0000-4000-8000-000000000001'])(
    'refuses a device creating %s', (id) => {
      expect(() => validate({ _id: id, modules: [] }, null, asDevice))
        .toThrow(expect.objectContaining({ forbidden: expect.stringContaining('server') }))
    })

  test('refuses a device updating or deleting module-registry', () => {
    const stored = { _id: 'module-registry', _rev: '1-a', modules: [] }
    expect(() => validate({ _id: 'module-registry', modules: [{ id: 'x' }] }, stored, asDevice)).toThrow()
    expect(() => validate({ _id: 'module-registry', _deleted: true }, stored, asDevice)).toThrow()
  })

  // TeachApiService device bookkeeping (client/src/app/class/_services/teach-api.service.ts), pushed
  // through the improved sync proxy by a non-admin. No reserved id or prefix may match them.
  test.each(['student-log-conflict-cursor', 'student-log-backfill-done-v2'])(
    'admit: a device writing the TangyLog marker %s', (id) => {
      const doc = { _id: id, collection: 'TangyLog', type: 'marker' }
      expect(isServerOwnedId(id)).toBe(false)
      expect(() => validate(doc, null, asDevice)).not.toThrow()
      expect(() => validate({ ...doc, at: 2 }, { ...doc, _rev: '1-a' }, asDevice)).not.toThrow()
    })

  test('admit: the server writing module-registry', () => {
    expect(() => validate({ _id: 'module-registry', modules: [] }, null, asServer)).not.toThrow()
  })
})
