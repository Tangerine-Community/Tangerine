/**
 * The pull selector and its local evaluator: one definition of what a device may download (and purge), shared by
 * client and server (see `docs/security/pull-scope-enforcement.md`). Pure CommonJS with a `.d.ts`; each `$or` clause only widens a pull.
 */

/**
 * The assignment axis: `accessUserIds` lists the users a record is assigned to (distinct from `createdBy` and `collectedAt`).
 * Producer-agnostic; matches zero documents where nothing populates the field. `createdByUserId` is the profile `_id`
 * (undefined on the legacy device path). Read access only, never a push axis (`get-push-selector.ts` stays on `createdBy`).
 */
function getAccessClauses (syncDetails) {
  return syncDetails.createdByUserId && syncDetails.assignedRecords !== false
    ? [ { "accessUserIds": { "$elemMatch": { "$eq": syncDetails.createdByUserId } } } ]
    : []
}

/**
 * A clause either narrows or is not emitted: `JSON.stringify` drops a key whose value is `undefined`, which would
 * silently widen "this form at this school" to "this form anywhere". It drops, never widens (an empty `$or` matches nothing).
 * The non-flat assignment clause `{accessUserIds: {$elemMatch: {$eq: id}}}` must survive (see `docMatchesFlatClause`).
 */
function isUsableClause (clause) {
  const keys = Object.keys(clause || {})
  if (keys.length === 0) { return false }
  return keys.every(key => {
    // A key built from a missing level reads `location.undefined`, which matches nothing; an empty
    // level reads `location.`. Neither is a constraint anybody wrote.
    if (key.split('.').some(segment => segment === 'undefined' || segment === '')) { return false }
    const value = clause[key]
    if (value === undefined || value === null || value === '') { return false }
    if (typeof value === 'object') {
      const eq = value.$elemMatch && value.$elemMatch.$eq
      return typeof eq === 'string' && eq.length > 0
    }
    return true
  })
}

function narrowingClausesOnly (selector) {
  return { ...selector, $or: ((selector && selector.$or) || []).filter(isUsableClause) }
}

function getPullSelector (syncDetails, appContextClient) {
  // Own-records-only pull: an empty pull scope must not emit the broad `{form.id}` clause below.
  // Pulls own records, `collectedAt` matches, assigned records and the user's own profile doc.
  if (syncDetails.pullOwnRecordsOnly) {
    // `syncCreatedByMe` gates the own-records clause here too; only an explicit `false` suppresses (an omitted field keeps the prior behaviour).
    // `{_id}` is never gated: the user's own profile carries her trust state and scope and must arrive in every posture.
    const ownRecords = syncDetails.createdByUserId && syncDetails.syncCreatedByMe !== false
    return narrowingClausesOnly({
      "$or": [
        ...(syncDetails.createdByUserId
          ? [ ...(ownRecords ? [ { "createdBy": syncDetails.createdByUserId } ] : []), { "_id": syncDetails.createdByUserId } ]
          : []),
        ...(syncDetails.collectedAtLocations && syncDetails.collectedAtLocations.length > 0
          ? syncDetails.collectedAtLocations.map(locationConfig => {
              const location = locationConfig.value.slice(-1).pop()
              return { [`collectedAt.${location.level}`]: location.value }
            })
          : []),
        ...getAccessClauses(syncDetails)
      ]
    })
  }
  const pullSelector = {
    "$or": [
      ...syncDetails.formInfos.reduce(($or, formInfo) => {
        if (formInfo.couchdbSyncSettings && formInfo.couchdbSyncSettings.enabled && formInfo.couchdbSyncSettings.pull) {
          // Legacy client-side setting, do not build on it: `disableDeviceUserFilteringByAssignment` is filled by the
          // tablet only (the server never sets it), so enabling it would make tablets ask for profiles the server refuses.
          // Under Improved the `{_id: createdByUserId}` clause below delivers a user her own profile in every posture.
          if (formInfo.id === 'user-profile' && syncDetails.disableDeviceUserFilteringByAssignment) {
            // Replicate all user profiles regardless of location.
            $or = [
              ...$or,
              {
                'form.id': 'user-profile'
              }
            ]
          } else {
            $or = [
              ...$or,
              ...syncDetails.deviceSyncLocations.length > 0 && formInfo.couchdbSyncSettings.filterByLocation
                ? syncDetails.deviceSyncLocations.map(locationConfig => {
                  // Get last value, that's the focused sync point.
                  let location = locationConfig.value.slice(-1).pop()
                  return {
                    "form.id": formInfo.id,
                    [`location.${location.level}`]: location.value
                  }
                })
                : [
                  {
                    "form.id": formInfo.id
                  }
                ]
            ]
          }
        }
        return $or
      }, []),
      ...syncDetails.deviceSyncLocations.length > 0
        ? syncDetails.deviceSyncLocations.reduce((filters, locationConfig) => {
          // Get last value, that's the focused sync point.
          let location = locationConfig.value.slice(-1).pop()
          return [
            ...filters,
            {
              "type": "issue",
              [`location.${location.level}`]: location.value,
              "sendToAllDevices": true
            },
            {
              "type": "issue",
              [`location.${location.level}`]: location.value,
              "sendToDeviceById": syncDetails.deviceId
            }
          ]
        }, [])
        : [
          {
            "resolveOnAppContext": appContextClient,
            "type": "issue"
          }
        ],
      // Improved SP1 (foundation step 4) — own-record recovery axis. When the admin leaves
      // "records created by me" ON, ALSO pull every record this user created, any location, so a
      // trusted user recovers their own data on a fresh device even outside their assigned scope.
      ...(syncDetails.syncCreatedByMe && syncDetails.createdByUserId
        ? [ { "createdBy": syncDetails.createdByUserId } ]
        : []),
      // A user's own profile, ungated (the same clause as the `pullOwnRecordsOnly` branch): one document by `_id`,
      // never a colleague's, and deliberately not gated on `syncCreatedByMe` so server-side edits to it keep arriving.
      // Pull-enabling `user-profile` in forms.json is not a substitute: it delivers every profile at the school.
      ...(syncDetails.createdByUserId
        ? [ { "_id": syncDetails.createdByUserId } ]
        : []),
      // Improved SP1 (foundation step 4) — "collected here" admin opt-in (substitute-coach). For
      // each flagged location, pull records whose PROVENANCE (`collectedAt`) is that location,
      // distinct from the routing key `doc.location`.
      ...(syncDetails.collectedAtLocations && syncDetails.collectedAtLocations.length > 0
        ? syncDetails.collectedAtLocations.map(locationConfig => {
            const location = locationConfig.value.slice(-1).pop()
            return { [`collectedAt.${location.level}`]: location.value }
          })
        : []),
      ...getAccessClauses(syncDetails)
    ]
  }
  return narrowingClausesOnly(pullSelector)
}

/**
 * Minimal local evaluator for the clauses getPullSelector emits: flat `dotted.path === value` equalities
 * plus the non-flat `{$elemMatch: {$eq: v}}` assignment clause (without it the purge pass would tombstone
 * every record held by assignment). Any future non-flat clause carries the same obligation.
 */
function docMatchesFlatClause (doc, clause) {
  if (!clause || typeof clause !== 'object') { return false }
  return Object.keys(clause).every(path => {
    let value = doc
    for (const segment of path.split('.')) {
      if (value === null || typeof value !== 'object') { return false }
      value = value[segment]
    }
    const expected = clause[path]
    if (expected && typeof expected === 'object' && expected['$elemMatch']) {
      // Mango semantics: at least one element of the array satisfies the sub-condition. The only
      // sub-condition the selector emits is `$eq`.
      const wanted = expected['$elemMatch']['$eq']
      return Array.isArray(value) && value.some(entry => entry === wanted)
    }
    return value === expected
  })
}

module.exports = { getAccessClauses, getPullSelector, docMatchesFlatClause }
