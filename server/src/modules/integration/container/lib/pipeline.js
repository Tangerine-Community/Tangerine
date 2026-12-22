/**
 * The wedge worker's actual work: pre-flight, then `resolve -> fold -> deliver` for one change.
 *
 * Every dependency is injected -- the source client, the destination client, the clock, the sleep, the
 * dead-letter writer. That is not ceremony: the thing worth proving here is ordering (ack AFTER the
 * durable write, never before), fail-closed pre-flight, and idempotency under replay, and none of
 * those should need a CouchDB to prove. `action.js` is the only file that constructs a real client.
 *
 * Error vocabulary borrowed from Kafka Connect, which is the one thing this design takes from it:
 *   - an INVALID MESSAGE (a source doc we can never process: an unsafe id, a node that is not on the
 *     destination's list) is recorded to a dead letter and SKIPPED. Retrying it is pointless and one
 *     poison document must never stall the pipeline forever. ⛔ A row with NO LOCATION is NOT one of
 *     these: it is real data that cannot be attributed, so it goes to the per-level `no-location`
 *     bucket instead. Dead-lettering it reported a failure where the truth was a gap in the data.
 *   - a FAILED DELIVERY (the destination is unreachable) is RETRIED until the retry timeout, and only
 *     then dead-lettered. Collapsing these two is how transient outages silently discard data.
 *
 * Dead letters are FILES, not `_local` docs: those do not replicate and nothing in this repo reads
 * them. Files need no database and no extra credential, are greppable at 3am, and replay is a for
 * loop. They are replayable BY DOCUMENT ID, not by sequence -- re-reading gets the document's current
 * state, which is what a replay wants anyway.
 */

const {
  DigestRefusal,
  canonicalKey,
  digestDocId,
  emptyDigest,
  fold,
  unfold,
  prune,
  compact,
  rollup,
  unionContributions,
  NO_LOCATION_NODE_ID,
  assertUnderMaxBytes,
  fingerprint,
  resolve: resolveContributions
} = require('../../../../../../shared/integration/digest.js')
// The install owns the marker's id; a second copy of it here would be a second answer.
const { MARKER_DOC_ID } = require('../../services/install.js')

const DIGEST_ID_PREFIX = 'digest:'

// The output kinds this worker implements. A second kind -- a pipeline that alters an input on
// another form rather than folding a digest -- is designed but NOT built; `preflight` refuses it.
const OUTPUT_KINDS = ['digest']

// A settled slot keeps its total and loses the rows that produced it. Four weeks, because a source
// row older than that is assumed final -- and a later one REFUSES and dead-letters rather than being
// added to a stored total it cannot deduplicate against. Overridable per pipeline via `compact`.
const DEFAULT_COMPACT_AFTER_WEEKS = 4
// The only bound on a `current:` slot, which neither prunes nor ages out.
const DEFAULT_COMPACT_MAX_SOURCES = 200

/**
 * Startup pre-flight. Refuse to run rather than accumulate digests nobody will ever sync.
 *
 * Each of these has a silent failure mode, which is the whole reason the worker refuses instead of
 * warning: a typo'd destination gives a plausible database with no `groups` document, no views and no
 * guard; a LEGACY destination means a coach tablet offers the digest back, the guard refuses it, and a
 * per-document `forbidden` inside a 2xx `_bulk_docs` fails the whole push and retries every five
 * seconds forever -- taking that coach's own unsynced visits with it; and a level that is not on the
 * destination's list produces a digest that matches no coach's pull clause at all.
 *
 * Returns rather than throws, so the caller can print every failure at once instead of one per
 * restart.
 *
 * @returns {{ok: boolean, failures: Array<{check: string, detail: *}>}}
 */
function preflight ({ groupMeta, marker, pipeline, paidAllowance, sourceGroupId }) {
  const failures = []
  const warnings = []
  const fail = (check, detail) => failures.push({ check, detail })
  const warn = (check, detail) => warnings.push({ check, detail })

  // ⛔ THE AUTHORING ROUTE'S DUAL-GROUP CHECK WAS BOUND TO A LABEL, NOT TO THE DATA.
  //
  // `routes.js` gates a pipeline write on `can_access_data` for the `source.groupId` in the body --
  // and until this check existed, nothing downstream ever read that field. Which database this
  // worker reads is fixed by one container env var, so a caller could name a group they legitimately
  // hold, pass the gate, and have the worker fold a DIFFERENT group's documents into their
  // destination. An exemption is a claim about another control; this is the control it claimed.
  //
  // It belongs HERE for the same reason `unsupported-output-kind` below does: the route is not the
  // only way a definition reaches the definitions database -- anyone holding the admin credential
  // this worker itself uses can write one straight into CouchDB.
  //
  // Both sides fail CLOSED. A pipeline naming no source cannot be shown to belong to this feed, and
  // a worker that cannot name its own feed cannot vouch for any pipeline at all. "Nothing to
  // compare" must never read as "the comparison passed", and a comparison of two absent values must
  // never be what admits a caller.
  const declaredSource = (pipeline.source || {}).groupId
  if (!sourceGroupId) {
    fail('source-group-unknown', 'the worker could not read its own source database name')
  } else if (declaredSource !== sourceGroupId) {
    fail('pipeline-source-not-subscribed', { declared: declaredSource, subscribed: sourceGroupId })
  }

  // `skip_setup` has no equivalent here on purpose: this worker speaks plain HTTP to CouchDB and
  // never auto-creates a database, so a typo'd name is a 404 rather than a new empty database. The
  // check below is what turns that 404 into a refusal with a name.
  if (!groupMeta) fail('destination-group-missing', pipeline.destination && pipeline.destination.groupId)
  if (groupMeta && !(groupMeta.config && groupMeta.config.improvedSync)) {
    fail('destination-not-on-improved-sync', pipeline.destination && pipeline.destination.groupId)
  }

  const levels = (marker && marker.locations && marker.locations.levels) || null
  if (!levels || levels.length === 0) {
    fail('destination-has-no-location-snapshot', 'enable the integration module on the destination group')
  } else {
    for (const level of (pipeline.correlate || {}).levels || []) {
      if (!levels.includes(level)) fail('level-not-on-destination-list', level)
    }
    // ⛔ A WARNING, NOT A REFUSAL -- it was a refusal until 2026-10-19 and that was wrong.
    //
    // Two destination lists disagree legitimately. The coach list carries a `Teacher` level BELOW
    // this pipeline's School grain, because a coach picks a teacher where a teacher app has no such
    // location at all; and it may list schools the teacher app does not cover. Refusing on the
    // vocabulary stopped the whole pipeline on a configuration that delivers perfectly well.
    //
    // The control that actually protects delivery is per-contribution and data-driven:
    // `node-not-on-destination-location-list` compares the ids the data PRODUCED against the
    // destination's own list and dead-letters the undeliverable ones, loudly and individually.
    // Comparing two level vocabularies at startup was a cruder proxy for the same risk.
    //
    // Still worth saying out loud, because two lists that drift apart by accident is a real
    // operational problem -- it just is not grounds to stop folding.
    const declared = pipeline.locationLevels || []
    if (declared.length && JSON.stringify(declared) !== JSON.stringify(levels)) {
      warn('location-levels-disagree-with-destination', { declared, destination: levels })
    }
  }

  // The output kind, checked HERE and not only in the authoring route, because the route is not the
  // only way a definition reaches this database: a definition can be written straight into CouchDB by
  // anyone holding the admin credential this worker itself uses. A kind this worker does not implement
  // must REFUSE, never be silently folded as a digest -- there is no error and no log line in that
  // failure, just the wrong pipeline running.
  const outputKind = (pipeline.output || {}).kind
  if (outputKind !== undefined && !OUTPUT_KINDS.includes(outputKind)) {
    fail('unsupported-output-kind', outputKind)
  }

  if (paidAllowance !== undefined && paidAllowance !== 'unlimited') {
    // A metered install would bill every digest revision the worker writes.
    fail('paid-allowance-not-unlimited', paidAllowance)
  }

  return { ok: failures.length === 0, failures, warnings }
}

/**
 * The source-database identity guard.
 *
 * A source restored from backup has a LOWER `update_seq` than the stored checkpoint, which leaves the
 * checkpoint in the future and the pipeline silently processing nothing, forever. CouchDB's
 * `instance_start_time` (plus the database uuid where the server offers one) changes across that
 * restore, so persisting it beside the checkpoint and comparing turns a silent stall into a reset.
 *
 * @returns {{action: 'ok'|'adopt'|'reset', identity: string}}
 */
function checkSourceIdentity (storedIdentity, info) {
  const identity = `${(info && info.uuid) || ''}:${(info && info.instance_start_time) || ''}`
  if (!storedIdentity) return { action: 'adopt', identity }
  if (storedIdentity === identity) return { action: 'ok', identity }
  return { action: 'reset', identity }
}

/**
 * Writes to one destination document are serialized.
 *
 * Several subscribers (one container per source database) and several changes in a batch can target
 * the same digest. One queue per digest makes multi-source ordering a non-issue by construction, rather
 * than a 409 storm that the retry loop would eventually paper over at ten times the cost. The queue is
 * the shared one (`shared/util/serialise.js`): it has a deadline, so a digest write that never
 * answers dead-letters the changes behind it (replayable) instead of holding them forever.
 */
const { createSerializer } = require('../../../../../../shared/util/serialise.js')

/** The document id prefix for a dead letter in the server-only `<groupId>-integration` database. */
const DEAD_LETTER_PREFIX = 'dead:'

/**
 * Dead letters, as a FILE and as a DOCUMENT. `writeFile(path, contents)` is injected so a spec needs
 * no disk; `putDoc(doc)` is optional and injected the same way.
 *
 * ⛔ WHY BOTH. The file is the record of record: it holds the whole change body, it lives beside the
 * worker, and it still exists when CouchDB is the thing that is broken. But it lives in THIS
 * container, D4 deliberately refuses to mount it back into Tangerine, and so the only thing the
 * screen could ever show was a count -- and "23 dead letters" with no way to see WHICH documents is
 * not a review screen.
 *
 * The document goes in the server-only `<groupId>-integration` database: the worker already holds
 * admin on it, the status route already reads it, it is `_admin` only and never replicates to a
 * device. ⛔ NOT the group database -- the worker SUBSCRIBES to that on this pilot, so a dead letter
 * written there would re-enter the feed it is reading.
 *
 * ⛔ THE DOCUMENT CARRIES NO SOURCE BODY. Reading is destination-only by design, so a caller with
 * `can_read_integration` on the destination may hold no access at all to the SOURCE group. Putting a
 * source document's contents in a database they can read would disclose exactly the data the
 * dual-group check exists to gate. Id, reason and detail only; the body stays in the file.
 */
function createDeadLetters ({ dir, writeFile, putDoc = null, now = () => new Date().toISOString() }) {
  let count = 0
  let last = null
  return {
    get count () { return count },
    // The most recent reason, for the heartbeat: "23 dead letters" without "why" is not actionable.
    get last () { return last },
    async record (reason, { change, pipelineId, detail }) {
      count += 1
      last = reason
      const docId = (change && (change.id || (change.doc && change.doc._id))) || 'unknown'
      // The file name carries the document id because replay is BY DOCUMENT ID; the timestamp only
      // keeps two failures of the same document from overwriting each other.
      // NOT canonicalKey: that refuses a colon, and most Tangerine ids carry one, so every dead
      // letter landed on the same "unsafe-id" file name -- which defeats replay-by-document-id and
      // makes two failures indistinguishable. Substitution keeps the id readable; no character that
      // survives can traverse a path.
      const safe = String(docId).replace(/[^A-Za-z0-9._-]/g, '_').slice(0, 80)
      const at = now()
      await writeFile(
        `${dir}/${at.replace(/[:.]/g, '-')}-${safe}.json`,
        JSON.stringify({ at, reason, pipelineId, docId, detail, change }, null, 2)
      )

      // Never throws. Same rule the heartbeat follows: this change has already been decided
      // unprocessable, and letting the review copy fail it would make the worker re-read it forever.
      // The timestamp leads the id so `_all_docs` descending IS newest-first with no view.
      if (putDoc) {
        await Promise.resolve()
          .then(() => putDoc({
            _id: `${DEAD_LETTER_PREFIX}${at}:${safe}`,
            type: 'integration-dead-letter',
            at,
            reason,
            pipelineId,
            docId,
            detail
          }))
          .catch(() => {})
      }

      return { reason, docId }
    }
  }
}

/** Retry a delivery until the timeout, then give up so the caller can dead-letter it. */
async function withRetry (fn, { retryTimeoutMs = 0, sleep = () => Promise.resolve(), now = Date.now } = {}) {
  const deadline = now() + retryTimeoutMs
  let attempt = 0
  for (;;) {
    try {
      return await fn()
    } catch (error) {
      // An invalid message is never retried: nothing about waiting makes a document with no location
      // acquire one.
      if (error instanceof DigestRefusal) throw error
      if (now() >= deadline) throw error
      attempt += 1
      await sleep(Math.min(1000 * 2 ** (attempt - 1), 30000))
    }
  }
}

/**
 * Read one digest together with every conflicting branch, unioned.
 *
 * `get()` returns the WINNING revision of an already-conflicted document. A losing branch then holds
 * contributions that would never appear in a rollup again -- silently, which is the worst kind. The
 * union is deterministic because contributions are slot-keyed, so this is a fold, not a policy
 * decision. Same "merge by subtask" ruling already used for shared classes.
 */
async function readDigest (destination, docId) {
  let base
  try {
    base = await destination.get(docId, { conflicts: true })
  } catch (error) {
    if (error && error.status === 404) return { doc: null, losingRevs: [] }
    throw error
  }
  const losingRevs = base._conflicts || []
  if (losingRevs.length === 0) return { doc: base, losingRevs: [] }
  const branches = [base]
  for (const rev of losingRevs) {
    branches.push(await destination.get(docId, { rev }))
  }
  return { doc: { ...base, contributions: unionContributions(branches) }, losingRevs }
}

/**
 * The DELIVERED projection: everything the pull axis and the coach need, and nothing else.
 *
 * ⛔ `contributions` is deliberately absent, and that absence is the whole feature. Measured on the
 * rig 2026-09-16, `digest:School:12210517` was 158 769 bytes of which 153 718 were contributions and
 * 4 658 were the rollup -- and PouchDB replicates WHOLE DOCUMENTS, so every source row re-sent all of
 * it to every coach tablet. An allow-list, never a delete of known-bad keys: a future field added to
 * the master must not reach a device because nobody remembered to strip it.
 *
 * ⛔ NO classId, ever. Its absence is what keeps `isStampable` off the digest -- that predicate ends
 * in `!!classIdOf(doc)`. Pinned by is-stampable.spec.js.
 */
function deliveredDigest (master) {
  return {
    _id: master._id,
    collection: master.collection,
    form: master.form,
    type: master.type,
    schemaVersion: master.schemaVersion,
    level: master.level,
    location: master.location,
    rosterOwned: master.rosterOwned,
    createdBy: master.createdBy,
    rollup: master.rollup
  }
}

/**
 * Which digests hold which source rows. ONE RANGED READ, held for the life of one batch.
 *
 * ⛔ WHY THIS EXISTS. A deleted row arrives on the feed with no body, so there is nothing to derive
 * its containing digests from, and `processChange` could only find them by opening every digest in
 * turn. MEASURED on the rig 2026-11-25 replaying `group-a3a2a054` into `group-7636d0a5`: 125 of the
 * first 3 000 changes were deletions and each opened all 150 digests -- 18 750 reads against ~2 875
 * for the whole rest of the feed, 33 changes a minute, a full replay quoted at 41 hours. Skipping
 * the scan by document type is not available either: deleted ids there are bare GUIDs.
 *
 * ⛔ BOTH SPELLINGS, or a compacted row deletes silently. A live slot records a source under
 * `sources[docId]`; a compacted slot has dropped that map and kept `sourceKeys` fingerprints. The
 * delete of a compacted row must still reach `unfold` and raise `slot-compacted`, because the fix
 * is to rebuild the digest and only the operator can decide to.
 *
 * ⛔ `note` ON EVERY WRITE is not bookkeeping. A batch that folds a row and then deletes it would
 * otherwise find nothing in an index built before the fold, skip the delete, and leave the deleted
 * row counted in the digest forever with nothing recorded anywhere.
 *
 * The life of one batch is also the longest life available: wedge runs each batch in its own child
 * process, so nothing module-scope survives (see `createHeartbeat`).
 */
async function createDigestManifest (state, prefix = DIGEST_ID_PREFIX) {
  const holders = new Map()
  const add = (key, docId) => {
    if (!holders.get(key)) holders.set(key, new Set())
    holders.get(key).add(docId)
  }
  const note = (docId, digest) => {
    for (const slot of Object.values((digest && digest.contributions) || {})) {
      for (const sourceDocId of Object.keys(slot.sources || {})) add(sourceDocId, docId)
      for (const key of slot.sourceKeys || []) add(key, docId)
    }
  }
  for (const digest of await state.allDigests(prefix)) note(digest._id, digest)
  return {
    note,
    /** The digest ids that hold this source row -- live or compacted. Sorted, so a caller is stable. */
    holding (sourceDocId) {
      const live = holders.get(sourceDocId) || []
      const compacted = holders.get(fingerprint(sourceDocId)) || []
      return [...new Set([...live, ...compacted])].sort()
    }
  }
}

/**
 * Apply a set of contributions (or one deletion) to one digest and write it. Idempotent.
 *
 * ORDERING: the destination write happens before this resolves, and `action.js` awaits it, so wedge
 * only advances its checkpoint after the write is durable. That is the exact opposite of
 * `reporting-worker.js`, which advances the cursor even when a change threw -- stating the rule
 * explicitly is the only way not to inherit that bug by omission.
 */
async function writeDigest (state, destination, {
  docId, level, nodeId, location, contributions = [], removeSourceDocId = null,
  pipeline, createdBy, now, asOf
}) {
  const { doc, losingRevs } = await readDigest(state, docId)
  let next = doc || emptyDigest(level, nodeId, location, createdBy)

  // A digest that already exists keeps its identity but refreshes its ancestry: an admin who deepens
  // the location list must not leave old digests stamped with a path no coach matches any more.
  if (location) next = { ...next, location, level }

  if (removeSourceDocId) {
    const before = next.contributions
    next = unfold(next, removeSourceDocId)
    // A deletion scans EVERY digest (see processChange), so a digest that never held the row must not
    // be written: measured on the rig 2026-10-29, a run of deletions rewrote all ~146 digests per row
    // and pushed each one to every coach tablet. `unfold` keeps an untouched slot by reference, and
    // still throws first for a compacted slot that held the row.
    const held = Object.keys(before || {}).some(key => next.contributions[key] !== before[key])
    if (!held && contributions.length === 0) return { _id: docId, skipped: true }
  }
  for (const contribution of contributions) {
    // `pipeline` is what lets a late row merge into an already-compacted slot instead of being
    // refused -- the merge needs the aggregate definitions to know how to combine the cells.
    next = fold(next, contribution, { at: now, pipeline })
  }

  next = prune(next, pipeline.retain)

  // Compaction runs AFTER the fold and BEFORE the rollup, so this change lands in its slot first and
  // the rollup is computed from the compacted shape it will be stored in. `prune` still deletes slots
  // outside the retention window; compaction keeps the ones inside it and drops only their rows.
  //
  // Without it a slot's `sources` map grows by one entry per source document forever and a `current:`
  // slot is never pruned at all, so the document climbs until `assertUnderMaxBytes` refuses it and
  // the pipeline STOPS for that node. Defaults live in the pipeline definition.
  const compaction = pipeline.compact || {}
  next = compact(next, pipeline, {
    now: new Date(now),
    afterWeeks: compaction.afterWeeks === undefined ? DEFAULT_COMPACT_AFTER_WEEKS : compaction.afterWeeks,
    maxSources: compaction.maxSources === undefined ? DEFAULT_COMPACT_MAX_SOURCES : compaction.maxSources
  })

  next = { ...next, rollup: rollup(next.contributions, pipeline, { asOf }) }
  assertUnderMaxBytes(next, (pipeline.errors || {}).maxDocBytes)

  // An emptied digest is left in place rather than deleted: deletions are deliberately not relayed to
  // devices, so removing it here would strand the tablet's copy with no way to correct it. An empty
  // rollup at least reads as "nothing this period".
  const written = await state.put(next)

  if (losingRevs.length && state.remove) {
    // Only after the merged write is durable. Removing first would lose the branch if the put failed.
    for (const rev of losingRevs) {
      await state.remove(docId, rev).catch(() => {})
    }
  }

  // THEN deliver, and only the answer. Master last-write-wins is not at stake here: the delivered
  // document is derived, so a failure to deliver leaves the master correct and the next change
  // re-delivers from it.
  const existing = await destination.get(docId).catch(() => null)
  await destination.put({ ...deliveredDigest(next), ...(existing ? { _rev: existing._rev } : {}) })

  // `digest` so the caller can keep a manifest current without reading the document back.
  return { _id: docId, rev: written && written.rev, merged: losingRevs.length, digest: next }
}

/**
 * One `_changes` row, end to end.
 *
 * Returns a summary rather than throwing, and NEVER throws for an invalid message: wedge advances its
 * batch regardless of what the action does, so throwing would lose the record of the failure and gain
 * nothing. A delivery that cannot be made within the retry timeout is dead-lettered for the same
 * reason -- with the document id, so it is replayable.
 */
async function processChange ({
  change, pipeline, source, destination, state, deadLetters, locationNodes, createdBy,
  now, asOf, serializer, retryTimeoutMs = 0, sleep, clock, manifest
}) {
  const run = serializer || ((_key, fn) => fn())

  // A deleted (or archived) source row carries no body, so there is nothing to resolve and its
  // contribution would otherwise live forever.
  if (change.deleted || (change.doc && (change.doc._deleted || change.doc.archived))) {
    const sourceDocId = canonicalKey(change.id || (change.doc && change.doc._id))
    if (!sourceDocId) {
      await deadLetters.record('unsafe-source-doc-id', { change, pipelineId: pipeline.id })
      return { outcome: 'dead-lettered', reason: 'unsafe-source-doc-id' }
    }
    // With a manifest this is an index lookup; without one it is still the scan of the digest range
    // that `createDigestManifest` documents, kept so a batch that could not build an index still
    // deletes correctly rather than skipping. A deleted row carries no location, so without one of
    // the two there is no way at all to know which digests held it.
    const ids = manifest
      ? manifest.holding(sourceDocId)
      : await state.allDigestIds(DIGEST_ID_PREFIX)
    const touched = []
    for (const docId of ids) {
      const result = await run(docId, () => withRetry(
        () => writeDigest(state, destination, {
          docId, removeSourceDocId: sourceDocId, pipeline, createdBy, now, asOf
        }),
        { retryTimeoutMs, sleep, now: clock }
      )).catch(error => ({ error }))
      if (result && result.error) {
        // A refusal keeps its OWN name. 'slot-compacted' tells the operator the row was compacted
        // away and the fix is to rebuild the digest -- retrying the delete, which 'delete-failed'
        // would imply, can never succeed.
        const reason = result.error instanceof DigestRefusal ? result.error.reason : 'delete-failed'
        await deadLetters.record(reason, { change, pipelineId: pipeline.id, detail: String(result.error.message || result.error) })
      } else if (!(result && result.skipped)) {
        touched.push(docId)
      }
    }
    return { outcome: 'deleted', sourceDocId, touched }
  }

  // ⛔ MEASURED against couchdb-wedge@1.2.5: its batch loop calls
  // `db.changes({ since, limit, include_docs: false })`, so EVERY change arrives with an id and no
  // body. Fetching by id is also the better shape than `include_docs` would have been -- it reads the
  // document's CURRENT state, which is what a replayed or re-delivered change wants anyway.
  let doc = change.doc
  if (!doc && source && change.id) {
    try {
      doc = await source.get(change.id)
    } catch (error) {
      // A 404 means the row was deleted between the feed and the fetch. The delete has its own change
      // right behind this one, which is what removes the contribution -- so this is a skip, not a
      // failure. Anything else is a real read failure and falls through to the dead letter below.
      if (error && (error.status === 404 || error.statusCode === 404)) return { outcome: 'skipped' }
    }
  }
  if (!doc) {
    await deadLetters.record('change-has-no-doc', { change, pipelineId: pipeline.id })
    return { outcome: 'dead-lettered', reason: 'change-has-no-doc' }
  }

  let contributions
  try {
    contributions = resolveContributions(doc, pipeline)
  } catch (error) {
    if (!(error instanceof DigestRefusal)) throw error
    await deadLetters.record(error.reason, { change, pipelineId: pipeline.id, detail: error.detail })
    return { outcome: 'dead-lettered', reason: error.reason }
  }

  // Not every document in a source group belongs to a pipeline. Matching nothing is the normal case
  // for most of the feed, not a failure.
  if (contributions.length === 0) return { outcome: 'skipped' }

  // Group by destination document so each digest is read, folded and written exactly once per change.
  const byDoc = new Map()
  for (const contribution of contributions) {
    // The node-id check belongs here, not in the startup pre-flight: the ids come from the DATA, not
    // from the configuration, so the earliest honest moment to check one is when it is emitted.
    // ⛔ THE BUCKET IS EXEMPT, and the exemption is a claim about another control. This check exists
    // so a node id absent from the destination's list cannot produce a digest that syncs to nobody
    // while looking healthy. The no-location bucket syncs to nobody BY DESIGN and says so in its own
    // shape: it carries `location: {}`, which `pull-selector.js` can match against no coach's scope.
    // That empty stamp is asserted in both digest.spec.js and this file.
    const known = contribution.nodeId !== NO_LOCATION_NODE_ID && locationNodes && locationNodes[contribution.level]
    if (known && !known.includes(contribution.nodeId)) {
      await deadLetters.record('node-not-on-destination-location-list', {
        change, pipelineId: pipeline.id, detail: { level: contribution.level, nodeId: contribution.nodeId }
      })
      continue
    }
    let docId
    try {
      docId = digestDocId(contribution.level, contribution.nodeId)
    } catch (error) {
      await deadLetters.record(error.reason, { change, pipelineId: pipeline.id, detail: error.detail })
      continue
    }
    if (!byDoc.has(docId)) byDoc.set(docId, { docId, contribution, list: [] })
    byDoc.get(docId).list.push(contribution)
  }

  if (byDoc.size === 0) return { outcome: 'dead-lettered', reason: 'no-deliverable-node' }

  const written = []
  for (const { docId, contribution, list } of byDoc.values()) {
    try {
      const result = await run(docId, () => withRetry(
        () => writeDigest(state, destination, {
          docId,
          level: contribution.level,
          nodeId: contribution.nodeId,
          location: contribution.location,
          contributions: list,
          pipeline,
          createdBy,
          now,
          asOf
        }),
        { retryTimeoutMs, sleep, now: clock }
      ))
      // Before anything else can delete this row later in the same batch.
      if (manifest && result && result.digest) manifest.note(docId, result.digest)
      written.push(result)
    } catch (error) {
      const reason = error instanceof DigestRefusal ? error.reason : 'delivery-failed'
      await deadLetters.record(reason, {
        change, pipelineId: pipeline.id, detail: error.detail || String(error.message || error)
      })
    }
  }
  return { outcome: written.length ? 'written' : 'dead-lettered', written }
}

/**
 * The worker's liveness report, written into the marker document the destination group already owns.
 *
 * WHY A DOCUMENT. The two containers share no filesystem: `state.json` sits on the host beside the
 * worker and the Tangerine process cannot read it. D4 refused to mount it back -- so the worker
 * writes what an operator needs into a document it already holds a credential for, and Tangerine
 * reads a document it already owns. No shared mount to get wrong.
 *
 * ⛔ AN ALLOW-LIST, not a spread of whatever the caller passes. `state.json` holds the full
 * credentialed url, the action path and the state path; the marker is a Tangerine-readable document
 * and no such document may hold a secret. Fields outside this list are dropped, not written.
 *
 * Throttled, because a beat per change is a marker revision per change -- the same unbounded-revision
 * cost the digests already pay, on a document nothing needs a history of.
 *
 * NEVER THROWS. Liveness is diagnostics; a digest that was written durably must not be re-processed
 * because its heartbeat could not be recorded.
 */
/**
 * Scheduled CouchDB database compaction, opt-in per pipeline.
 *
 * ⛔ Per DATABASE, not per document. This rewrites the entire destination group file -- every
 * response and every assessment, not just the digests -- so it is OFF unless a pipeline asks.
 *
 * ⭐ It should normally be unnecessary. CouchDB 3 ships `smoosh`, which auto-compacts any shard whose
 * file/active ratio reaches 2.0, needing no configuration. Measured on the rig 2026-09-16, smoosh was
 * enqueueing the destination shard every five minutes and logging "Compaction file still behind main
 * file. Retrying." forever -- it cannot catch a database being written four times a second, which the
 * heartbeat feedback loop was doing. Fix the write rate and smoosh converges on its own. This exists
 * for an install where smoosh is genuinely absent or throttled, not as the first answer.
 *
 * Three guards, because a needless compaction is the very starvation this is meant to relieve:
 *   - `enabled`     off by default;
 *   - `minRatio`    file/active must be at least this, so a tight file is left alone;
 *   - `everyHours`  at most one run per window, stamped ON THE MARKER because wedge runs each batch
 *                   in a fresh process and a closure variable is not state.
 *
 * NEVER THROWS, for the reason the heartbeat does not: housekeeping must not cost a durably written
 * digest by making the worker re-process what it already delivered.
 */
function createCompactor ({ destination, settings = {}, markerDocId = MARKER_DOC_ID, now = Date.now }) {
  return {
    async run () {
      if (!settings.enabled) return { compacted: false, reason: 'not-enabled' }
      try {
        const marker = await destination.get(markerDocId)
        const lastAt = Date.parse(((marker.compaction || {}).at))
        const everyMs = (settings.everyHours === undefined ? 24 : settings.everyHours) * 3600000
        if (Number.isFinite(lastAt) && now() - lastAt < everyMs) {
          return { compacted: false, reason: 'inside-interval' }
        }

        const sizes = (await destination.info()).sizes || {}
        // An absent or zero active size means "do not compact" rather than a division by zero --
        // an empty database is the one case where the ratio is meaningless and the work pointless.
        if (!sizes.file || !sizes.active) return { compacted: false, reason: 'no-size-information' }
        const ratio = Math.round((sizes.file / sizes.active) * 100) / 100
        const minRatio = settings.minRatio === undefined ? 2 : settings.minRatio
        if (ratio < minRatio) return { compacted: false, reason: 'ratio-below-threshold', ratio }

        await destination.compact()
        // Stamp AFTER the request is accepted, so a refused compaction is retried next cycle rather
        // than being recorded as done.
        await destination.put({ ...marker, compaction: { at: new Date(now()).toISOString(), ratio } })
        return { compacted: true, ratio }
      } catch (error) {
        return { compacted: false, reason: 'failed', detail: String((error && error.message) || error) }
      }
    }
  }
}

const HEARTBEAT_FIELDS = ['endTime', 'lastSeq', 'lag', 'deadLetterCount', 'lastError']

function createHeartbeat ({ destination, markerDocId = MARKER_DOC_ID, intervalMs = 30000, now = Date.now, attempts = 3 }) {
  return {
    /**
     * `late` is for a field that COSTS something to produce -- it is called only once the throttle
     * has decided this beat will be written. `lag` is the one: it exists only on the source, so it
     * cannot be cached, and computing it per change meant an HTTP round trip per change to fill a
     * field thrown away on all but one beat per interval (rig, 2026-11-25).
     */
    async beat (status, late) {
      const next = {}
      const fill = (from) => {
        for (const field of HEARTBEAT_FIELDS) {
          if (from && from[field] !== undefined) next[field] = from[field]
        }
      }
      fill(status)
      // Read-modify-write. A 409 means the install (or another worker) moved the marker on, so
      // re-read and merge onto the NEW revision rather than clobbering what it wrote.
      for (let attempt = 0; attempt < attempts; attempt++) {
        try {
          const marker = await destination.get(markerDocId)

          // ⛔ THE THROTTLE READS THE MARKER, not a closure variable, and this is not a style choice.
          // wedge's Subscribe.js runs subscribe-worker-batch.js as a SEPARATE CHILD PROCESS per batch,
          // so the action module is re-loaded in a fresh node process every batch and no module-scope
          // state survives. A closure throttle therefore never engages -- measured on the rig
          // 2026-09-16: every batch beat, every beat wrote the marker, and because this pilot's source
          // group IS its destination group that write was itself a change in the subscribed feed.
          // ~4 writes a second, and smoosh could never finish compacting a database moving that fast.
          // The marker is the only state that outlives the process, so the marker holds the clock.
          const stampedAt = Date.parse((marker.status || {}).endTime)
          // An unparseable or absent stamp WRITES. Failing toward the noisier direction matters here:
          // silencing liveness forever would leave the screen reporting "worker last seen never",
          // which is the one thing it exists to tell an operator.
          if (Number.isFinite(stampedAt) && now() - stampedAt < intervalMs) {
            return { written: false, skipped: true }
          }

          // Past the throttle, so the cost is worth paying. A failure here loses the field, never
          // the beat: liveness is the one thing this exists to report.
          if (late) fill(await late().catch(() => null))

          await destination.put({ ...marker, status: next })
          return { written: true }
        } catch (error) {
          if (!error || error.status !== 409) return { written: false }
        }
      }
      return { written: false }
    }
  }
}

module.exports = {
  OUTPUT_KINDS,
  createCompactor,
  DEFAULT_COMPACT_AFTER_WEEKS,
  DEFAULT_COMPACT_MAX_SOURCES,
  createHeartbeat,
  DIGEST_ID_PREFIX,
  preflight,
  checkSourceIdentity,
  createSerializer,
  createDeadLetters,
  DEAD_LETTER_PREFIX,
  withRetry,
  deliveredDigest,
  readDigest,
  writeDigest,
  createDigestManifest,
  processChange
}
