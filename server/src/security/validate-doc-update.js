/**
 * Server-side enforcement of the single-writer rule for import-owned documents.
 *
 * Why this exists: the ownership guard that stops a device rewriting a shared record is ONE `if` in the
 * tablet app (`client/src/app/sync/sync.service.ts:359`). Nothing on the server rejects a rogue push --
 * an older app build, a different code path, or anyone holding the sync credentials can overwrite a
 * shared student core and every device will happily replicate the damage. That makes "single writer" a
 * convention, not a guarantee.
 *
 * A `validate_doc_update` runs on the server for every write and can refuse it, which turns the
 * convention into a guarantee. There is no other `validate_doc_update` on group databases today, so
 * this is the first one -- keep it narrow and boring.
 *
 * WHAT IS PROTECTED: documents carrying `rosterOwned: true`. That is identity only -- the student core.
 * Cases are NOT protected: a teacher adding a child to their class is a legitimate device write to
 * `participants[]`. Annexes are not protected either. See docs/roster/04-FIELD-INVENTORY.md.
 *
 * SECOND RULE, ADDED LATER: provenance (`createdBy`) integrity, which applies to EVERY document, not
 * just roster-owned ones. It lives here rather than in a second design document because CouchDB runs
 * every `validate_doc_update` it finds, and two guards throwing at the same write is materially
 * harder to debug than one; this file already has the install/heal machinery and a route to run it.
 * The name `_design/roster-guard` is therefore now narrower than its contents -- renaming a live
 * design document would leave the old copy still enforcing, so the name stays and this note pays the
 * debt. See `server/src/security/provenance.js` for the identity half.
 */

const DDOC_ID = '_design/roster-guard'

/**
 * The validator, as source. Stringified into the design document, so it must be self-contained: no
 * closures, no requires, ES5 only, and it runs inside CouchDB's sandbox.
 *
 * `userCtx.roles` contains `_admin` for the server's own credentials. Replication from a device
 * authenticates as that device's sync-session user, which never holds `_admin`, so devices are
 * refused and server-side imports are allowed.
 *
 * On the improved path that sync-session user also carries `createdBy-<profileId>` (built by
 * `security/provenance.js`), which is how the provenance rule below knows who is pushing. The prefix
 * is inlined because this function is stringified into the design document and runs in CouchDB's
 * sandbox, where it cannot require anything; a spec asserts the two copies agree.
 */
function validateDocUpdateSource () {
  return function (newDoc, oldDoc, userCtx) {
    var isAdmin = false
    if (userCtx && userCtx.roles) {
      for (var i = 0; i < userCtx.roles.length; i++) {
        if (userCtx.roles[i] === '_admin') isAdmin = true
      }
    }
    if (isAdmin) return

    // Server-owned ids: read by fixed id and trusted as-is, so only the server writes them. Inlined
    // copy of security/server-owned-ids.js (this runs in CouchDB); server-owned-ids.spec.js keeps them equal.
    var SERVER_OWNED_IDS = ['module-registry', 'roster-active', 'integration-pipeline', 'roster-import-service-account']
    var SERVER_OWNED_PREFIXES = ['roster-template:', 'digest:', 'sync-stamp:']
    var docId = (newDoc && newDoc._id) || (oldDoc && oldDoc._id)
    if (typeof docId === 'string') {
      var serverOwned = SERVER_OWNED_IDS.indexOf(docId) !== -1
      for (var p = 0; p < SERVER_OWNED_PREFIXES.length; p++) {
        if (docId.indexOf(SERVER_OWNED_PREFIXES[p]) === 0) serverOwned = true
      }
      if (serverOwned) {
        throw { forbidden: 'This record is maintained by the server and cannot be written from a device.' }
      }
    }

    // A device cannot bring in a NEW profile made by another group's app. Every group's PWA shares one
    // browser origin, so a local account from another group's app could log in here and push its
    // profile. Only that is refused: other records stamped with another group are data carried over
    // from an old site or a copied group, and must still upload. The database name is the group id.
    if (!oldDoc && newDoc && newDoc.groupId && userCtx.db && newDoc.groupId !== userCtx.db &&
        newDoc.form && newDoc.form.id === 'user-profile') {
      throw {
        forbidden: 'This record belongs to another group and cannot be saved here.'
      }
    }

    // Protected fields (ADR-125 D3). Values only the server may author, on ANY document:
    //   - `registrationToken*`: minted auth material (finding 124). Planted on a profile, it minted a
    //     TRUSTED device for a code the server never issued.
    //   - `sisId`, `rosterTeacher`, `rosterStudentCore`, `rosterClass`, `rosterServiceAccount`: what the
    //     roster import matches and trusts (audit run-5 #7). Set by a device, the next import adopted the
    //     device's own document -- trusted it, made it a class teacher, gave it the students.
    // A non-admin write may not ADD or CHANGE a defined value. An unchanged relay is allowed (devices relay
    // what they hold), dropping the field is allowed (a profile save rebuilds the doc from form state), and
    // a deletion carries no fields. The server -- import, migration -- is already past the isAdmin return.
    // The next field the server owns goes on this list; nothing else needs to change.
    var PROTECTED_FIELDS = ['registrationToken', 'registrationTokenActive', 'registrationTokenReusable', 'registrationTokenRevoked',
      'sisId', 'rosterTeacher', 'rosterStudentCore', 'rosterClass', 'rosterServiceAccount', 'annexOf', 'syncTrustState']
    if (newDoc && !newDoc._deleted) {
      for (var t = 0; t < PROTECTED_FIELDS.length; t++) {
        var nv = newDoc[PROTECTED_FIELDS[t]]
        var ov = oldDoc ? oldDoc[PROTECTED_FIELDS[t]] : undefined
        if (nv !== undefined && nv !== ov) {
          throw { forbidden: 'A device cannot set ' + PROTECTED_FIELDS[t] + ': a registration token or roster field is maintained by the server.' }
        }
      }
    }

    var wasProtected = oldDoc && oldDoc.rosterOwned === true
    var isProtected = newDoc && newDoc.rosterOwned === true

    if (wasProtected) {
      // Deletion and modification are both refused. Roster records are closed, never removed.
      throw {
        forbidden:
          'This record is maintained by the roster import and cannot be changed on a device. ' +
          'Additional details belong on the student annex.'
      }
    }

    if (isProtected && !oldDoc) {
      throw {
        forbidden: 'Only the roster import may create roster-owned records.'
      }
    }

    // Provenance. Only two things are refused: claiming to be someone else on a NEW document, and
    // changing the stamp on one that already has it. An update that leaves `createdBy` untouched is
    // allowed whoever pushes it, because devices legitimately relay records created by others --
    // `getPushFilter` pushes anything inside the user's location scope, which is how a co-teacher's
    // edits and shared-class merges propagate. A blanket "createdBy must equal me" would break that.
    var me = null
    for (var r = 0; r < userCtx.roles.length; r++) {
      if (userCtx.roles[r].indexOf('createdBy-') === 0) {
        me = userCtx.roles[r].substring('createdBy-'.length)
      }
    }
    // No identity means the legacy device path, where the sync unit is the device and no single user
    // owns the session. Nothing honest to enforce, so nothing is enforced.
    if (!me) return

    // A device writes only its own user's profile (owner, 2026-11-20). A co-edit by another teacher
    // is a different record stamped with that teacher's id, never a write to someone else's profile.
    // Either side naming the profile form counts, so a delete or a form-stripping edit is caught too.
    var isProfile = (newDoc && newDoc.form && newDoc.form.id === 'user-profile') ||
      (oldDoc && oldDoc.form && oldDoc.form.id === 'user-profile')
    if (isProfile && docId !== me) {
      throw {
        forbidden: "A device cannot write another user's profile."
      }
    }

    var wasStamped = oldDoc && oldDoc.createdBy
    var nowStamped = newDoc && newDoc.createdBy

    if (wasStamped) {
      // Immutable, including clearing it: an unattributed record is re-stamped to whoever asks next
      // (the sync-session backfill), which is a slower route to the same theft.
      if (nowStamped !== oldDoc.createdBy) {
        throw {
          forbidden: 'The createdBy stamp on an existing record is immutable.'
        }
      }
      // Deletion is the one verb the rules above never mention. A tombstone that CARRIES the original
      // stamp answers "unchanged" and would otherwise be accepted, destroying the server-authoritative
      // copy of somebody else's record -- quietly, because the pull filter drops deleted rows and no
      // device is ever told. Relaying somebody's record is legitimate (see above); removing it is not.
      // A device may still delete what it created, and an unstamped record has no owner to protect.
      if (newDoc._deleted && oldDoc.createdBy !== me) {
        throw {
          forbidden: 'A record created by another user cannot be deleted from a device.'
        }
      }
      return
    }

    if (nowStamped && nowStamped !== me) {
      throw {
        forbidden: 'A record cannot be attributed to another user.'
      }
    }
  }
}

/** The design document to store. */
function buildDesignDoc () {
  return {
    _id: DDOC_ID,
    language: 'javascript',
    validate_doc_update: validateDocUpdateSource().toString()
  }
}

/**
 * Install or heal the guard on a group database.
 *
 * Three states have to work, which is the lesson from the `_design/tangy-class` fix: a NEW group gets
 * it from `groupNew`; an EXISTING group without it gets it on demand; an existing group with a STALE
 * copy gets it replaced. Idempotent, so calling it on every boot is safe.
 *
 * @returns {'created'|'updated'|'unchanged'}
 */
async function installGuard (db) {
  const wanted = buildDesignDoc()
  let existing = null
  try {
    existing = await db.get(DDOC_ID)
  } catch (error) {
    if (!error || error.status !== 404) throw error
  }

  if (!existing) {
    await db.put(wanted)
    return 'created'
  }

  if (existing.validate_doc_update === wanted.validate_doc_update) {
    return 'unchanged'
  }

  await db.put(Object.assign({}, wanted, { _rev: existing._rev }))
  return 'updated'
}

module.exports = { DDOC_ID, buildDesignDoc, installGuard, validateDocUpdateSource }
