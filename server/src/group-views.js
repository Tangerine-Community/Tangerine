const emit = _ => { }

module.exports = {}

module.exports.docCountByLocationId = {
  map: function(doc) {
    if (doc.location) {
      Object.getOwnPropertyNames(doc.location).forEach(function(locationLevel) {
        // Emit location's ID and add one.
        emit(doc.location[locationLevel], 1)
      })
    }
  },
  reduce: '_sum'
}

module.exports.responsesByFormId = function(doc) {
  if (doc.form && doc.form.id) {
    return emit(doc.form.id, true)
  }
} 

// The profile set, WITH the document as the row value.
//
// `responsesByFormId` emits `true`, so every consumer that needs a field off the profile has to ask
// for `include_docs`, and CouchDB then fetches each document individually through the clustered
// layer. Measured on production 2026-09-20 over ~531 profiles: 0.24s for the keys, 30.6s for the
// same query with `include_docs`. Carrying the doc as the value reads it straight off the view
// btree instead -- 500 full docs in 0.53s. `responsesByMonthAndFormId` below already does this.
//
// Keyed by `_id` so a single profile is also a direct lookup.
module.exports.userProfiles = function(doc) {
  if (doc.form && doc.form.id === 'user-profile') {
    return emit(doc._id, doc)
  }
}

// A profile keyed by the PAIR [input name, input value], with the document as the row value.
//
// Door C matches a typed code against whichever profile field the group configured in
// `registrationClaimField`. Because that field is per-group, no view can key on "the configured
// field" -- so this keys on the pair instead, and the group's choice is applied at QUERY time
// (`key: [claimField, code]`). The map needs no group config at all.
//
// Before this, every claim read the whole profile set and filtered it in Node: 1.4MB parsed per
// attempt on the rig, ~20 claims a second for the entire endpoint. That was the last read
// proportional to the roster on an authentication path.
//
// FIRST INPUT WITH A NAME WINS, and it wins even when its value is blank. That is not a
// simplification -- `profileFieldValue` in device-credential-issue.js is `inputs.find(...)`, so a
// later duplicate is invisible to the live matcher. A map that emitted both would make the second
// copy claimable, which is an admission the old path never granted.
//
// Blank, null and object values emit nothing, by decision: a code that would only have matched one
// of those now reads as `invalid`. Narrowing can only refuse, never admit.
//
// `seen` is an ARRAY, not an object. `seen[name]` would be truthy for `constructor`, `toString` and
// every other Object.prototype member before anything had been seen, silently dropping a field with
// one of those names.
module.exports.profileByFieldValue = function(doc) {
  if (doc.form && doc.form.id === 'user-profile') {
    var seen = []
    var items = doc.items || []
    for (var i = 0; i < items.length; i++) {
      var inputs = items[i].inputs || []
      for (var j = 0; j < inputs.length; j++) {
        var input = inputs[j]
        if (!input || !input.name) { continue }
        if (seen.indexOf(input.name) !== -1) { continue }
        seen.push(input.name)
        if (input.value === null || input.value === undefined) { continue }
        if (typeof input.value === 'object') { continue }
        var value = String(input.value).trim()
        if (!value) { continue }
        emit([input.name, value], doc)
      }
    }
  }
}

// A profile keyed by the LEGACY registration token it still carries.
//
// Personal QR tokens live on the server-only `user-trust:` doc now, and `userTrustByToken` resolves
// those by key. But a token minted before that store existed is still a plain field on the profile,
// and `resolveTokenOwner` falls back to finding it -- which meant reading EVERY profile on every
// typed code, because a claim-by-field code is tried as a token before it is tried as a field value.
// Keying Door C without keying this one would have left the full read exactly where it was.
//
// Emits only profiles that actually carry a token, so the index stays near-empty in a migrated group
// and costs one scan to build.
module.exports.profileByRegistrationToken = function(doc) {
  if (doc.form && doc.form.id === 'user-profile') {
    if (doc.registrationToken === null || doc.registrationToken === undefined) { return }
    var token = String(doc.registrationToken).trim()
    if (token) {
      emit(token, doc)
    }
  }
}

module.exports.responsesByStartUnixTime = function(doc) {
  if (doc.collection === "TangyFormResponse") {
    return emit(doc.startUnixtime, true)
  }
}

module.exports.responsesByMonthAndFormId = function(doc) {
  if (doc.form && doc.form.id) {
      const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
          const startUnixtime = new Date(doc.startUnixtime);
          const key = doc.form.id + '_' + startUnixtime.getFullYear() + '_' + MONTHS[startUnixtime.getMonth()];
    return emit(key, doc)
  }
}

// THE MAP IS UNCHANGED. Only the reduce is new, so every existing consumer that passes
// `reduce: false` keeps the rows it always got.
//
// Counting a teacher's records used to mean pulling every one of her rows and taking `.length`, once
// per teacher: 936ms for 200 profiles on the rig, growing with both the roster and how much work each
// teacher has done. `_count` makes the index do it, and one `group: true` read answers for everybody.
//
// Adding this rebuilds the index across every response in the group, and any consumer that does
// NOT pass `reduce: false` starts receiving a number where it expected documents. All three were
// checked before this shipped; see device-record-count-reduce.spec.js.
module.exports.responsesByUserProfileId = {
  map: function(doc) {
    if (doc.collection === "TangyFormResponse") {
      if (doc.form && doc.form.id === 'user-profile') {
        return emit(doc._id.trim(), true)
      }
      // The creator; a record not yet stamped with one falls back to its `userProfileId` input.
      if (typeof doc.createdBy === 'string' && doc.createdBy.trim()) {
        return emit(doc.createdBy.trim(), true)
      }
      var inputs = doc.items.reduce(function(acc, item) { return acc.concat(item.inputs)}, [])
      var userProfileInput = null
      inputs.forEach(function(input) {
        if (input.name === 'userProfileId') {
          userProfileInput = input
        }
      })
      if (userProfileInput) {
        emit(userProfileInput.value.trim(), true)
      }
    }
  },
  reduce: '_count'
}

// The records a `createdBy` backfill still has work to do on, keyed by the teacher they belong to.
//
// `responsesByUserProfileId` above answers "all of this teacher's records", which is a different
// question and a far more expensive one: the backfill in
// `modules/sync/services/sync-session/sync-session-v2.service.ts` runs on EVERY sync session start,
// and reading all of them cost 3,702ms and 3.1MB for a 2,006-record teacher on the rig — to find 35
// stampable documents, and to find none at all once she was fully stamped.
//
// ⚠️ A `limit` on the other view is NOT the same thing and does not work: it emits stamped and
// unstamped rows alike, so a limited read returns the first N of everything and a teacher whose
// first 500 records are already stamped would stamp nothing and never converge. This view emits
// ONLY unstamped records, so a limited read is always work that remains — and stamping one removes
// it from the index, so the index empties as the backlog clears.
//
// The predicate mirrors the backfill's own `stampable` check exactly. `doc.items` is guarded
// because a response without items would otherwise throw inside the indexer and stall the view.
module.exports.unstampedResponsesByUserProfileId = function(doc) {
  if (doc.collection === "TangyFormResponse" && !doc.createdBy) {
    if (doc.form && doc.form.id === 'user-profile') { return }
    if (!doc.items) { return }
    var inputs = doc.items.reduce(function(acc, item) { return acc.concat(item.inputs) }, [])
    var userProfileInput = null
    inputs.forEach(function(input) {
      if (input && input.name === 'userProfileId') {
        userProfileInput = input
      }
    })
    if (userProfileInput && userProfileInput.value) {
      emit(userProfileInput.value.trim(), true)
    }
  }
}

module.exports.unpaid = function(doc) {
  if (doc.collection === "TangyFormResponse" && !doc.paid) {
    emit(true, true)
  }
}

// T_USER_SHORT_CODE_LENGTH will get replaced when called by insert-group-view.js and default to 6 if not set.
module.exports.responsesByUserProfileShortCode = {
  map: function (doc) {
    const userShortCodeLength = T_USER_SHORT_CODE_LENGTH || 6
    if (doc.form && doc.form.id === 'user-profile') {
      const userProfileId = doc._id.trim()
      if (userProfileId.length < userShortCodeLength) {
        return emit(userProfileId, 1)
      } else {
        return emit(userProfileId.substr(userProfileId.length - userShortCodeLength, userProfileId.length), 1)
      }
    }
    var inputs = doc.items.reduce(function(acc, item) { return acc.concat(item.inputs)}, [])
    var userProfileInput = null
    inputs.forEach(function(input) {
      if (input.name === 'userProfileId') {
        userProfileInput = input
      }
    })
    if (userProfileInput) {
      const userProfileInputValue = userProfileInput.value.trim()
      if (userProfileInputValue.length < userShortCodeLength) {
        emit(userProfileInputValue, 1)
      } else {
        emit(userProfileInputValue.substr(userProfileInputValue.length-userShortCodeLength, userProfileInputValue.length), 1)
      }
    }
  },
  reduce: '_count'
}

// T_USER_SHORT_CODE_LENGTH will get replaced when called by insert-group-view.js and default to 6 if not set.
module.exports.userProfileByUserProfileShortCode = function (doc) {
  const userShortCodeLength = T_USER_SHORT_CODE_LENGTH || 6
  if (doc.collection === "TangyFormResponse" && doc.form && doc.form.id === 'user-profile') {
    const userProfileId = doc._id.trim()
    if (userProfileId.length < userShortCodeLength) {
      return emit(userProfileId, true)
    } else {
      return emit(userProfileId.substr(userProfileId.length - userShortCodeLength, userProfileId.length), true);
    }
  }
}

module.exports.groupIssues = function(doc) {
  if (doc.collection === "TangyFormResponse" && doc.type === "issue") {
    var lastFilledOutNode;
    if (doc.location) {
      for (var property in doc.location) {
        if (doc.location.hasOwnProperty(property)) {
          if (doc.location[property]) {
            lastFilledOutNode = doc.location[property]
          }
        }
      }
    }
    if (doc.events && doc.events[0] && doc.events[0].data && doc.events[0].data.conflict) {
      emit([doc.status,"conflict",lastFilledOutNode, doc.tangerineModifiedOn])
    } else {
      emit([doc.status,"issue",lastFilledOutNode, doc.tangerineModifiedOn])
    }
  }
}

module.exports.issuesByCaseId = function(doc) {
  if (doc.collection === "TangyFormResponse" && doc.type === "issue") {
    emit(doc.caseId, true)
  }
}

module.exports.issuesByFormResponseId = function(doc) {
  if (doc.collection === "TangyFormResponse" && doc.type === "issue") {
    emit(doc.formResponseId, true)
  }
}

module.exports.groupConflicts = function(doc) {
  if (doc.collection === "TangyFormResponse" && doc.type === "issue") {
    if (doc.events && doc.events[0] && doc.events[0].data && doc.events[0].data.conflict) {
      emit([doc.caseId])
    }
  }
}

module.exports.syncConflicts = function(doc) {
  if (doc._conflicts) {
    emit(true)
  }
}

module.exports.conflicts = function(doc) {
  if (doc._conflicts) {
    emit(doc._id, doc._conflicts.length)
  }
}

module.exports.cases = function(doc) {
  if (doc.type === 'case') {
    emit(doc._id, true)
  }
}

module.exports.caseEvents = function(doc) {
  if (doc.type === 'case') {
    if (doc.events && doc.events.length > 0) {
      doc.events.forEach(function (caseEvent) {
        emit(caseEvent.id, true)
      })
    }
  }
}

module.exports.eventForms = function(doc) {
  if (doc.type === 'case') {
    if (doc.events && doc.events.length > 0) {
      doc.events.forEach(function (caseEvent) {
        if (caseEvent.eventForms && caseEvent.eventForms.length > 0) {
          caseEvent.eventForms.forEach(function(eventForm) {
            emit(eventForm.id, true)
          })
        }
      })
    }
  }
}
module.exports.participants = function(doc) {
  if (doc.type === 'case') {
    if (doc.participants && doc.participants.length > 0) {
      doc.participants.forEach(function (participant) {
        emit(participant.id, true)
      })
    }
  }
}

// Is this still useful?
module.exports.issuesOfTypeConflictByConflictingDocTypeAndConflictingDocId = function (doc) {
  if (doc.events && doc.events[0] && doc.events[0].data && doc.events[0].data.conflict && doc.events[0].data.conflict.diffInfo) {
    emit([doc.events[0].data.conflict.diffInfo.a.type, doc.events[0].data.conflict.diffInfo.a._id], true)
  }
}

// I think this is the useful one.
module.exports.issuesOfTypeConflictByConflictingDocId = {
  map: function (doc) {
    if (doc.events && doc.events[0] && doc.events[0].data && doc.events[0].data.conflict && doc.events[0].data.conflict.diffInfo) {
      emit(doc.events[0].data.conflict.diffInfo.a._id, doc._id)
    }
  },
  reduce: '_count'
} 

module.exports.listDevices =  {
  database: 'devices',
  map: function (doc) {
    var replicationStatus
    if (doc.replicationStatuses && doc.replicationStatuses.length > 0) {
      replicationStatus = doc.replicationStatuses[doc.replicationStatuses.length - 1]
    }
    var status = {
      _id: doc._id,
      token: doc.token,
      claimed:doc.claimed,
      description: doc.description,
      registeredOn: doc.registeredOn,
      syncedOn: doc.syncedOn,
      updatedOn: doc.updatedOn,
      assignedLocation: doc.assignedLocation,
      syncLocations: doc.syncLocations,
      replicationStatus: replicationStatus
    }
    emit(doc._id, status);
  }
}

module.exports.byConflictDocId =  {
  database: 'conflict-revs',
  map: function(doc) {
    emit(doc.conflictDocId, doc.conflictRev);
  }.toString(),
  reduce: '_count'
}

// Resolve a registration token to the user it was minted for, in ONE keyed lookup.
//
// `resolveTokenOwner` used to read the whole `{groupId}-devices` database and loop looking for a
// match, on EVERY claim -- a typed code is tried as a minted token before it is tried as a claim
// field, so the scan ran even for sites whose codes are staff numbers. A request about one person
// that reads every person.
//
// The token is the KEY and the trust document is the VALUE, so a hit costs no second fetch. Only
// documents that actually carry a token are emitted, which keeps this index to the users who have
// been issued one rather than to every user in the group.
module.exports.userTrustByToken = {
  database: 'devices',
  map: function (doc) {
    if (doc.type === 'user-trust' && doc.registrationToken) {
      var token = String(doc.registrationToken).trim()
      if (token) { emit(token, doc) }
    }
  }
}

// The initial-sync MANIFEST index. ADR-001 action item 4.
//
// The map is NOT written here. It lives in `shared/sync/manifest-view-map.js`, which is also what
// `manifest-equivalence.spec.js` runs against the pull selector document by document. Keeping one
// copy is the whole point: the equivalence proof is only worth something if the function it proves
// is the same function CouchDB is handed, and the cheapest way to guarantee that is for there to be
// nothing to keep in step. `manifest-view-install.spec.js` pins the identity, because the drift it
// would otherwise catch costs a full reindex of every group database to repair.
//
// Exported as a bare function, so `insert-group-views.js` writes it map-only. No reduce: a `_count`
// here would count rows BEFORE the route applies the form veto, so its number would contradict what
// the device is actually sent -- and adding a reduce afterwards rebuilds the index.
module.exports.syncManifest = require('../../shared/sync/manifest-view-map.js').manifestViewMapSource()

// Roster counts for the device/user monitoring export, counted by the index rather than by reading
// documents: `responsesByUserProfileId` cannot answer this, because a roster assignment carries no
// `userProfileId` input and a participant's link to its assignment is a form input, not a field.
//
// Active only. Inactive is `archive` OR `archived` set to true -- both are written together and an
// active record carries neither, so the test is "neither is true" and never `=== false`. A `closed`
// assignment is excluded too: a period close ends the term without archiving, and a closed class
// already stops delivering access (access-user-ids/reconcile.js:91).
//
// The value is the assignment id, so a caller joins the two views with a bounded `keys` read instead
// of scanning either database.
module.exports.rosterClassesByTeacher = {
  map: function (doc) {
    if (doc.rosterClass !== true) { return }
    if (doc.archive === true || doc.archived === true) { return }
    if (doc.closed === true) { return }
    var teachers = doc.teacherProfileIds
    if (!teachers || !teachers.length) { return }
    for (var i = 0; i < teachers.length; i++) {
      if (teachers[i]) { emit(teachers[i], doc._id) }
    }
  },
  reduce: '_count'
}

// Participants per assignment. A core declares its assignment through the `classId` form input,
// which may hold one id or several, so a participant in two assignments is counted under each.
module.exports.rosterParticipantsByClass = {
  map: function (doc) {
    if (doc.rosterStudentCore !== true) { return }
    if (doc.archive === true || doc.archived === true) { return }
    var items = doc.items || []
    var declared = null
    for (var i = 0; i < items.length; i++) {
      var inputs = items[i].inputs || []
      for (var j = 0; j < inputs.length; j++) {
        if (inputs[j].name === 'classId') { declared = inputs[j].value }
      }
    }
    if (!declared) { return }
    var ids = Object.prototype.toString.call(declared) === '[object Array]' ? declared : [declared]
    for (var k = 0; k < ids.length; k++) {
      if (ids[k]) { emit(String(ids[k]).trim(), 1) }
    }
  },
  reduce: '_count'
}
