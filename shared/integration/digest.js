/**
 * The integration digest contract — shared by the wedge worker that WRITES a digest and (later) the
 * coach screens that READ one.
 *
 * It lives in `shared/` for the reason `shared/sync/pull-selector.js` gives in its own header: a
 * second copy of a definition is a second answer. The worker ships in its own container and the
 * renderer ships in a group's webpack bundle; a tablet may run a months-old bundle, so the two halves
 * are only ever bound by this file plus `schemaVersion`. Keep the contract ADDITIVE.
 *
 * CommonJS on purpose — the same shape as `shared/sync/*` and `shared/roster/*`, so a server jest
 * spec, the browser bundle and the worker can all require it unchanged.
 *
 * ── The invariant the whole design rests on ────────────────────────────────────────────────────
 * `rollup()` is a PURE, ORDER-INDEPENDENT fold over `contributions`. Every aggregate offered here is
 * order-independent by construction (count/sum/min/max/avg/distinctCount/rate, and `latestBy` which
 * resolves by max over the SOURCE's own timestamp, never by arrival order). That is why the authoring
 * UI offers a fixed allow-list rather than free-form code: the UI cannot author a rollup that breaks
 * the invariant, and the first author who writes "latest wins" would.
 *
 * ── Why slots nest their sources ───────────────────────────────────────────────────────────────
 * The plan sketched a slot value as a flat `{n, seconds, sourceDocId}` under `<period>:<input>:<key>`.
 * A single slot accumulates MANY source documents (a week of usage rows for one teacher), and a flat
 * accumulator cannot be re-applied idempotently — CouchDB's own `_changes` documentation requires a
 * consumer to tolerate being handed the same change twice, so double counting would be a matter of
 * time, not of bugs. So the slot key is unchanged and the slot VALUE keys its contributions by source
 * document id. Upsert stays a real upsert, replay is free, a delete removes one entry, and `rollup`
 * has the raw values it needs for `avg` ({sum, n}, never a pre-averaged number) and `distinctCount`.
 *
 * ponytail: `sources` grows with source-document count inside the retention window. The ceiling is
 * `maxDocBytes`, which REFUSES and dead-letters rather than growing quietly; the upgrade path, if a
 * real school's week exceeds it, is a pre-aggregation tier keyed by (period, input, teacher, day).
 */

const SCHEMA_VERSION = 1

/**
 * Key hygiene is an isolation control: node ids and teacher keys are device-typed values templated into a document id.
 * Keys are case-sensitive and only trimmed (folding case could merge two people into one digest).
 */
const KEY_PATTERN = /^[A-Za-z0-9._-]{1,64}$/

/** Names that reach an object's prototype rather than a key of it — see `canonicalKey`. */
const PROTOTYPE_NAMES = new Set(['__proto__', 'constructor', 'prototype'])

/** Above this many distinct values, `distinctCount` stops growing and reports `approx: true`. */
const DISTINCT_CAP = 1000

/** The slot key every teacher-less contribution lands under. Deliberately not `_`-prefixed. */
const UNASSIGNED = 'unassigned'

/**
 * The node id every UNPLACEABLE row lands under -- one bucket per configured level. Must satisfy
 * `canonicalKey`, because it is templated into the digest document id like any other node.
 */
const NO_LOCATION_NODE_ID = 'no-location'

/** Thrown for anything the worker must DEAD-LETTER rather than retry. */
class DigestRefusal extends Error {
  constructor (reason, detail) {
    super(reason)
    this.name = 'DigestRefusal'
    this.reason = reason
    this.detail = detail
  }
}

/**
 * A key as it may be stored and templated, or null. Coerces nothing: a non-string is refused, since an
 * object-valued input could carry a Mango operator (`{$ne: null}`) and turn a lookup into a wildcard.
 */
function canonicalKey (value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!KEY_PATTERN.test(trimmed)) return null
  if (trimmed.includes('..')) return null
  // Refuse prototype names: keys are templated into object keys, and `__proto__` would pollute every plain
  // object in the worker. The rule is here because all four key paths route through this function.
  if (PROTOTYPE_NAMES.has(trimmed)) return null
  return trimmed
}

/**
 * A source document's id as a slot key inside a digest: the traversal rule without `canonicalKey`'s 64-character cap
 * (student-log ids run about 95). No slash, backslash, `..`, leading `_` or control characters, and a high ceiling.
 */
function canonicalSourceDocId (value) {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  if (!trimmed || trimmed.length > 256) return null
  if (trimmed.startsWith('_')) return null
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.includes('..')) return null
  if ([...trimmed].some(c => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)) return null
  return trimmed
}

/**
 * `digest:<level>:<nodeId>` — the destination document id; both segments go through `canonicalKey` (ported `isSafeCallerDocId`).
 */
function digestDocId (level, nodeId) {
  const safeLevel = canonicalKey(level)
  const safeNode = canonicalKey(nodeId)
  if (!safeLevel) throw new DigestRefusal('unsafe-level', level)
  if (!safeNode) throw new DigestRefusal('unsafe-node-id', nodeId)
  return `digest:${safeLevel}:${safeNode}`
}

// ── Periods ──────────────────────────────────────────────────────────────────────────────────────
//
// Timezone precedence: the source's own local values, else the install's configured offset, never the worker's clock.
// These take an explicit `tzOffsetMinutes` and read `localDate` first; nothing here calls `Date.now()`.

/** ISO-8601 week, `YYYY-Www`. Zero-padded so the keys sort lexically in calendar order. */
function isoWeekOf (date) {
  // Copy to UTC midnight so the arithmetic below cannot cross a DST boundary.
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()))
  // ISO weeks run Monday(1)..Sunday(7); shift to the Thursday of this week, which by definition sits
  // in the ISO year the week belongs to.
  const day = d.getUTCDay() || 7
  d.setUTCDate(d.getUTCDate() + 4 - day)
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1))
  const week = Math.ceil(((d - yearStart) / 86400000 + 1) / 7)
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, '0')}`
}

/** Calendar month, `YYYY-MM`. */
function monthOf (date) {
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`
}

/**
 * The instant a source document belongs to, as a UTC-shifted Date whose calendar fields are the local ones.
 * A `localDate` input wins, else the epoch `timestamp` shifted by the install's offset; a document with neither is refused.
 */
function instantOf (doc, { tzOffsetMinutes = 0 } = {}) {
  const localDate = readField(doc, 'input:localDate')
  if (typeof localDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(localDate)) {
    return new Date(`${localDate}T00:00:00Z`)
  }
  const raw = doc && (doc.timestamp !== undefined ? doc.timestamp : readField(doc, 'input:timestamp'))
  const epoch = typeof raw === 'string' ? Number(raw) : raw
  if (typeof epoch !== 'number' || !Number.isFinite(epoch)) {
    throw new DigestRefusal('undatable-source-doc', doc && doc._id)
  }
  return new Date(epoch + tzOffsetMinutes * 60000)
}

/**
 * Which period slots one source document contributes to.
 *
 * `current` is the standing slot (one per teacher, never pruned); `week` and `month` are the
 * retained history. A pipeline declares which of the three it wants.
 */
function periodsOf (doc, pipeline) {
  const wanted = (pipeline && pipeline.periods) || ['current']
  const out = []
  let at = null
  if (wanted.includes('week') || wanted.includes('month')) {
    at = instantOf(doc, pipeline)
  }
  if (wanted.includes('current')) out.push('current')
  if (wanted.includes('week')) out.push(isoWeekOf(at))
  if (wanted.includes('month')) out.push(monthOf(at))
  return out
}

/** `current` | `week` | `month` — which retention class a period key belongs to. */
function periodClassOf (period) {
  if (period === 'current') return 'current'
  return /^\d{4}-W\d{2}$/.test(period) ? 'week' : 'month'
}

/** Milliseconds in a day, for the rolling day window. */
const DAY_MS = 24 * 60 * 60 * 1000

/** The declared `rollingDays` sizes that make sense: whole numbers of days above zero. */
function dayWindowsOf (pipeline) {
  return ((pipeline && pipeline.rollingDays) || []).filter(n => Number.isInteger(n) && n > 0)
}

// ── Field access ─────────────────────────────────────────────────────────────────────────────────

/**
 * One field of a source document, by reference: `doc:<dotted.path>` (the document) or
 * `input:<name>` (a form answer, kept in `items[].inputs[]`, not at document level).
 */
function readField (doc, ref) {
  if (!doc || typeof ref !== 'string') return undefined
  const sep = ref.indexOf(':')
  const namespace = sep === -1 ? 'doc' : ref.slice(0, sep)
  const path = sep === -1 ? ref : ref.slice(sep + 1)
  if (namespace === 'input') {
    for (const item of doc.items || []) {
      for (const input of (item && item.inputs) || []) {
        if (input && input.name === path) return input.value
      }
    }
    return undefined
  }
  let cursor = doc
  for (const segment of path.split('.')) {
    if (cursor === null || cursor === undefined) return undefined
    cursor = cursor[segment]
  }
  return cursor
}

/**
 * The operators a `match` / `where` clause may use, in Mango's spelling (the selector is also handed verbatim to `_changes`).
 * `$regex` is deliberately absent (denial-of-service surface); add it only with a length bound and a timeout.
 */
const WHERE_OPERATORS = ['$eq', '$ne', '$in', '$nin', '$gt', '$gte', '$lt', '$lte', '$exists']

/**
 * One `{ref: want}` clause against one field value. An unrecognised operator refuses (never falls through as "matched").
 * Ordering comparisons apply only to the same primitive kind; a missing field or type mismatch is not a match and not a refusal.
 */
function matchesClause (value, want) {
  if (want === null || typeof want !== 'object' || Array.isArray(want)) return value === want

  const keys = Object.keys(want)
  if (keys.length === 0 || !keys.every(key => key.startsWith('$'))) {
    throw new DigestRefusal('unsupported-where-value', JSON.stringify(want))
  }

  const ordered = (other, compare) => {
    if (typeof value !== typeof other) return false
    if (typeof value !== 'number' && typeof value !== 'string') return false
    return compare(value, other)
  }

  for (const key of keys) {
    if (!WHERE_OPERATORS.includes(key)) throw new DigestRefusal('unsupported-where-operator', key)
    const operand = want[key]
    let ok
    switch (key) {
      case '$eq': ok = value === operand; break
      case '$ne': ok = value !== operand; break
      case '$in': ok = Array.isArray(operand) && operand.includes(value); break
      case '$nin': ok = Array.isArray(operand) && !operand.includes(value); break
      case '$gt': ok = ordered(operand, (a, b) => a > b); break
      case '$gte': ok = ordered(operand, (a, b) => a >= b); break
      case '$lt': ok = ordered(operand, (a, b) => a < b); break
      case '$lte': ok = ordered(operand, (a, b) => a <= b); break
      case '$exists': ok = (value !== undefined) === !!operand; break
    }
    if (!ok) return false
  }
  return true
}

/** Every `{ref: want}` pair of one clause object. PURE. */
function matchesWhere (doc, clause) {
  for (const [ref, want] of Object.entries(clause || {})) {
    if (!matchesClause(readField(doc, ref), want)) return false
  }
  return true
}

/**
 * Does this source document belong to this pipeline input? Three clauses ANDed: the pipeline-wide `where`,
 * then the input's `match` (document type) and `where` (narrowing); one mechanism, differing only in intent.
 */
function matchesInput (doc, input, pipelineWhere) {
  return matchesWhere(doc, pipelineWhere) &&
    matchesWhere(doc, input && input.match) &&
    matchesWhere(doc, input && input.where)
}

/** Every field reference an input's aggregates read, deduped. `count` names none. */
function fieldsOf (input) {
  const refs = new Set()
  for (const agg of (input && input.aggregate) || []) {
    for (const key of ['field', 'value', 'numerator', 'denominator']) {
      if (agg[key]) refs.add(agg[key])
    }
  }
  return [...refs]
}

// ── resolve ──────────────────────────────────────────────────────────────────────────────────────

/**
 * Which (level, node) digests one source document contributes to, each carrying its full location ancestry
 * (the delivery axis: a coach's sync scope depth selects the grain). A level the document has no value for is skipped, not refused.
 */
function nodesFor (location, levelOrder, levels) {
  const map = locationMap(location)
  const out = []
  for (const level of levels || []) {
    const index = (levelOrder || []).indexOf(level)
    if (index === -1) throw new DigestRefusal('level-not-in-location-list', level)
    const nodeId = canonicalKey(map[level])
    if (!nodeId) continue
    const ancestry = {}
    let complete = true
    for (const ancestorLevel of levelOrder.slice(0, index + 1)) {
      const value = canonicalKey(map[ancestorLevel])
      // A gap in the ancestry would silently narrow the pull clause, so refuse the node rather than
      // stamp a partial path. The level itself is present, so this is a malformed stamp, not a
      // document collected higher up the tree.
      if (!value) { complete = false; break }
      ancestry[ancestorLevel] = value
    }
    if (complete) out.push({ level, nodeId, location: ancestry })
  }
  return out
}

/**
 * Both location shapes as one object: a log's `{Region, District, School}` and a `user-profile`'s `[{level, value, label}]`.
 * Reading only the object shape would bucket every profile as `no-location` with nothing in the dead letters.
 */
function locationMap (location) {
  if (!location) return {}
  if (!Array.isArray(location)) return location
  const out = {}
  for (const entry of location) {
    if (entry && typeof entry.level === 'string') out[entry.level] = entry.value
  }
  return out
}

/** The teacher this document is attributed to, or `unassigned`. Rows, never keys. */
function teacherKeyOf (doc, partitionBy) {
  const byLevel = partitionBy && partitionBy.level
    ? canonicalKey(locationMap(doc && doc.location)[partitionBy.level])
    : null
  if (byLevel) return byLevel
  const ref = partitionBy && partitionBy.fallback
  if (!ref) return UNASSIGNED
  return canonicalKey(readField(doc, ref.includes(':') ? ref : `doc:${ref}`)) || UNASSIGNED
}

/**
 * The second partition dimension (`subgroupBy`), cutting each row again by a source value; `undefined` when unconfigured.
 * A missing or key-hygiene-failing value goes to `unassigned`, never dropped, so subgroups still sum to the whole.
 */
function subgroupOf (doc, subgroupBy) {
  if (!subgroupBy || !subgroupBy.field) return undefined
  const ref = subgroupBy.field
  return canonicalKey(readField(doc, ref.includes(':') ? ref : `doc:${ref}`)) || UNASSIGNED
}

/**
 * `<pipelineId>:<period>:<inputId>:<teacherKey>` — the slot key — plus `:<subgroup>` (always last) when a second dimension is configured.
 * The pipeline must lead: all pipelines write the same master digest, so without it two pipelines sharing an input id would silently replace each other's slot.
 */
function slotKey (pipelineId, period, inputId, teacherKey, subgroup) {
  const base = `${pipelineId}:${period}:${inputId}:${teacherKey}`
  return subgroup === undefined ? base : `${base}:${subgroup}`
}

function parseSlotKey (key) {
  const [pipelineId, period, inputId, teacherKey, subgroup] = String(key).split(':')
  return { pipelineId, period, inputId, teacherKey, subgroup }
}

/**
 * One source document, resolved into the contributions it makes.
 *
 * PURE. No database, no clock. Returns `[]` when the document matches no input — that is a normal
 * outcome for a feed carrying every doc type in the source group, not an error.
 */
function resolve (doc, pipeline) {
  // Interest before validity (load-bearing): check location first and every unwanted document dead-letters, burying real failures.
  const inputs = (pipeline.inputs || []).filter(input => matchesInput(doc, input, pipeline.where))
  if (inputs.length === 0) return []

  const sourceDocId = canonicalSourceDocId(doc && doc._id)
  if (!sourceDocId) throw new DigestRefusal('unsafe-source-doc-id', doc && doc._id)

  // A definition with no usable id is refused (an absent id must never read as "one pipeline"); after the interest check.
  const pipelineKey = canonicalKey(pipeline && pipeline.id)
  if (!pipelineKey) throw new DigestRefusal('pipeline-id-unusable', pipeline && pipeline.id)

  // A wanted row that cannot be placed is bucketed (one bucket per level), neither refused nor dropped.
  // The bucket carries no location stamp on purpose: `pull-selector.js` then matches no coach's scope, so it stays server-side.
  const levels = (pipeline.correlate || {}).levels || []
  const placed = (doc && doc.location)
    ? nodesFor(doc.location, pipeline.locationLevels, levels)
    : []
  const nodes = placed.length
    ? placed
    : levels.map(level => ({ level, nodeId: NO_LOCATION_NODE_ID, location: {} }))
  if (nodes.length === 0) return []

  const contributions = []
  for (const input of inputs) {
    // Per input, not per pipeline: a `usage-log` is keyed by `doc:createdBy`, but a `user-profile` is attributed to the roster import and must key on its own `_id`.
    // An input that sets nothing inherits the pipeline rule.
    const partitionBy = input.partitionBy || pipeline.partitionBy
    const teacherKey = teacherKeyOf(doc, partitionBy)

    // Per input for the same reason: inputs may differ in their second dimension. An input that sets nothing inherits the pipeline rule.
    const subgroup = subgroupOf(doc, input.subgroupBy || pipeline.subgroupBy)
    const label = (partitionBy && partitionBy.labelField)
      ? readField(doc, partitionBy.labelField)
      : undefined

    // A dimensional input has no clock: asking `periodsOf` for week or month would dead-letter a timestamp-less `user-profile`; it belongs in `current` alone.
    // `tzOffsetMinutes` still comes off the pipeline.
    const periods = periodsOf(doc, input.periods ? { ...pipeline, periods: input.periods } : pipeline)

    // The row's own instant, for a rolling day window (`rollingDays`; a slot knows only its week). Only when declared, and only on a dated input.
    const on = dayWindowsOf(pipeline).length && periods.some(period => period !== 'current')
      ? instantOf(doc, pipeline).getTime()
      : undefined

    const values = {}
    for (const ref of fieldsOf(input)) {
      const value = readField(doc, ref)
      // `usage-log` rows with `complete: false` carry no `seconds`. Omitting the key rather than
      // storing undefined is what keeps `sum` from producing NaN and `count` honest.
      if (value !== undefined && value !== null && value !== '') values[ref] = value
    }
    for (const node of nodes) {
      for (const period of periods) {
        contributions.push({
          level: node.level,
          nodeId: node.nodeId,
          location: node.location,
          slotKey: slotKey(pipelineKey, period, input.id, teacherKey, subgroup),
          period,
          inputId: input.id,
          teacherKey,
          subgroup,
          label: typeof label === 'string' ? label : undefined,
          source: on === undefined
            ? { docId: sourceDocId, rev: doc._rev, values }
            : { docId: sourceDocId, rev: doc._rev, values, on }
        })
      }
    }
  }
  return contributions
}

// ── fold ─────────────────────────────────────────────────────────────────────────────────────────

/** An empty digest for one (level, node). */
function emptyDigest (level, nodeId, location, createdBy) {
  return {
    _id: digestDocId(level, nodeId),
    collection: 'TangyFormResponse',
    form: { id: 'integration-digest' },
    type: 'integration-digest',
    schemaVersion: SCHEMA_VERSION,
    level,
    location,
    // Device-read-only: `isPushableDoc` refuses `rosterOwned` client-side and `_design/roster-guard` refuses non-admin writers server-side.
    rosterOwned: true,
    createdBy,
    contributions: {},
    rollup: {}
  }
}

/**
 * A late row for a compacted slot, merged through `mergeAggregate` (pure); `distinctCount` becomes an upper bound (`approx: true`).
 * A row `sourceKeys` already holds is a no-op; an EDIT cannot be corrected (the old contribution cannot be subtracted) and is ignored.
 * Refuses (dead-letters) when the input definition is unknown. A fingerprint collision drops the late row, never double-counts.
 */
function foldIntoCompacted (digest, slots, slot, contribution, { at, pipeline }) {
  const input = ((pipeline && pipeline.inputs) || []).find(candidate => candidate && candidate.id === contribution.inputId)
  if (!input) throw new DigestRefusal('slot-compacted', contribution.slotKey)

  const docId = contribution.source.docId
  if (compactedHolds(slot, docId)) return digest

  // `latestBy` breaks a timestamp tie on the source id, so the id travels with the entry here
  // exactly as `compact` carries it.
  const one = { [docId]: { rev: contribution.source.rev, at, values: contribution.source.values, docId } }
  const values = { ...(slot.values || {}) }
  for (const agg of input.aggregate || []) {
    values[agg.as] = mergeAggregate(agg, values[agg.as], applyAggregate(agg, one))
  }

  slots[contribution.slotKey] = {
    ...slot,
    label: slot.label || contribution.label,
    values,
    sourceCount: (slot.sourceCount || 0) + 1,
    // Sorted, so the slot stays byte-identical however the rows arrived.
    sourceKeys: [...(slot.sourceKeys || []), fingerprint(docId)].sort()
  }
  if (slots[contribution.slotKey].label === undefined) delete slots[contribution.slotKey].label
  return { ...digest, contributions: slots }
}

/**
 * Upsert one contribution into a digest. PURE — returns a new document, mutates nothing.
 *
 * Idempotent by construction: re-applying the same (slotKey, sourceDocId) replaces one entry.
 */
function fold (digest, contribution, { at, pipeline } = {}) {
  const slots = { ...(digest.contributions || {}) }
  const compacted = slots[contribution.slotKey]
  if (compacted && compacted.compacted) {
    return foldIntoCompacted(digest, slots, compacted, contribution, { at, pipeline })
  }
  const previous = slots[contribution.slotKey] || {
    period: contribution.period,
    inputId: contribution.inputId,
    teacherKey: contribution.teacherKey,
    subgroup: contribution.subgroup,
    sources: {}
  }
  const slot = {
    ...previous,
    // A later contribution may carry a label the first one did not; never overwrite a real label
    // with an absent one.
    label: contribution.label || previous.label,
    sources: {
      ...previous.sources,
      [contribution.source.docId]: {
        rev: contribution.source.rev,
        at: at === undefined ? previous.sources[contribution.source.docId] && previous.sources[contribution.source.docId].at : at,
        values: contribution.source.values,
        ...(contribution.source.on === undefined ? {} : { on: contribution.source.on })
      }
    }
  }
  if (slot.label === undefined) delete slot.label
  slots[contribution.slotKey] = slot
  return { ...digest, contributions: slots }
}

/**
 * Remove every trace of one source document. PURE.
 *
 * A `_changes` row with `deleted: true` carries no body, so there is nothing to resolve and the
 * contribution would otherwise live forever. Archiving takes the same path.
 */
function unfold (digest, sourceDocId) {
  const slots = {}
  for (const [key, slot] of Object.entries(digest.contributions || {})) {
    // A delete cannot be un-counted once the values are gone: there is nothing left to subtract.
    // Leaving the total standing would keep a deleted row present in the digest with no record why.
    if (compactedHolds(slot, sourceDocId)) throw new DigestRefusal('slot-compacted', key)
    if (!slot.sources || !(sourceDocId in slot.sources)) { slots[key] = slot; continue }
    const { [sourceDocId]: _removed, ...rest } = slot.sources
    // An emptied slot is dropped entirely rather than left as a husk that still costs bytes on every
    // replication.
    if (Object.keys(rest).length > 0) slots[key] = { ...slot, sources: rest }
  }
  return { ...digest, contributions: slots }
}

/**
 * Drop period slots outside the retention window (pure); keeps the document bounded since PouchDB replicates whole documents.
 * `current` is never pruned; weeks and months rank by their zero-padded keys, so no clock is needed.
 */
function prune (digest, retain = {}) {
  const byClass = { week: new Set(), month: new Set() }
  for (const key of Object.keys(digest.contributions || {})) {
    const cls = periodClassOf(parseSlotKey(key).period)
    if (byClass[cls]) byClass[cls].add(parseSlotKey(key).period)
  }
  const keep = {}
  for (const cls of ['week', 'month']) {
    const limit = retain[cls]
    const periods = [...byClass[cls]].sort().reverse()
    keep[cls] = new Set(typeof limit === 'number' ? periods.slice(0, limit) : periods)
  }
  const slots = {}
  for (const [key, slot] of Object.entries(digest.contributions || {})) {
    const { period } = parseSlotKey(key)
    const cls = periodClassOf(period)
    if (cls === 'current' || keep[cls].has(period)) slots[key] = slot
  }
  return { ...digest, contributions: slots }
}

/**
 * The last instant of a period, or null for `current` which has no date.
 *
 * A week ends on its SUNDAY. Keying compaction off the Monday would compact a week that is still
 * being written to, and a compacted slot cannot take another row.
 */
function periodEndOf (period) {
  const week = /^(\d{4})-W(\d{2})$/.exec(period)
  if (week) {
    const year = Number(week[1])
    const number = Number(week[2])
    // ISO week 1 is the week containing 4 January, so its Monday is 4 Jan shifted back to Monday.
    const fourth = new Date(Date.UTC(year, 0, 4))
    const firstMonday = new Date(fourth)
    firstMonday.setUTCDate(fourth.getUTCDate() - ((fourth.getUTCDay() || 7) - 1))
    const end = new Date(firstMonday)
    end.setUTCDate(firstMonday.getUTCDate() + (number - 1) * 7 + 6)
    return end
  }
  const month = /^(\d{4})-(\d{2})$/.exec(period)
  if (month) return new Date(Date.UTC(Number(month[1]), Number(month[2]), 0))
  return null
}

/** Milliseconds in a week, for the compaction window. */
const WEEK_MS = 7 * 24 * 60 * 60 * 1000

/**
 * A short, stable fingerprint of a source document id (FNV-1a, 32 bits, 8 hex characters) so a compacted slot can
 * answer "was this document one of mine?" without keeping the full ids. A collision can only drop a late row.
 */
function fingerprint (value) {
  let hash = 0x811c9dc5
  const text = String(value)
  for (let i = 0; i < text.length; i++) {
    hash ^= text.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return hash.toString(16).padStart(8, '0')
}

/** Does a compacted slot's provenance cover this source document? */
function compactedHolds (slot, sourceDocId) {
  return slot.compacted === true && (slot.sourceKeys || []).includes(fingerprint(sourceDocId))
}

/**
 * Replace a settled slot's `sources` map with the cell it produces, keeping the cell (pure; `now` is injected).
 * Safe because aggregates store fold intermediates; a late row merges in (`foldIntoCompacted`) but `unfold` still refuses a delete.
 * Triggers: `afterWeeks` (week or month slots, never `current`) and `maxSources` (any slot, including `current`).
 */
function compact (digest, pipeline, { now = new Date(), afterWeeks, maxSources } = {}) {
  const inputsById = new Map((pipeline.inputs || []).map(input => [input.id, input]))
  const cutoff = typeof afterWeeks === 'number' ? now.getTime() - afterWeeks * WEEK_MS : null
  const slots = {}

  for (const [key, slot] of Object.entries(digest.contributions || {})) {
    if (slot.compacted) { slots[key] = slot; continue }

    const { period, inputId } = parseSlotKey(key)
    const sources = slot.sources || {}
    const count = Object.keys(sources).length

    const end = periodEndOf(period)
    const tooOld = cutoff !== null && end !== null && end.getTime() < cutoff
    const tooMany = typeof maxSources === 'number' && count > maxSources
    const input = inputsById.get(inputId)

    // An input the pipeline no longer declares has no aggregates to compute, so compacting it would
    // silently replace real rows with an empty cell. Leave it; `rollup` already skips it.
    if (!input || (!tooOld && !tooMany)) { slots[key] = slot; continue }

    const withIds = {}
    for (const [docId, entry] of Object.entries(sources)) withIds[docId] = { ...entry, docId }
    const values = {}
    for (const agg of input.aggregate || []) values[agg.as] = applyAggregate(agg, withIds)

    const compactedSlot = {
      period: slot.period,
      inputId: slot.inputId,
      teacherKey: slot.teacherKey,
      compacted: true,
      sourceCount: count,
      // Fingerprints, not ids: enough to recognise a late change to THIS slot, at about 1% of the
      // space the ids would cost. Sorted so two compactions of the same slot are byte-identical.
      sourceKeys: Object.keys(sources).map(fingerprint).sort(),
      values
    }
    if (slot.label !== undefined) compactedSlot.label = slot.label
    slots[key] = compactedSlot
  }

  return { ...digest, contributions: slots }
}

/**
 * Union the contributions of a document's conflicting branches (slot-keyed union is deterministic; a losing branch would otherwise vanish).
 */
function unionContributions (branches) {
  const slots = {}
  for (const branch of branches || []) {
    for (const [key, slot] of Object.entries((branch && branch.contributions) || {})) {
      const existing = slots[key]
      if (!existing) { slots[key] = { ...slot, sources: { ...slot.sources } }; continue }
      slots[key] = {
        ...existing,
        label: existing.label || slot.label,
        sources: { ...existing.sources, ...slot.sources }
      }
      if (slots[key].label === undefined) delete slots[key].label
    }
  }
  return slots
}

// ── rollup ───────────────────────────────────────────────────────────────────────────────────────

/**
 * Apply one allow-listed aggregate to a slot's source entries; all order-independent.
 * `avg` folds {sum, n} and divides at the end; `latestBy` takes the max of the source's own timestamp.
 */
function applyAggregate (agg, sources) {
  const entries = Object.values(sources || {})
  const valuesOf = ref => entries
    .map(entry => entry.values && entry.values[ref])
    .filter(value => value !== undefined && value !== null && value !== '')
  const numbersOf = ref => valuesOf(ref).map(Number).filter(Number.isFinite)

  switch (agg.fn) {
    case 'count':
      return agg.field ? valuesOf(agg.field).length : entries.length
    case 'sum':
      return numbersOf(agg.field).reduce((a, b) => a + b, 0)
    case 'min': {
      const nums = numbersOf(agg.field)
      return nums.length ? Math.min(...nums) : null
    }
    case 'max': {
      const nums = numbersOf(agg.field)
      return nums.length ? Math.max(...nums) : null
    }
    case 'avg': {
      const nums = numbersOf(agg.field)
      // The intermediate is {sum, n}, exposed so a coarser rollup can fold these without re-reading
      // the sources. `value` is null rather than NaN when nothing was collected.
      const sum = nums.reduce((a, b) => a + b, 0)
      return { sum, n: nums.length, value: nums.length ? sum / nums.length : null }
    }
    case 'distinctCount': {
      const distinct = new Set(valuesOf(agg.field).map(String))
      return distinct.size > DISTINCT_CAP
        ? { value: DISTINCT_CAP, approx: true }
        : { value: distinct.size, approx: false }
    }
    case 'rate': {
      const denominator = numbersOf(agg.denominator).reduce((a, b) => a + b, 0)
      const numerator = numbersOf(agg.numerator).reduce((a, b) => a + b, 0)
      return { numerator, denominator, value: denominator ? numerator / denominator : null }
    }
    case 'latestBy': {
      let best = null
      for (const entry of entries) {
        const at = Number(entry.values && entry.values[agg.field])
        if (!Number.isFinite(at)) continue
        // Break a timestamp tie on the source doc id so the result is independent of map enumeration order.
        if (!best || at > best.at || (at === best.at && entry.docId > best.docId)) {
          best = { at, value: entry.values[agg.value], docId: entry.docId }
        }
      }
      return best ? { at: best.at, value: best.value } : null
    }
    default:
      throw new DigestRefusal('unknown-aggregate-fn', agg.fn)
  }
}

/** Merge two aggregate results of the same fn — used to total teachers into the node. */
function mergeAggregate (agg, left, right) {
  if (left === undefined) return right
  if (right === undefined) return left
  switch (agg.fn) {
    case 'count':
    case 'sum':
      return (left || 0) + (right || 0)
    case 'min':
      return left === null ? right : right === null ? left : Math.min(left, right)
    case 'max':
      return left === null ? right : right === null ? left : Math.max(left, right)
    case 'avg': {
      const sum = left.sum + right.sum
      const n = left.n + right.n
      return { sum, n, value: n ? sum / n : null }
    }
    case 'distinctCount':
      // Upper bound: the two sets may overlap and the raw sets are not carried up. Marked approx so a
      // reader is never told a bound is a count.
      return { value: Math.min(left.value + right.value, DISTINCT_CAP), approx: true }
    case 'rate': {
      const numerator = left.numerator + right.numerator
      const denominator = left.denominator + right.denominator
      return { numerator, denominator, value: denominator ? numerator / denominator : null }
    }
    case 'latestBy':
      if (!left) return right
      if (!right) return left
      return right.at > left.at ? right : left
    default:
      throw new DigestRefusal('unknown-aggregate-fn', agg.fn)
  }
}

/**
 * The rollup, folded from `contributions`: pure, order-independent, `asOf` explicit (never `Date.now()`).
 * Shape: `{ node: { teachers, <inputId>: {...} }, teachers: [ { teacherKey, label, <inputId>: {...} } ] }`.
 */
/** Merge one computed cell into a container's `<inputId>.<period>`, aggregate by aggregate. */
function mergeInto (container, inputId, period, cell, input) {
  container[inputId] = container[inputId] || {}
  const existing = container[inputId][period] || {}
  for (const agg of input.aggregate || []) {
    existing[agg.as] = mergeAggregate(agg, existing[agg.as], cell[agg.as])
  }
  container[inputId][period] = existing
}

function rollup (contributions, pipeline, { asOf } = {}) {
  const inputsById = new Map((pipeline.inputs || []).map(input => [input.id, input]))
  const byTeacher = new Map()
  const node = { teachers: 0 }

  // Rolling windows: `rollingWeeks: [4]` publishes a `week4` cell (the last four ISO weeks, this one included).
  // Folded from the source rows, not the weekly answers (`distinctCount` would otherwise sum repeats); needs `asOf`.
  const windows = []
  for (const n of (asOf && pipeline.rollingWeeks) || []) {
    if (!Number.isInteger(n) || n < 2) continue
    const keys = new Set()
    const cursor = new Date(asOf.getTime())
    for (let i = 0; i < n; i++) {
      keys.add(isoWeekOf(cursor))
      cursor.setUTCDate(cursor.getUTCDate() - 7)
    }
    windows.push({ as: 'week' + n, keys })
  }
  const windowBags = new Map()

  // `rollingDays: [14]` publishes a `day14` cell: rows dated in the last 14 days, cut on each row's own instant (`on`).
  // Unioned by source id across dated slots; a row with no `on` is left out; a window reaching a compacted slot is not published (unknown, not guessed).
  const dayWindows = asOf
    ? dayWindowsOf(pipeline).map(n => ({ as: 'day' + n, from: asOf.getTime() - n * DAY_MS }))
    : []
  const dayBags = new Map()

  // Sorting the keys is what makes the fold independent of object enumeration order in the one place
  // it could otherwise leak: tie-breaks and array ordering.
  for (const key of Object.keys(contributions || {}).sort()) {
    const slot = contributions[key]
    const { period, inputId, teacherKey, subgroup } = parseSlotKey(key)
    const input = inputsById.get(inputId)
    if (!input) continue

    // Carry each source's own id into the aggregate so `latestBy` can break a timestamp tie
    // deterministically.
    const sources = {}
    for (const [docId, entry] of Object.entries(slot.sources || {})) {
      sources[docId] = { ...entry, docId }
    }

    // A compacted slot stores the cell it produced; recomputing from its (absent) sources would
    // report zero and make the digest look as though it had lost its history.
    let cell = {}
    if (slot.compacted) {
      cell = slot.values || {}
    } else {
      for (const agg of input.aggregate || []) {
        cell[agg.as] = applyAggregate(agg, sources)
      }
    }

    if (!byTeacher.has(teacherKey)) byTeacher.set(teacherKey, { teacherKey })
    const row = byTeacher.get(teacherKey)
    if (slot.label && !row.label) row.label = slot.label

    // `row.label` is first-wins over sorted slot keys, so a later input's label would never reach a reader;
    // keyed by input id here (the pipeline decides what each input labels with), leaving `row.label` unchanged.
    if (slot.label) {
      row.labels = row.labels || {}
      if (!row.labels[inputId]) row.labels[inputId] = slot.label
    }

    // The ungrouped totals are merged, never assigned: with `subgroupBy`, several slots share one (teacher, input, period).
    mergeInto(row, inputId, period, cell, input)
    mergeInto(node, inputId, period, cell, input)

    // Collect, don't aggregate: the window's answer is computed once, after every slot inside it has
    // been seen. Keyed by source document id, so two slots that differ only by subgroup union here
    // rather than counting their shared rows twice.
    for (const window of windows) {
      if (!window.keys.has(period)) continue
      const bagKey = [teacherKey, inputId, window.as].join('\u0000')
      let bag = windowBags.get(bagKey)
      if (!bag) windowBags.set(bagKey, bag = { teacherKey, inputId, as: window.as, sources: {}, cells: [] })
      if (slot.compacted) bag.cells.push(cell)
      else Object.assign(bag.sources, sources)
    }

    for (const window of period === 'current' ? [] : dayWindows) {
      const bagKey = [teacherKey, inputId, window.as].join('\u0000')
      let bag = dayBags.get(bagKey)
      if (!bag) dayBags.set(bagKey, bag = { teacherKey, inputId, as: window.as, sources: {}, unknowable: false })
      if (slot.compacted) {
        // `periodEndOf` is the period's LAST DAY at midnight; the period itself runs a day past it.
        const end = periodEndOf(period)
        if (!end || end.getTime() + DAY_MS > window.from) bag.unknowable = true
        continue
      }
      for (const [docId, entry] of Object.entries(sources)) {
        if (typeof entry.on === 'number' && entry.on > window.from) bag.sources[docId] = entry
      }
    }

    if (subgroup !== undefined) {
      for (const container of [node, row]) {
        container.subgroups = container.subgroups || {}
        container.subgroups[subgroup] = container.subgroups[subgroup] || {}
        mergeInto(container.subgroups[subgroup], inputId, period, cell, input)
      }
    }
  }

  // The window cells, published as an ordinary period once every slot has been seen; not extended to `subgroups` (no caller).
  for (const bag of windowBags.values()) {
    const input = inputsById.get(bag.inputId)
    if (!input) continue
    const cell = {}
    const hasSources = Object.keys(bag.sources).length > 0
    for (const agg of input.aggregate || []) {
      let value = hasSources ? applyAggregate(agg, bag.sources) : undefined
      // A compacted slot kept the cell it produced and dropped its sources, so its share of the
      // window can only be FOLDED — and a folded `distinctCount` is the upper bound it marks itself
      // with. A window that reaches back past the compaction horizon is approximate and says so.
      for (const old of bag.cells) value = mergeAggregate(agg, value, old[agg.as])
      if (value !== undefined) cell[agg.as] = value
    }
    const row = byTeacher.get(bag.teacherKey)
    if (row) mergeInto(row, bag.inputId, bag.as, cell, input)
    mergeInto(node, bag.inputId, bag.as, cell, input)
  }

  for (const bag of dayBags.values()) {
    const input = inputsById.get(bag.inputId)
    if (!input || bag.unknowable) continue
    const cell = {}
    for (const agg of input.aggregate || []) cell[agg.as] = applyAggregate(agg, bag.sources)
    const row = byTeacher.get(bag.teacherKey)
    if (row) mergeInto(row, bag.inputId, bag.as, cell, input)
    mergeInto(node, bag.inputId, bag.as, cell, input)
  }

  // The age histogram: how many entities' most recent event falls in each age band, computed after the slot loop.
  // Entities are the subgroups (their `latestBy` cells already merged across teachers). Bands, never a cutoff: the reader applies its own threshold against its own clock.
  for (const input of inputsById.values()) {
    const histo = input && input.ageHistogram
    if (!histo || !asOf) continue
    const bandMs = Number(histo.bandWeeks) * WEEK_MS
    const bands = Number(histo.bands)
    if (!Number.isFinite(bandMs) || bandMs <= 0 || !Number.isInteger(bands) || bands < 1) continue
    const excluded = histo.exclude && Array.isArray(histo.exclude.values)
      ? new Set(histo.exclude.values)
      : null

    /**
     * Counts entities per age band and writes the counts onto a container, one set per period.
     * @param {object} target the node or a teacher row that receives the histogram
     * @param {object[]} entities the child containers to age, taken from the node's subgroups
     */
    const tally = (target, entities) => {
      const byPeriod = {}
      for (const container of entities) {
        for (const [period, cell] of Object.entries(container[input.id] || {})) {
          // A period that held entities reports a tally, even an empty `{}`. An absent period means no entity reached this node.
          byPeriod[period] = byPeriod[period] || {}

          // Skips an entity whose `exclude.from` aggregate value is on the exclusion list, after the fold.
          if (excluded && excluded.has((cell[histo.exclude.from] || {}).value)) continue

          const latest = cell && cell[histo.from]
          const at = latest ? Number(latest.at) : NaN
          // A missing or non-positive instant counts in the `never` band.
          const index = Number.isFinite(at) && at > 0
            ? Math.floor(Math.max(0, asOf.getTime() - at) / bandMs)
            : null
          // The key is `never`, `b<index>`, or `over` for an entity past the last band.
          const key = index === null ? 'never' : index >= bands ? 'over' : 'b' + index

          // The optional second key: the `value` of another `latestBy` aggregate, through `canonicalKey` (device-written, becomes an object key).
          if (histo.by) {
            const outer = canonicalKey((cell[histo.by] || {}).value) || UNASSIGNED
            const nested = byPeriod[period][outer] = byPeriod[period][outer] || {}
            nested[key] = (nested[key] || 0) + 1
          } else {
            byPeriod[period][key] = (byPeriod[period][key] || 0) + 1
          }
        }
      }
      for (const [period, counts] of Object.entries(byPeriod)) {
        target[input.id] = target[input.id] || {}
        target[input.id][period] = target[input.id][period] || {}
        target[input.id][period][histo.as] = counts
      }
    }
    tally(node, Object.values(node.subgroups || {}))
    for (const row of byTeacher.values()) {
      tally(row, Object.keys(row.subgroups || {}).map(key => node.subgroups[key]).filter(Boolean))
    }
  }

  const teachers = [...byTeacher.values()].sort((a, b) => a.teacherKey < b.teacherKey ? -1 : 1)
  node.teachers = teachers.length

  if (asOf) {
    // Convenience aliases so a screen can ask for "this week" without knowing the key format. Derived,
    // never stored twice: the underlying period cells are the truth.
    const week = isoWeekOf(asOf)
    const month = monthOf(asOf)
    const alias = container => {
      for (const inputId of Object.keys(container)) {
        // `subgroups` is a map of containers, not a map of period cells. Walking it as though it
        // were would stamp `week` onto a subgroup name.
        if (inputId === 'subgroups') continue
        const cells = container[inputId]
        if (!cells || typeof cells !== 'object' || Array.isArray(cells)) continue
        if (cells[week]) cells.week = cells[week]
        if (cells[month]) cells.month = cells[month]
      }
      for (const inner of Object.values(container.subgroups || {})) alias(inner)
    }
    for (const container of [node, ...teachers]) alias(container)
  }

  return { node, teachers, meta: metaOf(pipeline) }
}

/**
 * What a reader needs to display a digest, taken from the definition (pure), so no reader holds a vocabulary.
 * Keyed `<inputId>` and `<inputId>.<as>`; an unlabelled one is absent, never `''` (a blank would render an empty caption).
 */
function metaOf (pipeline) {
  const labels = {}
  const order = []
  for (const input of (pipeline && pipeline.inputs) || []) {
    if (!input || !input.id) continue
    order.push(input.id)
    if (input.label) labels[input.id] = input.label
    for (const agg of input.aggregate || []) {
      if (agg && agg.as && agg.label) labels[input.id + '.' + agg.as] = agg.label
    }
    // A histogram band is also a displayed figure, but its `as` and band keys come from the second stage: keyed `<inputId>.<as>.<band>`.
    const histo = input.ageHistogram
    for (const [band, label] of Object.entries((histo && histo.labels) || {})) {
      if (histo.as && label) labels[input.id + '.' + histo.as + '.' + band] = label
    }
  }
  return { labels, order }
}

/**
 * Refuse a digest that has outgrown its ceiling.
 *
 * Refusing is the point. A digest that grows quietly is one that re-transfers megabytes to every
 * tablet on every change and is discovered in month four; a refusal is discovered in build step 3.
 */
function assertUnderMaxBytes (doc, maxDocBytes) {
  if (!maxDocBytes) return doc
  const bytes = Buffer.byteLength(JSON.stringify(doc), 'utf8')
  if (bytes > maxDocBytes) {
    throw new DigestRefusal('digest-too-large', { _id: doc._id, bytes, maxDocBytes })
  }
  return doc
}

module.exports = {
  SCHEMA_VERSION,
  DISTINCT_CAP,
  UNASSIGNED,
  NO_LOCATION_NODE_ID,
  DigestRefusal,
  canonicalKey,
  canonicalSourceDocId,
  digestDocId,
  isoWeekOf,
  monthOf,
  instantOf,
  periodsOf,
  periodClassOf,
  readField,
  WHERE_OPERATORS,
  matchesClause,
  matchesWhere,
  matchesInput,
  fieldsOf,
  nodesFor,
  teacherKeyOf,
  subgroupOf,
  slotKey,
  parseSlotKey,
  compactedHolds,
  resolve,
  emptyDigest,
  fold,
  unfold,
  prune,
  periodEndOf,
  fingerprint,
  compact,
  unionContributions,
  applyAggregate,
  mergeAggregate,
  rollup,
  assertUnderMaxBytes
}
