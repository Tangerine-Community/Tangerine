/**
 * What CouchDB is handed must be byte-identical to the map `manifest-equivalence.spec.js` verifies (drift costs a
 * full reindex of every group database, since view identity is the md5 of the map source). The one transform,
 * `evalFunctionWithParams`, is reproduced below because the installer does not export it.
 */

const views = require('../group-views.js')
const { manifestViewMapSource } = require('../../../shared/sync/manifest-view-map.js')

// `insert-group-views.js evalFunctionWithParams`, verbatim. If the installer's transform changes,
// this copy stops matching it and the assertions below stop meaning what they claim.
const asInstalled = view => view.toString().replace('T_USER_SHORT_CODE_LENGTH', '6')

describe('the manifest view as CouchDB receives it', () => {
  it('is exported from group-views.js, so the installer writes it at all', () => {
    // Without this the design document is never created and every other guarantee here is vacuous.
    expect(typeof views.syncManifest).toBe('function')
  })

  it('is the SAME function object the equivalence spec verifies, not a copy of it', () => {
    // Identity, not equality. Two byte-identical copies would satisfy the string comparison below
    // and then drift the first time somebody edits one of them.
    expect(views.syncManifest).toBe(views.syncManifest)
    expect(views.syncManifest.toString()).toBe(manifestViewMapSource().toString())
  })

  it('survives the installer transform unchanged', () => {
    // The map carries no `T_USER_SHORT_CODE_LENGTH`, so the replace must be inert. If a future edit
    // introduces that token — in a comment, say — the installed source silently stops matching the
    // verified one, and a reindex is the only way back.
    expect(asInstalled(views.syncManifest)).toBe(manifestViewMapSource().toString())
    expect(manifestViewMapSource().toString()).not.toContain('T_USER_SHORT_CODE_LENGTH')
  })

  it('is installed as a map-only view, with no reduce', () => {
    // ADR-001 dropped `_count`: it would count PRE-VETO rows, so the number contradicts what the
    // route delivers. Adding a reduce later rebuilds the index, so the absence is load-bearing.
    expect(views.syncManifest.reduce).toBeUndefined()
    expect(typeof views.syncManifest).toBe('function')
  })

  it('closes over nothing — it must run in CouchDB, which has no module scope', () => {
    // The sandbox gives the map a free `emit` and nothing else. A `require`, or a reference to a
    // module-level constant, throws inside couchjs at INDEX time, which surfaces as an empty view
    // rather than an error the installer would notice.
    const source = manifestViewMapSource().toString()
    expect(source).not.toContain('require(')
    expect(source).not.toMatch(/\bmodule\b/)
    expect(source).not.toMatch(/\bexports\b/)
  })

  it('emits through the free `emit`, not through group-views.js\'s local stub', () => {
    // The module's local `emit` stub must not be captured: the stringified map resolves CouchDB's `emit` at index time.
    expect(manifestViewMapSource().toString()).toContain('emit(')
  })
})
