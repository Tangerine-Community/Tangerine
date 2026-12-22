/**
 * The manifest view (`shared/sync/manifest-view-map.js`) must agree with the pull selector `docInPullScope`
 * (`security/pull-scope.js`), which stays the definition. Runs in Jest with no rig by calling the map function
 * directly; a generated fixture space is itself asserted at the bottom.
 */
const { manifestKeysFor, emittedKeys, viewEmits } = require('../../../shared/sync/manifest-view-map.js')
const { docInPullScope } = require('./pull-scope.js')

const ME = 'user-me'
const OTHER = 'user-other'
const IMPORTER = 'roster-import-service-account'
const DEVICE = 'device-1'
const IN = { level: 'School', value: 'school-in' }
const OUT = { level: 'School', value: 'school-out' }

/**
 * The group's `forms.json` as six shapes that behave differently under the veto. A `user-profile` with no
 * `couchdbSyncSettings` is mandatory (absence is not a veto); one with `enabled: false` is the only way to reach
 * the own-profile exemption in `docInPullScope`.
 */
const FORMS = [
  { id: 'obs-pull', couchdbSyncSettings: { enabled: true, pull: true, filterByLocation: true } },
  { id: 'upload-only', couchdbSyncSettings: { enabled: true, pull: false, filterByLocation: true } },
  { id: 'retired', couchdbSyncSettings: { enabled: false, pull: true, filterByLocation: true } },
  { id: 'about', couchdbSyncSettings: null },
  { id: 'user-profile', couchdbSyncSettings: null },
  { id: 'profile-off', couchdbSyncSettings: { enabled: false, pull: true, filterByLocation: true } }
]

const LOCATIONS = {
  in: { School: IN.value },
  out: { School: OUT.value },
  absent: undefined
}
const ASSIGNMENTS = { mine: [ME], other: [OTHER], empty: [], absent: undefined }

/**
 * Every document shape the axes can produce, plus one server-only document. The axes are crossed, not sampled,
 * because the defects live in the combinations.
 */
function buildDocs () {
  const docs = []
  for (const form of FORMS) {
    for (const createdBy of [ME, OTHER, IMPORTER]) {
      for (const identity of ['mine', 'other']) {
        for (const location of ['in', 'out', 'absent']) {
          for (const collectedAt of ['in', 'out', 'absent']) {
            for (const assigned of ['mine', 'other', 'empty', 'absent']) {
              const label = `${form.id}/${createdBy}/${identity}/loc-${location}/coll-${collectedAt}/assigned-${assigned}`
              docs.push({
                label,
                doc: {
                  // `_id === ME` is this user's OWN PROFILE — one document, and the only thing the
                  // `{_id}` clause can ever match. It is why the exemption can never reach a colleague.
                  _id: identity === 'mine' ? ME : `doc-${docs.length}`,
                  form: { id: form.id },
                  createdBy,
                  location: LOCATIONS[location],
                  collectedAt: LOCATIONS[collectedAt],
                  accessUserIds: ASSIGNMENTS[assigned]
                }
              })
            }
          }
        }
      }
    }
  }
  // Issues are a different document shape (no `form`; location ANDed with a delivery rule); without them
  // the `issue-*` key families would have no producer.
  const deliveries = [
    { name: 'all-devices', fields: { sendToAllDevices: true } },
    { name: 'this-device', fields: { sendToDeviceById: DEVICE } },
    { name: 'other-device', fields: { sendToDeviceById: 'device-other' } },
    { name: 'context-client', fields: { resolveOnAppContext: 'client' } },
    { name: 'context-server', fields: { resolveOnAppContext: 'server' } }
  ]
  for (const location of ['in', 'out', 'absent']) {
    for (const delivery of deliveries) {
      docs.push({
        label: `issue/loc-${location}/${delivery.name}`,
        doc: { _id: `issue-${location}-${delivery.name}`, type: 'issue', location: LOCATIONS[location], ...delivery.fields }
      })
    }
  }
  // Never replicated by any route, and no clause may ever deliver one.
  docs.push({ label: '_design/server-only', doc: { _id: '_design/roster-guard', language: 'javascript' } })
  return docs
}

/**
 * The session axes. Posture is not a separate axis (it resolves upstream into one of three values), but ABSENT
 * `syncCreatedByMe` is its own case: the own-records branch admits on `!== false`, the default branch requires truthy.
 */
function buildSessions () {
  const scopes = [
    {
      name: 'empty-scope',
      // No pull-capable scope ⇒ the own-records-only branch, which returns before any per-form clause.
      // This is the posture every scoped user on SEF is actually in.
      deviceSyncLocations: [], collectedAtLocations: [], pullOwnRecordsOnly: true
    },
    {
      name: 'one-location',
      deviceSyncLocations: [{ value: [IN] }], collectedAtLocations: [], pullOwnRecordsOnly: false
    },
    {
      // - A collected-at entry is also pull-capable, so the same path appears in BOTH lists
      // (`resolve-pull-scope.js` derives `deviceSyncLocations` from every entry, `collectedAtLocations` from the subset).
      name: 'collected-at-scope',
      deviceSyncLocations: [{ value: [IN] }], collectedAtLocations: [{ value: [IN] }], pullOwnRecordsOnly: false
    }
  ]
  const sessions = []
  for (const scope of scopes) {
    for (const own of ['absent', 'true', 'false']) {
      const { name, ...rest } = scope
      sessions.push({
        label: `${name}/own-${own}`,
        syncDetails: {
          ...rest,
          createdByUserId: ME,
          deviceId: DEVICE,
          formInfos: FORMS,
          ...(own === 'absent' ? {} : { syncCreatedByMe: own === 'true' })
        }
      })
    }
  }
  return sessions
}

const DOCS = buildDocs()
const SESSIONS = buildSessions()

describe('manifest fixture space', () => {
  it('crosses every axis without collapsing', () => {
    // 6 forms x 3 authors x 2 identities x 3 locations x 3 provenances x 4 assignment shapes,
    // + 3 locations x 5 issue delivery rules, + 1 server-only document.
    expect(DOCS.length).toBe(6 * 3 * 2 * 3 * 3 * 4 + 3 * 5 + 1)
    expect(new Set(DOCS.map(entry => entry.label)).size).toBe(DOCS.length)
    expect(SESSIONS.length).toBe(9)
    expect(new Set(SESSIONS.map(entry => entry.label)).size).toBe(SESSIONS.length)
  })

  it('carries the variants the real groups actually run', () => {
    const forms = FORMS.filter(form => form.id === 'user-profile')
    expect(forms).toHaveLength(1)
    // 13 of 15 groups: no settings object at all, which is NOT a veto.
    expect(forms[0].couchdbSyncSettings).toBeNull()
    // The other 2 of 15, and the only route to the own-profile exemption.
    expect(FORMS.find(form => form.id === 'profile-off').couchdbSyncSettings.enabled).toBe(false)
    // A roster-imported profile: importer-authored, no assignments, `location` and not `collectedAt`.
    expect(DOCS.some(({ doc }) => doc.createdBy === IMPORTER && doc._id === ME &&
      doc.accessUserIds === undefined && doc.location && !doc.collectedAt)).toBe(true)
  })

  it('omits syncCreatedByMe rather than setting it undefined', () => {
    const absent = SESSIONS.filter(entry => entry.label.endsWith('own-absent'))
    expect(absent).toHaveLength(3)
    for (const entry of absent) {
      expect('syncCreatedByMe' in entry.syncDetails).toBe(false)
    }
  })

  // ASSERT THE ADMIT CASE. A fixture space every session refuses would satisfy any agreement test
  // ever written, because two functions that both return false agree perfectly.
  it('is non-degenerate: every session both admits and refuses documents', () => {
    for (const session of SESSIONS) {
      const admitted = DOCS.filter(({ doc }) => viewEmits(doc, session.syncDetails, 'client'))
      expect({ session: session.label, admits: admitted.length > 0 }).toEqual({ session: session.label, admits: true })
      expect(admitted.length).toBeLessThan(DOCS.length)
    }
  })

  /**
   * Exhaustiveness (coverage cannot reach `shared/`): a family that never fires is a fixture hole; an emit
   * family the list does not name is an index row nobody reads.
   */
  const EXPECTED_FAMILIES = ['assigned', 'collectedAt', 'createdBy', 'form',
    'issue-all', 'issue-context', 'issue-device', 'location']

  it('emits every key family the map defines, and no family this spec does not know about', () => {
    const families = new Set()
    for (const { doc } of DOCS) { for (const key of emittedKeys(doc)) { families.add(key[0]) } }
    expect([...families].sort()).toEqual(EXPECTED_FAMILIES)
  })

  // Every guard's FALSE path, one probe each. This is the branch coverage, asserted rather than
  // measured: an emit that stops guarding its input starts writing junk keys into the index, and a
  // junk key that happens to collide with a query key is a disclosure.
  it('emits nothing for the shapes each guard exists to reject', () => {
    expect(emittedKeys(null)).toEqual([])
    expect(emittedKeys({})).toEqual([])
    expect(emittedKeys({ _id: 123 })).toEqual([])
    expect(emittedKeys({ _id: '_design/roster-guard' })).toEqual([])
    expect(emittedKeys({ _id: 'a', createdBy: '' })).toEqual([])
    expect(emittedKeys({ _id: 'a', accessUserIds: [] })).toEqual([])
    expect(emittedKeys({ _id: 'a', accessUserIds: ['', null] })).toEqual([])
    expect(emittedKeys({ _id: 'a', collectedAt: { School: '' } })).toEqual([])
    // A location with no form cannot match `{form.id, location.<level>}`, so it must not be indexed.
    expect(emittedKeys({ _id: 'a', location: { School: 's' } })).toEqual([])
    // A falsy level value is not a location.
    expect(emittedKeys({ _id: 'a', form: { id: 'f' }, location: { School: '' } })).toEqual([['form', 'f']])
    // An issue with no delivery rule reaches nobody, and `sendToAllDevices` must be exactly true.
    expect(emittedKeys({ _id: 'a', type: 'issue', location: { School: 's' } })).toEqual([])
    expect(emittedKeys({ _id: 'a', type: 'issue', location: { School: 's' }, sendToAllDevices: false })).toEqual([])
    // The delivery fields only count on an issue.
    expect(emittedKeys({ _id: 'a', location: { School: 's' }, sendToAllDevices: true })).toEqual([])
  })

  it('never emits a key for a server-only document', () => {
    expect(emittedKeys({ _id: '_design/roster-guard' })).toEqual([])
    for (const session of SESSIONS) {
      expect(viewEmits({ _id: '_design/roster-guard' }, session.syncDetails, 'client')).toBe(false)
    }
  })

  it('asks for no key family the map cannot emit', () => {
    const emitted = new Set()
    for (const { doc } of DOCS) { for (const key of emittedKeys(doc)) { emitted.add(key[0]) } }
    for (const session of SESSIONS) {
      for (const key of manifestKeysFor(session.syncDetails, 'client')) {
        // A query key family with no producer is a clause that silently returns nothing.
        expect({ session: session.label, family: key[0], producible: emitted.has(key[0]) })
          .toEqual({ session: session.label, family: key[0], producible: true })
      }
    }
  })
})

/**
 * Soundness (failure is silent data loss): docInPullScope(doc, s) implies viewEmits(doc, s) || isOwnProfile(doc, s).
 * `isOwnProfile` stays on the right: the route adds the caller's own profile outside the view; never "fix" it by
 * emitting `['form', 'user-profile']`, which would expose every colleague's profile.
 */
describe('manifest soundness: everything the selector allows is reachable', () => {
  const isOwnProfile = (doc, syncDetails) => !!(syncDetails.createdByUserId && doc._id === syncDetails.createdByUserId)

  it('never allows a document the manifest cannot deliver', () => {
    const unreachable = []
    for (const session of SESSIONS) {
      for (const { label, doc } of DOCS) {
        if (!docInPullScope(doc, session.syncDetails, 'client')) { continue }
        if (viewEmits(doc, session.syncDetails, 'client') || isOwnProfile(doc, session.syncDetails)) { continue }
        unreachable.push(`${session.label} :: ${label}`)
      }
    }
    expect(unreachable).toEqual([])
  })

  // ASSERT THE ADMIT CASE. The assertion above is satisfied completely by a `docInPullScope` that
  // allows nothing at all, so the premise has to be shown to fire.
  it('allows documents in every session, so the implication is not vacuous', () => {
    for (const session of SESSIONS) {
      const allowed = DOCS.filter(({ doc }) => docInPullScope(doc, session.syncDetails, 'client'))
      expect({ session: session.label, allows: allowed.length > 0 })
        .toEqual({ session: session.label, allows: true })
      expect(allowed.length).toBeLessThan(DOCS.length)
    }
  })

  // The own-profile term must be LOAD-BEARING rather than decorative: there has to be at least one
  // case where the selector allows a document that the view genuinely does not emit, and that case
  // must be the caller's own profile and nothing else.
  it('carries its weight only on the own profile, never on anything else', () => {
    const carried = []
    for (const session of SESSIONS) {
      for (const { label, doc } of DOCS) {
        if (!docInPullScope(doc, session.syncDetails, 'client')) { continue }
        if (viewEmits(doc, session.syncDetails, 'client')) { continue }
        carried.push({ label, ownProfile: isOwnProfile(doc, session.syncDetails) })
      }
    }
    expect(carried.length).toBeGreaterThan(0)
    expect(carried.filter(entry => !entry.ownProfile)).toEqual([])
  })
})

/**
 * Exactness: the manifest must not deliver what the selector refuses. The weight is in classifying the view's
 * excess (the form veto alone; the own-records flag is enforced by omitting the key); an unclassified disagreement fails.
 * The route's post-filter has exactly two jobs: apply the form veto and add the caller's own profile.
 */
describe('manifest exactness: the view over-delivers in exactly one known way', () => {
  const isOwnProfile = (doc, syncDetails) => !!(syncDetails.createdByUserId && doc._id === syncDetails.createdByUserId)

  /** The group's own upload-only veto, read from the same forms.json the post-filter reads. */
  const formIsVetoed = (doc) => {
    const info = FORMS.find(entry => entry.id === (doc.form && doc.form.id))
    const settings = info && info.couchdbSyncSettings
    return !!settings && (settings.pull === false || settings.enabled === false)
  }

  /** Was authorship the ONLY reason the view matched? Then the own-records flag is what refused it. */
  const matchedOnlyByAuthorship = (doc, syncDetails) => {
    const wanted = manifestKeysFor(syncDetails, 'client').map(key => JSON.stringify(key))
    const hits = emittedKeys(doc).map(key => JSON.stringify(key)).filter(key => wanted.indexOf(key) !== -1)
    return hits.length > 0 && hits.every(key => key === JSON.stringify(['createdBy', syncDetails.createdByUserId]))
  }

  it('delivers exactly the selector once the post-filter is applied', () => {
    const wrong = []
    for (const session of SESSIONS) {
      for (const { label, doc } of DOCS) {
        const candidate = viewEmits(doc, session.syncDetails, 'client') || isOwnProfile(doc, session.syncDetails)
        const delivered = candidate && docInPullScope(doc, session.syncDetails, 'client')
        if (delivered !== docInPullScope(doc, session.syncDetails, 'client')) {
          wrong.push(`${session.label} :: ${label}`)
        }
      }
    }
    expect(wrong).toEqual([])
  })

  it('has no unexplained over-delivery', () => {
    const unexplained = []
    const seen = { veto: 0, ownRecords: 0 }
    for (const session of SESSIONS) {
      for (const { label, doc } of DOCS) {
        if (!viewEmits(doc, session.syncDetails, 'client')) { continue }
        if (docInPullScope(doc, session.syncDetails, 'client')) { continue }
        // The veto does not apply to the caller's own profile — identity outranks the form setting.
        if (formIsVetoed(doc) && !isOwnProfile(doc, session.syncDetails)) { seen.veto++; continue }
        if (matchedOnlyByAuthorship(doc, session.syncDetails)) { seen.ownRecords++; continue }
        unexplained.push(`${session.label} :: ${label}`)
      }
    }
    expect(unexplained).toEqual([])
    // Assert the admit case: an empty veto count would leave the classification untested.
    // The own-records count must stay ZERO; non-zero means `manifestKeysFor` no longer mirrors the selector.
    expect({ vetoSeen: seen.veto > 0, ownRecordsExcess: seen.ownRecords })
      .toEqual({ vetoSeen: true, ownRecordsExcess: 0 })
  })
})
