/**
 * Make a conflicted eval-log row agree with its response (the log row only, never the response).
 * Winner: the revision whose `timestamp` equals the response's `tangerineModifiedOn`, else newest with a `_rev` tiebreak;
 * losers are stamped as `contestedBy`.
 */

const log = require('tangy-log').log

const PAGE = 200

// Last clean `_changes` seq per database name. In memory, never a `_local` doc: tablets can PUT `_local/*`
// through the sync proxy and a forged checkpoint would switch this repair off. A restart costs one full pass.
const checkpoints = new Map()

/** Numeric modification time of a document, or 0. Both fields are `Date.now()` numbers when present. */
function timeOf (doc) {
  const raw = doc && (doc.timestamp || doc.tangerineModifiedOn || doc.lastModified)
  const n = typeof raw === 'number' ? raw : Date.parse(raw)
  return Number.isFinite(n) ? n : 0
}

/** Is this a curriculum eval-log row? The one shape this acts on. */
function isEvalLogRow (doc) {
  return !!(doc && doc.type === 'student-log' && doc.form && doc.form.id === 'student-log')
}

/** The scored values a losing revision recorded, for `contestedBy`. Absent inputs simply do not appear. */
function valuesOf (doc) {
  const inputs = (((doc && doc.items) || [])[0] || {}).inputs || []
  const pick = name => {
    const found = inputs.find(i => i && i.name === name)
    return found ? found.value : undefined
  }
  const out = { rev: doc && doc._rev, timestamp: timeOf(doc) }
  for (const name of ['score', 'numerator', 'denominator', 'percentage']) {
    const v = pick(name)
    if (v !== undefined && v !== '') { out[name] = v }
  }
  return out
}

/**
 * Choose the winning revision among `revisions` for one log row.
 *
 * @param {object[]} revisions   the current winner first, then every conflicting revision
 * @param {number|null} responseModifiedAt  `tangerineModifiedOn` of the WINNING response, or null
 * @returns {object} the revision that should win
 *
 * Exported because this is the rule; the paging around it is not.
 */
function chooseLogRevision (revisions, responseModifiedAt) {
  const live = revisions.filter(Boolean)
  if (!live.length) { return null }
  if (responseModifiedAt) {
    // IDENTITY, not a guess: `logCurriculumResponse` stamps the row's `timestamp` from the source
    // response's own modification time. A revision carrying that time IS the summary of the response
    // the server is serving.
    const matching = live.filter(r => timeOf(r) === responseModifiedAt)
    if (matching.length) {
      return matching.reduce((a, b) => (String(b._rev) > String(a._rev) ? b : a), matching[0])
    }
  }
  // Newest wins, ties on `_rev` — the same rule and the same tiebreak the device merge uses, so a row
  // resolved here and a row resolved there cannot come out differently.
  return live.reduce((a, b) => {
    const at = timeOf(b), held = timeOf(a)
    if (at !== held) { return at > held ? b : a }
    return String(b._rev) > String(a._rev) ? b : a
  }, live[0])
}

/**
 * Resolve conflicted eval-log rows in one group.
 *
 * @param {object} db                a PouchDB-shaped handle (`name`, `changes`, `get`, `put`, `remove`)
 * @param {object} [options]
 * @param {boolean} [options.write=false]  false writes nothing and leaves the checkpoint alone
 * @returns {Promise<{scanned:number, conflicted:number, resolved:number, contested:number, cappedAt:null, failed?:string}>}
 */
async function resolveEvalLogConflicts (db, { write = false } = {}) {
  const summary = { scanned: 0, conflicted: 0, resolved: 0, contested: 0, cappedAt: null }
  let since = checkpoints.get(db.name) || 0
  // Cleared by the first row that fails to resolve. From then on the checkpoint stays put, so the
  // next pass reads that row again rather than leaving its conflict hidden until someone edits it.
  let clean = true

  for (;;) {
    const res = await db.changes({
      since, limit: PAGE, include_docs: true, conflicts: true, selector: { type: 'student-log' }
    })
    const page = (res && res.results) || []

    for (const row of page) {
      const doc = row && row.doc
      if (!doc) { continue }
      summary.scanned++
      if (!isEvalLogRow(doc) || !(doc._conflicts && doc._conflicts.length)) { continue }
      summary.conflicted++

      // Every revision of this row: the current winner plus each conflict.
      const revisions = [doc]
      for (const rev of doc._conflicts) {
        try { revisions.push(await db.get(doc._id, { rev })) } catch (e) { /* already gone */ }
      }

      // The response this row summarises, if it is still readable. Its `_rev` is whichever CouchDB
      // is serving — which is the whole point: the row must agree with what a reader gets.
      let responseModifiedAt = null
      const sourceId = sourceResponseIdOf(doc)
      if (sourceId) {
        try {
          const response = await db.get(sourceId)
          responseModifiedAt = timeOf(response) || null
        } catch (e) { /* deleted or never synced — fall back to newest-wins */ }
      }

      const winner = chooseLogRevision(revisions, responseModifiedAt)
      if (!winner) { continue }

      // Content losers (not the winning body) differ from branch losers (every `_conflicts` entry, deleted below).
      const contestedRevisions = revisions.filter(r => r !== winner)

      // Write the winner under the live `_rev` first, then delete the conflict branches.
      const promoted = Object.assign({}, winner, { _id: doc._id, _rev: doc._rev })
      delete promoted._conflicts
      const contested = contestedRevisions.map(valuesOf).filter(v => Object.keys(v).length > 2)
      if (contested.length) {
        // Merged, not replaced: a row contested twice keeps both records.
        promoted.contestedBy = (doc.contestedBy || []).concat(contested)
        // Also as inputs: readers (CSV, reports) walk `items[0].inputs` and cannot see doc-level fields.
        setInput(promoted, 'contestedPercentage', 'Contested Percentage', lastDefined(contested, 'percentage'))
        setInput(promoted, 'contestedScore', 'Contested Score', lastDefined(contested, 'score'))
        summary.contested++
      }

      if (write) {
        try {
          await db.put(promoted)
          for (const rev of doc._conflicts) {
            try { await db.remove(doc._id, rev) } catch (e) { /* someone else resolved it */ }
          }
        } catch (e) {
          // A row another device rewrote mid-pass. The next pass sees it again; this is idempotent.
          log.warn(`eval-log conflicts: could not resolve ${doc._id}: ${e.message || e}`)
          clean = false
          continue
        }
      }
      summary.resolved++
    }

    since = res.last_seq
    if (write && clean) { checkpoints.set(db.name, since) }
    if (page.length < PAGE) { return summary }
  }
}

/**
 * Set (or replace) one input on the row's single item; skips an undefined value.
 * A new input, never a rewrite of `score`: the winning value must stay what every reader uses.
 */
function setInput (doc, name, label, value) {
  if (value === undefined || value === '') { return }
  const item = ((doc.items || [])[0])
  if (!item) { return }
  item.inputs = (item.inputs || []).filter(i => !i || i.name !== name).concat([{ name, label, value }])
}

/** The most recent contested value for `key` — the newest losing revision is the interesting one. */
function lastDefined (contested, key) {
  const withValue = contested.filter(c => c[key] !== undefined)
  if (!withValue.length) { return undefined }
  return withValue.reduce((a, b) => (b.timestamp > a.timestamp ? b : a), withValue[0])[key]
}

/** `sourceResponseId` off the row's single item, or null. */
function sourceResponseIdOf (doc) {
  const inputs = (((doc && doc.items) || [])[0] || {}).inputs || []
  const found = inputs.find(i => i && i.name === 'sourceResponseId')
  return (found && found.value) || null
}

module.exports = { resolveEvalLogConflicts, chooseLogRevision, isEvalLogRow, sourceResponseIdOf, timeOf }
