/**
 * The initial-sync MANIFEST view, and the query keys that read it.
 *
 * ADR-001. The pull selector (`shared/sync/pull-selector.js`) is a Mango `$or` with no usable index,
 * so answering "what may this user download" costs a scan of the whole group database, per user, per
 * first sync. This view moves that question to an index: the map emits one key per AXIS a document
 * sits on, and `manifestKeysFor` turns one user's resolved scope into the list of keys to ask for.
 * The union of those keys is the manifest.
 *
 * ⛔ THE VIEW IS DELIBERATELY BROADER THAN THE SELECTOR, and that is not a defect to fix.
 * A map function sees ONE document and nothing else. It cannot see the group's `forms.json`, so it
 * cannot apply the upload-only veto; it cannot see a user's `syncCreatedByMe`, so it cannot apply
 * the own-records toggle. Both stay where they already live — `security/pull-scope.js` — and run as a
 * POST-FILTER over what the view returns. Widening the map to try to express them would make the
 * view a per-group, per-user artifact, which is the one thing an index cannot be.
 *
 * WHERE THE FORM DECISION IS APPLIED, PER AXIS — the rule is the clause's shape, not preference:
 *   - The ROUTING clause names a form, and only a PULL-ENABLED form emits it. That is an INCLUSION,
 *     so the query enumerates the (location, form) pairs and the answer is exact.
 *   - `createdBy`, `accessUserIds` and `collectedAt` are form-agnostic: they deliver a document
 *     whatever its form, and the veto REMOVES some afterwards. That is an EXCLUSION — "every form
 *     except the vetoed ones" — and a `keys` list can only enumerate inclusions. A document whose
 *     `form.id` is absent from `forms.json` is not vetoed and must still arrive, and no enumeration
 *     can name it. Those axes keep the post-filter; narrowing them by key would be silent data loss.
 *
 * ⛔ A USER'S OWN PROFILE IS NOT EMITTED, on purpose. The selector delivers it as `{_id: <own id>}`,
 * which is a single document known by id — the route adds it OUTSIDE the view, the same way it is
 * ungated by `syncCreatedByMe` inside the selector. Emitting it here would need a key family whose
 * only member is the caller, and a reader who forgets the route adds it separately will conclude the
 * view is missing a clause and "fix" it by emitting `['form', 'user-profile']`, which hands every
 * teacher every colleague's profile. It is left out, and the equivalence spec asserts why.
 *
 * ⛔ THE MAP IS STRINGIFIED INTO A DESIGN DOCUMENT and runs in CouchDB's sandbox, so it can require
 * nothing, close over nothing and use no syntax older engines lack — same contract as
 * `validateDocUpdateSource` in `security/validate-doc-update.js`, and the same
 * install/compare discipline applies: view identity is the md5 of the map SOURCE, so any edit to the
 * function below rebuilds the index on every group database it is installed on.
 */

/**
 * The map function, as a real function so it is callable in a test and stringifiable for the ddoc.
 *
 * One `emit` per axis the document sits on. A document commonly sits on several — a response carries
 * `createdBy`, a `location`, often `accessUserIds` — and every one of them is a way the selector
 * could have reached it, so every one is emitted.
 */
function manifestViewMapSource () {
  return function (doc) {
    if (!doc || typeof doc._id !== 'string' || doc._id.indexOf('_design/') === 0) { return }

    // ⛔ THE VALUE IS THE DOCUMENT'S FORM ID, ON EVERY ROW, AND IT IS NOT OPTIONAL.
    // The route applies the form veto as a POST-FILTER, because a veto is an EXCLUSION and a `keys`
    // list can only enumerate inclusions. To apply it the route needs each row's `form.id`, and the
    // `createdBy`, `assigned` and `collectedAt` families are form-agnostic — their keys cannot carry
    // it. Without this value the veto is unappliable on exactly the three axes the own-records branch
    // uses, and the only alternatives are fetching every body (the scan this view exists to delete)
    // or shipping vetoed ids for the proxy to drop later (about 87 percent of documents on SEF).
    // `null` for a document with no form, which is not a veto and must still be delivered.
    var formId = (doc.form && doc.form.id) || null

    // The AUTHORSHIP axis — selector clause `{createdBy: <user>}`.
    if (doc.createdBy) { emit(['createdBy', doc.createdBy], formId) }

    // The ASSIGNMENT axis — `{accessUserIds: {$elemMatch: {$eq: <user>}}}`. Roster-derived, and the
    // reason an imported student record reaches the teachers who currently teach that child.
    if (doc.accessUserIds && doc.accessUserIds.length) {
      for (var a = 0; a < doc.accessUserIds.length; a++) {
        if (doc.accessUserIds[a]) { emit(['assigned', doc.accessUserIds[a]], formId) }
      }
    }

    // The FORM axis — `{form.id: <id>}`, the clause for a pull-enabled form with no location filter.
    // It delivers EVERY document of that form to every scoped user, and it is kept for soundness even
    // though nothing reaches it today. Measured 2026-09-22 across 21 rig groups: 0 of 55 pull-enabled
    // forms carry `filterByLocation` as anything but true. The two defaults defend each other — a new
    // form is created `pull: false` (`editor/.../tangerine-forms.service.ts`), and the only screen that
    // turns `pull` on also writes `filterByLocation: true` (`group-forms-sync.component.ts`). Reaching
    // this clause needs `enabled && pull && !filterByLocation` together, which only a hand-edited
    // `forms.json` produces. Dropping the emit would save one index row per document and turn that
    // hand-edit into silent data loss, so it stays.
    if (doc.form && doc.form.id) { emit(['form', doc.form.id], formId) }

    // The ROUTING axis — `{form.id: <id>, location.<level>: <value>}`. BOTH halves are in the key,
    // because that clause is an AND and the form half is an INCLUSION: only a pull-enabled form emits
    // it, so the query can enumerate exactly which (location, form) pairs to ask for. Keying on both
    // costs no extra rows — still one per location level — and cuts the answer from "everything routed
    // here" down to "the forms this group actually pulls".
    //
    // ⛔ THE FORM ID COMES OFF THE DOCUMENT, never from configuration. Which forms are pull-enabled is
    // decided at QUERY time by `manifestKeysFor` reading the group's `forms.json`, so an admin
    // changing that setting changes the next query and nothing else. Baking the form list into this
    // function instead would put it in the map SOURCE, and view identity is the md5 of that source —
    // one toggle would rebuild the whole index, and the design document would differ per group.
    //
    // Only documents that HAVE a form are emitted: a document without one cannot match a clause that
    // names `form.id`, so a key for it could never be asked for. Issues carry their own families below.
    if (doc.location && doc.form && doc.form.id) {
      for (var level in doc.location) {
        if (doc.location[level]) { emit(['location', level, doc.location[level], doc.form.id], formId) }
      }
    }

    // The PROVENANCE axis — `{collectedAt.<level>: <value>}`, distinct from `location`: where a record
    // was COLLECTED rather than where it is routed. This is the substitute-coach opt-in.
    if (doc.collectedAt) {
      for (var clevel in doc.collectedAt) {
        if (doc.collectedAt[clevel]) { emit(['collectedAt', clevel, doc.collectedAt[clevel]], formId) }
      }
    }

    // ISSUES. Three clauses, each an AND of conditions, so each becomes one compound key rather than
    // a key per condition — an issue addressed to one device must not be reachable by the key that
    // means "everyone at this location".
    if (doc.type === 'issue') {
      if (doc.location) {
        for (var ilevel in doc.location) {
          if (!doc.location[ilevel]) { continue }
          if (doc.sendToAllDevices === true) {
            emit(['issue-all', ilevel, doc.location[ilevel]], formId)
          }
          if (doc.sendToDeviceById) {
            emit(['issue-device', ilevel, doc.location[ilevel], doc.sendToDeviceById], formId)
          }
        }
      }
      if (doc.resolveOnAppContext) { emit(['issue-context', doc.resolveOnAppContext], formId) }
    }
  }
}

/**
 * The query side: one user's resolved scope, as the list of view keys to ask for.
 *
 * This mirrors `getPullSelector` clause for clause, including its early return, because the pair is
 * what the equivalence spec compares. When a clause is added there, a key family is added here.
 *
 * @param {object} syncDetails what `resolveSyncDetails` returns
 * @param {string} appContextClient the app context, as the selector takes it
 * @returns {Array<Array>} view keys; a document is in the manifest if the view emitted any of them
 */
function manifestKeysFor (syncDetails, appContextClient) {
  const keys = []
  if (!syncDetails) { return keys }
  const userId = syncDetails.createdByUserId

  const collectedAtKeys = () => (syncDetails.collectedAtLocations || []).map(locationConfig => {
    const location = locationConfig.value.slice(-1).pop()
    return ['collectedAt', location.level, location.value]
  })
  // The assignment axis is on BOTH branches and is keyed on the profile id the server always sets.
  const assignedKeys = () => userId ? [['assigned', userId]] : []

  if (syncDetails.pullOwnRecordsOnly) {
    // `{_id}` has no key here — the own profile is added outside the view. See the header.
    if (userId && syncDetails.syncCreatedByMe !== false) { keys.push(['createdBy', userId]) }
    return keys.concat(collectedAtKeys(), assignedKeys())
  }

  const locations = syncDetails.deviceSyncLocations || []
  for (const formInfo of (syncDetails.formInfos || [])) {
    const settings = formInfo && formInfo.couchdbSyncSettings
    if (!settings || !settings.enabled || !settings.pull) { continue }
    if (formInfo.id === 'user-profile' && syncDetails.disableDeviceUserFilteringByAssignment) {
      keys.push(['form', 'user-profile'])
    } else if (locations.length > 0 && settings.filterByLocation) {
      // One key per (location, form) pair — the dynamic join. The form list is read here, per query,
      // so a `forms.json` change takes effect on the next sync with no reindex and no migration.
      for (const locationConfig of locations) {
        const location = locationConfig.value.slice(-1).pop()
        keys.push(['location', location.level, location.value, formInfo.id])
      }
    } else {
      keys.push(['form', formInfo.id])
    }
  }

  if (locations.length > 0) {
    for (const locationConfig of locations) {
      const location = locationConfig.value.slice(-1).pop()
      keys.push(['issue-all', location.level, location.value])
      keys.push(['issue-device', location.level, location.value, syncDetails.deviceId])
    }
  } else {
    keys.push(['issue-context', appContextClient])
  }

  if (syncDetails.syncCreatedByMe && userId) { keys.push(['createdBy', userId]) }
  return keys.concat(collectedAtKeys(), assignedKeys())
}

/**
 * Run the map over one document and collect what it emitted.
 *
 * CouchDB hands the map a free `emit`; Node does not have one. The global is set and restored here,
 * once, so no caller has to know that — and so there is still exactly ONE copy of the map.
 */
function emittedKeys (doc) {
  const collected = []
  const had = Object.prototype.hasOwnProperty.call(global, 'emit')
  const previous = global.emit
  global.emit = (key) => { collected.push(key) }
  try {
    manifestViewMapSource()(doc)
  } finally {
    if (had) { global.emit = previous } else { delete global.emit }
  }
  return collected
}

/**
 * Would the manifest list this document for this user? The view half of the answer only — the form
 * veto and the own-profile add are the post-filter's, in `security/pull-scope.js`.
 */
function viewEmits (doc, syncDetails, appContextClient) {
  const wanted = manifestKeysFor(syncDetails, appContextClient).map(key => JSON.stringify(key))
  return emittedKeys(doc).some(key => wanted.indexOf(JSON.stringify(key)) !== -1)
}

module.exports = { manifestViewMapSource, manifestKeysFor, emittedKeys, viewEmits }
