/**
 * The integration digest contract: `shared/integration/digest.js`.
 *
 * Lives under `server/src/` because jest's `rootDir` restricts discovery, not imports.
 * Boundaries get their own cases throughout: every silent-failure mode here is one.
 */

const {
  DISTINCT_CAP,
  UNASSIGNED,
  DigestRefusal,
  canonicalKey,
  digestDocId,
  isoWeekOf,
  monthOf,
  instantOf,
  periodsOf,
  periodClassOf,
  readField,
  matchesClause,
  matchesWhere,
  matchesInput,
  fieldsOf,
  nodesFor,
  teacherKeyOf,
  slotKey,
  parseSlotKey,
  resolve,
  emptyDigest,
  fold,
  unfold,
  prune,
  compact,
  compactedHolds,
  periodEndOf,
  unionContributions,
  applyAggregate,
  rollup,
  assertUnderMaxBytes
} = require('../../../../shared/integration/digest.js')

const LEVELS = ['Region', 'District', 'School']

/** A usage-log row as Teach writes it: answers in items[].inputs[], not at document level. */
const usageDoc = (overrides = {}) => ({
  _id: 'usage-1',
  _rev: '1-a',
  collection: 'TangyFormResponse',
  type: 'usage-log',
  timestamp: Date.UTC(2026, 8, 15, 10, 0, 0),
  location: { Region: 'TZ52', District: 'D1', School: 'S1', teacher: 'T-01' },
  items: [ { inputs: [
    { name: 'type', value: 'session' },
    { name: 'seconds', value: 120 },
    { name: 'localDate', value: '2026-09-15' },
    { name: 'teacherName', value: 'Asha' }
  ] } ],
  ...overrides
})

const PIPELINE = {
  id: 'coach-school-digest',
  locationLevels: LEVELS,
  correlate: { by: 'location', levels: ['School', 'District'] },
  partitionBy: { by: 'location', level: 'teacher', fallback: 'createdBy', labelField: 'input:teacherName' },
  periods: ['current', 'week', 'month'],
  retain: { week: 8, month: 12 },
  inputs: [
    {
      id: 'usage',
      match: { 'doc:type': 'usage-log' },
      where: { 'input:type': 'session' },
      aggregate: [
        { fn: 'count', as: 'n' },
        { fn: 'sum', field: 'input:seconds', as: 'seconds' },
        { fn: 'distinctCount', field: 'input:localDate', as: 'days' }
      ]
    }
  ]
}

describe('canonicalKey -- key hygiene is an isolation control', () => {

  // ADMIT first, always. A validator that only ever refuses passes every isolation test ever written.
  it('accepts an ordinary node id and a teacher key', () => {
    expect(canonicalKey('12210175')).toBe('12210175')
    expect(canonicalKey('T-0197')).toBe('T-0197')
    expect(canonicalKey('a.b_c-d')).toBe('a.b_c-d')
  })

  it('trims surrounding whitespace so "T-01 " and "T-01" are one teacher', () => {
    expect(canonicalKey('  T-01\t')).toBe('T-01')
  })

  it('keeps case -- splitting is safe, merging two people into one digest is not', () => {
    expect(canonicalKey('t-0197')).toBe('t-0197')
    expect(canonicalKey('T-0197')).not.toBe(canonicalKey('t-0197'))
  })

  // BOUNDARY: the pattern is {1,64}.
  it('accepts exactly 1 and exactly 64 characters, and refuses 0 and 65', () => {
    expect(canonicalKey('a')).toBe('a')
    expect(canonicalKey('a'.repeat(64))).toBe('a'.repeat(64))
    expect(canonicalKey('')).toBeNull()
    expect(canonicalKey('a'.repeat(65))).toBeNull()
  })

  it('refuses traversal -- finding 48s exact shape', () => {
    expect(canonicalKey('../_security')).toBeNull()
    expect(canonicalKey('..')).toBeNull()
    expect(canonicalKey('a/b')).toBeNull()
    expect(canonicalKey('a%2Fb')).toBeNull()
  })

  // - Callers template the result into object keys too (`rollup` subgroups), so `__proto__` must be refused here, in the one function all key paths use.
  it('refuses the three names that address an object prototype rather than a key', () => {
    expect(canonicalKey('__proto__')).toBeNull()
    expect(canonicalKey('constructor')).toBeNull()
    expect(canonicalKey('prototype')).toBeNull()
    // Neighbours stay legal: the rule names three strings, it does not outlaw underscores.
    expect(canonicalKey('__proto')).toBe('__proto')
    expect(canonicalKey('proto__')).toBe('proto__')
    expect(canonicalKey('constructors')).toBe('constructors')
  })

  it('refuses a non-string rather than stringifying it, so a Mango operator cannot ride in', () => {
    expect(canonicalKey({ $ne: null })).toBeNull()
    expect(canonicalKey(['T-01'])).toBeNull()
    expect(canonicalKey(12210175)).toBeNull()
    expect(canonicalKey(null)).toBeNull()
    expect(canonicalKey(undefined)).toBeNull()
  })
})

describe('digestDocId', () => {

  it('builds digest:<level>:<node>', () => {
    expect(digestDocId('School', '12210175')).toBe('digest:School:12210175')
  })

  it('cannot be made to start with an underscore, whatever the segments say', () => {
    expect(digestDocId('School', '_design')).toBe('digest:School:_design')
  })

  it('refuses an unsafe level and an unsafe node id, distinguishably', () => {
    expect(() => digestDocId('../x', 'S1')).toThrow(DigestRefusal)
    try { digestDocId('School', '../_security') } catch (e) { expect(e.reason).toBe('unsafe-node-id') }
    try { digestDocId('../x', 'S1') } catch (e) { expect(e.reason).toBe('unsafe-level') }
  })
})

describe('periods', () => {

  // BOUNDARY: ISO week 1 is the week containing the first Thursday, so it can start in the previous
  // calendar year and week 53 can run into the next one. Getting this wrong misfiles a whole week.
  it('puts 2025-12-29 (Monday) and 2026-01-01 (Thursday) both in 2026-W01', () => {
    expect(isoWeekOf(new Date('2025-12-29T00:00:00Z'))).toBe('2026-W01')
    expect(isoWeekOf(new Date('2026-01-01T00:00:00Z'))).toBe('2026-W01')
    expect(isoWeekOf(new Date('2026-01-04T00:00:00Z'))).toBe('2026-W01')
  })

  it('puts 2027-01-03 (Sunday) in 2026-W53 and 2027-01-04 (Monday) in 2027-W01', () => {
    expect(isoWeekOf(new Date('2026-12-31T00:00:00Z'))).toBe('2026-W53')
    expect(isoWeekOf(new Date('2027-01-03T00:00:00Z'))).toBe('2026-W53')
    expect(isoWeekOf(new Date('2027-01-04T00:00:00Z'))).toBe('2027-W01')
  })

  it('zero-pads, so the keys sort lexically in calendar order', () => {
    expect(isoWeekOf(new Date('2026-02-02T00:00:00Z'))).toBe('2026-W06')
    expect(monthOf(new Date('2026-02-02T00:00:00Z'))).toBe('2026-02')
    expect(['2026-W37', '2026-W06', '2027-W01'].sort()).toEqual(['2026-W06', '2026-W37', '2027-W01'])
  })

  it('prefers the rows own localDate over any timezone reasoning', () => {
    // 22:00 UTC on the 15th with a +180 offset would be the 16th; localDate says the 15th and wins.
    const doc = usageDoc({ timestamp: Date.UTC(2026, 8, 15, 22, 0, 0) })
    expect(instantOf(doc, { tzOffsetMinutes: 180 }).toISOString()).toBe('2026-09-15T00:00:00.000Z')
  })

  // BOUNDARY: the offset is what moves a late-evening row into the next local day.
  it('falls back to the epoch timestamp shifted by the install offset', () => {
    const doc = usageDoc({ items: [], timestamp: Date.UTC(2026, 8, 15, 22, 0, 0) })
    expect(instantOf(doc, { tzOffsetMinutes: 0 }).toISOString()).toBe('2026-09-15T22:00:00.000Z')
    expect(instantOf(doc, { tzOffsetMinutes: 180 }).toISOString()).toBe('2026-09-16T01:00:00.000Z')
  })

  it('accepts a stringified epoch, because tangerineModifiedOn is one', () => {
    const doc = usageDoc({ items: [], timestamp: String(Date.UTC(2026, 8, 15)) })
    expect(instantOf(doc).toISOString()).toBe('2026-09-15T00:00:00.000Z')
  })

  it('refuses an undatable document rather than guessing a week', () => {
    expect(() => instantOf({ _id: 'x', items: [] })).toThrow(DigestRefusal)
    expect(() => instantOf({ _id: 'x', items: [], timestamp: 'not-a-number' })).toThrow(DigestRefusal)
  })

  it('emits only the periods the pipeline asked for', () => {
    expect(periodsOf(usageDoc(), { periods: ['current'] })).toEqual(['current'])
    expect(periodsOf(usageDoc(), { periods: ['week'] })).toEqual(['2026-W38'])
    expect(periodsOf(usageDoc(), PIPELINE)).toEqual(['current', '2026-W38', '2026-09'])
  })

  it('needs no date at all when only `current` is wanted', () => {
    expect(periodsOf({ _id: 'x', items: [] }, { periods: ['current'] })).toEqual(['current'])
  })

  it('classifies a period key by its shape', () => {
    expect(periodClassOf('current')).toBe('current')
    expect(periodClassOf('2026-W38')).toBe('week')
    expect(periodClassOf('2026-09')).toBe('month')
  })
})

describe('field access', () => {

  it('reads a flat input by name and a dotted document path', () => {
    expect(readField(usageDoc(), 'input:seconds')).toBe(120)
    expect(readField(usageDoc(), 'doc:location.School')).toBe('S1')
    expect(readField(usageDoc(), 'type')).toBe('usage-log')   // bare ref defaults to the doc namespace
  })

  it('returns undefined rather than throwing for anything absent', () => {
    expect(readField(usageDoc(), 'input:nope')).toBeUndefined()
    expect(readField(usageDoc(), 'doc:a.b.c.d')).toBeUndefined()
    expect(readField({ _id: 'x' }, 'input:seconds')).toBeUndefined()
    expect(readField(null, 'input:seconds')).toBeUndefined()
  })

  it('matches on match AND where, and refuses a mismatch in either', () => {
    const input = PIPELINE.inputs[0]
    expect(matchesInput(usageDoc(), input)).toBe(true)
    expect(matchesInput(usageDoc({ type: 'student-log' }), input)).toBe(false)
    expect(matchesInput(usageDoc({ items: [{ inputs: [{ name: 'type', value: 'heartbeat' }] }] }), input)).toBe(false)
  })

  it('ANDs the pipeline-wide where with the inputs own clauses', () => {
    const input = PIPELINE.inputs[0]
    expect(matchesInput(usageDoc(), input, { 'doc:location.School': 'S1' })).toBe(true)
    expect(matchesInput(usageDoc(), input, { 'doc:location.School': 'S2' })).toBe(false)
    // A pipeline-wide clause cannot RESCUE a document the input itself rejects.
    expect(matchesInput(usageDoc({ type: 'student-log' }), input, { 'doc:type': 'student-log' })).toBe(false)
  })

  it('collects every field an inputs aggregates read, deduped, and none for a bare count', () => {
    expect(fieldsOf(PIPELINE.inputs[0]).sort()).toEqual(['input:localDate', 'input:seconds'])
    expect(fieldsOf({ aggregate: [{ fn: 'count', as: 'n' }] })).toEqual([])
    expect(fieldsOf({ aggregate: [{ fn: 'rate', numerator: 'input:p', denominator: 'input:t', as: 'r' }] }))
      .toEqual(['input:p', 'input:t'])
  })
})

describe('where operators -- a filter must never widen into a wildcard', () => {

  const on = (want, value) => matchesClause(value, want)

  it('keeps a bare value as exact equality, including the falsy ones', () => {
    expect(on('session', 'session')).toBe(true)
    expect(on('session', 'Session')).toBe(false)
    expect(on(0, 0)).toBe(true)
    expect(on(0, '0')).toBe(false)          // no coercion: '0' and 0 are different answers
    expect(on(false, false)).toBe(true)
    expect(on(null, null)).toBe(true)
    expect(on('x', undefined)).toBe(false)  // a missing field matches nothing
  })

  it('handles $eq / $ne / $in / $nin', () => {
    expect(on({ $eq: 'session' }, 'session')).toBe(true)
    expect(on({ $ne: 'session' }, 'heartbeat')).toBe(true)
    expect(on({ $ne: 'session' }, 'session')).toBe(false)
    expect(on({ $ne: 'session' }, undefined)).toBe(true)  // absent is not equal to anything
    expect(on({ $in: ['session', 'sync'] }, 'sync')).toBe(true)
    expect(on({ $in: ['session'] }, 'heartbeat')).toBe(false)
    expect(on({ $in: [] }, 'session')).toBe(false)        // an empty list admits nothing
    expect(on({ $nin: ['session'] }, 'heartbeat')).toBe(true)
    expect(on({ $nin: ['session'] }, 'session')).toBe(false)
  })

  it('fails CLOSED when $in or $nin is handed something that is not a list', () => {
    // An author error, and the safe direction is to match nothing: a filter that admits no document is
    // visible on the first run, whereas one that admits every document is exactly the leak this guards.
    expect(on({ $in: 'session' }, 'session')).toBe(false)
    expect(on({ $nin: 'session' }, 'heartbeat')).toBe(false)
  })

  it('orders numbers and strings, boundary INCLUSIVE only for $gte / $lte', () => {
    expect(on({ $gt: 60 }, 61)).toBe(true)
    expect(on({ $gt: 60 }, 60)).toBe(false)
    expect(on({ $gte: 60 }, 60)).toBe(true)
    expect(on({ $lt: 60 }, 59)).toBe(true)
    expect(on({ $lt: 60 }, 60)).toBe(false)
    expect(on({ $lte: 60 }, 60)).toBe(true)
    expect(on({ $gte: 0 }, 0)).toBe(true)           // zero is a value, not an absence
    expect(on({ $gte: '2026-09-01', $lte: '2026-09-30' }, '2026-09-15')).toBe(true)
    expect(on({ $gte: '2026-09-01', $lte: '2026-09-30' }, '2026-10-01')).toBe(false)
    expect(on({ $gte: '2026-09-01', $lte: '2026-09-30' }, '2026-09-30')).toBe(true)
  })

  it('treats a missing field or a type mismatch as no-match, NOT as a refusal', () => {
    // A range over a field some legitimate source rows lack is normal; JS `>` across types answers
    // confidently and wrongly ('10' > 9 is false), so neither side may be compared blind.
    expect(on({ $gt: 60 }, undefined)).toBe(false)
    expect(on({ $gt: 60 }, null)).toBe(false)
    expect(on({ $gt: 60 }, '120')).toBe(false)
    expect(on({ $gt: '2026-01-01' }, 20260102)).toBe(false)
    expect(on({ $gt: 60 }, true)).toBe(false)
  })

  it('handles $exists in both directions', () => {
    expect(on({ $exists: true }, 0)).toBe(true)
    expect(on({ $exists: true }, null)).toBe(true)   // present and null is still present
    expect(on({ $exists: true }, undefined)).toBe(false)
    expect(on({ $exists: false }, undefined)).toBe(true)
    expect(on({ $exists: false }, 0)).toBe(false)
  })

  it('ANDs every operator inside one clause', () => {
    expect(on({ $gte: 60, $lte: 300, $ne: 120 }, 180)).toBe(true)
    expect(on({ $gte: 60, $lte: 300, $ne: 120 }, 120)).toBe(false)
    expect(on({ $gte: 60, $lte: 300 }, 301)).toBe(false)
  })

  it('REFUSES an unrecognised operator rather than matching everything', () => {
    // The load-bearing case. A typo that fell through as "matched" would turn a filter into a wildcard
    // with no error and no log line -- the same silent shape as `filterByLocation: false`.
    expect(() => on({ $regex: '^ses' }, 'session')).toThrow(DigestRefusal)
    expect(() => on({ $elemMatch: { a: 1 } }, ['a'])).toThrow(/unsupported-where-operator/)
    expect(() => on({ $gte: 60, $nope: 1 }, 120)).toThrow(/unsupported-where-operator/)
  })

  it('REFUSES an object that is not an operator clause', () => {
    expect(() => on({}, 'session')).toThrow(/unsupported-where-value/)
    expect(() => on({ seconds: 120 }, 120)).toThrow(/unsupported-where-value/)
    expect(() => on({ $gte: 60, seconds: 120 }, 120)).toThrow(/unsupported-where-value/)
  })

  it('compares an ARRAY want by identity, so it never silently matches', () => {
    // `['a','b']` as a bare want is almost always a mis-typed `$in`; it must be false, never true.
    expect(on(['session'], ['session'])).toBe(false)
  })

  it('reads both namespaces through matchesWhere, and an empty clause admits everything', () => {
    expect(matchesWhere(usageDoc(), { 'input:seconds': { $gte: 60 }, 'doc:type': 'usage-log' })).toBe(true)
    expect(matchesWhere(usageDoc(), { 'input:seconds': { $gt: 120 } })).toBe(false)
    expect(matchesWhere(usageDoc(), {})).toBe(true)
    expect(matchesWhere(usageDoc(), undefined)).toBe(true)
  })

  it('resolve drops a document the pipeline-wide where rejects, and keeps one it admits', () => {
    const scoped = { ...PIPELINE, where: { 'input:seconds': { $gte: 60 } } }
    expect(resolve(usageDoc(), scoped).length).toBeGreaterThan(0)
    const short = usageDoc({ items: [{ inputs: [
      { name: 'type', value: 'session' }, { name: 'seconds', value: 5 }
    ] }] })
    expect(resolve(short, scoped)).toEqual([])
  })

  it('resolve DEAD-LETTERS a malformed clause instead of processing the change', () => {
    const broken = { ...PIPELINE, where: { 'doc:type': { $regex: 'usage' } } }
    expect(() => resolve(usageDoc(), broken)).toThrow(DigestRefusal)
  })
})

describe('nodesFor -- the delivery axis', () => {

  it('stamps the FULL ancestry at each configured level', () => {
    expect(nodesFor({ Region: 'TZ52', District: 'D1', School: 'S1' }, LEVELS, ['School', 'District']))
      .toEqual([
        { level: 'School', nodeId: 'S1', location: { Region: 'TZ52', District: 'D1', School: 'S1' } },
        { level: 'District', nodeId: 'D1', location: { Region: 'TZ52', District: 'D1' } }
      ])
  })

  it('SKIPS a level the document has no value for -- a doc collected above school is not an error', () => {
    expect(nodesFor({ Region: 'TZ52', District: 'D1' }, LEVELS, ['School', 'District']))
      .toEqual([{ level: 'District', nodeId: 'D1', location: { Region: 'TZ52', District: 'D1' } }])
  })

  it('refuses a node whose ancestry has a GAP rather than stamping a partial path', () => {
    // A partial path silently narrows the pull clause: no coach matches, and nothing says so.
    expect(nodesFor({ Region: 'TZ52', School: 'S1' }, LEVELS, ['School'])).toEqual([])
  })

  it('refuses a level that is not on the location list at all', () => {
    expect(() => nodesFor({ Region: 'TZ52' }, LEVELS, ['Ward'])).toThrow(DigestRefusal)
  })

  it('drops a node id that would not survive key hygiene', () => {
    expect(nodesFor({ Region: 'TZ52', District: 'D1', School: '../_security' }, LEVELS, ['School'])).toEqual([])
  })
})

describe('teacherKeyOf -- teachers are rows, never keys', () => {

  it('prefers the teacher-level location node', () => {
    expect(teacherKeyOf(usageDoc(), PIPELINE.partitionBy)).toBe('T-01')
  })

  it('falls back to the user-profile id when the list has no teacher level', () => {
    const doc = usageDoc({ location: { Region: 'TZ52', District: 'D1', School: 'S1' }, createdBy: 'user-profile-9' })
    expect(teacherKeyOf(doc, PIPELINE.partitionBy)).toBe('user-profile-9')
  })

  it('lands on `unassigned` rather than dropping the row entirely', () => {
    const doc = usageDoc({ location: { Region: 'TZ52', District: 'D1', School: 'S1' } })
    expect(teacherKeyOf(doc, PIPELINE.partitionBy)).toBe(UNASSIGNED)
    expect(teacherKeyOf(doc, {})).toBe(UNASSIGNED)
  })

  it('refuses an unsafe teacher value instead of templating it', () => {
    const doc = usageDoc({ location: { Region: 'TZ52', District: 'D1', School: 'S1', teacher: '../x' }, createdBy: null })
    expect(teacherKeyOf(doc, PIPELINE.partitionBy)).toBe(UNASSIGNED)
  })
})

describe('resolve', () => {

  it('produces one contribution per (node x period) for a matching document', () => {
    const contributions = resolve(usageDoc(), PIPELINE)
    expect(contributions.length).toBe(6)     // 2 levels x 3 periods
    expect(contributions.map(c => c.slotKey)).toEqual([
      'coach-school-digest:current:usage:T-01', 'coach-school-digest:2026-W38:usage:T-01', 'coach-school-digest:2026-09:usage:T-01',
      'coach-school-digest:current:usage:T-01', 'coach-school-digest:2026-W38:usage:T-01', 'coach-school-digest:2026-09:usage:T-01'
    ])
    expect(contributions[0].source).toEqual({
      docId: 'usage-1', rev: '1-a', values: { 'input:seconds': 120, 'input:localDate': '2026-09-15' }
    })
    expect(contributions[0].label).toBe('Asha')
  })

  it('returns [] for a document that matches no input -- the normal case for most of a feed', () => {
    expect(resolve(usageDoc({ type: 'attendance' }), PIPELINE)).toEqual([])
  })

  it('refuses an unsafe document id', () => {
    expect(() => resolve(usageDoc({ _id: '../_security' }), PIPELINE)).toThrow(DigestRefusal)
    expect(() => resolve(usageDoc({ _id: 'a/b' }), PIPELINE)).toThrow(DigestRefusal)
    expect(() => resolve(usageDoc({ _id: '_design/x' }), PIPELINE)).toThrow(DigestRefusal)
  })

  // - The 64-char key cap applies to values templated into a document id, not to source doc ids (student-log ids run ~95 chars).
  it('ADMITS a real 95-character student-log id -- the key length cap is not the source-id rule', () => {
    const id = 'student-log_fe073ac7-49f1-4ee6-95a7-9d26e9c93d05_form-52ea0c44-326b-4faf-8cd7-3bf313da7e5c_section_dec_v1_1'
    expect(id.length).toBeGreaterThan(64)
    const contributions = resolve(usageDoc({ _id: id }), PIPELINE)
    expect(contributions.length).toBe(6)
    expect(contributions[0].source.docId).toBe(id)
  })

  // - Interest first, then validity: only a document some input wants is held to the location rule,
  // so unwanted docs (roster runs, profiles) do not bury real failures in dead letters.
  it('IGNORES a non-matching document that has no location, rather than dead-lettering it', () => {
    expect(resolve(usageDoc({ type: 'roster-run', location: undefined }), PIPELINE)).toEqual([])
    expect(resolve({ _id: 'roster-run:abc', type: 'roster-run' }, PIPELINE)).toEqual([])
  })

  // BOUNDARY: a usage row with `complete: false` carries no `seconds`. Storing undefined would make
  // `sum` produce NaN for the whole slot.
  it('omits an absent, null or empty field rather than storing a hole', () => {
    const doc = usageDoc({ items: [{ inputs: [
      { name: 'type', value: 'session' },
      { name: 'seconds', value: undefined },
      { name: 'localDate', value: '' }
    ] }] })
    expect(resolve(doc, PIPELINE)[0].source.values).toEqual({})
  })

  it('keeps a zero, which is a real measurement', () => {
    const doc = usageDoc({ items: [{ inputs: [
      { name: 'type', value: 'session' }, { name: 'seconds', value: 0 }, { name: 'localDate', value: '2026-09-15' }
    ] }] })
    expect(resolve(doc, PIPELINE)[0].source.values['input:seconds']).toBe(0)
  })
})

describe('fold / unfold / prune', () => {

  const base = () => emptyDigest('School', 'S1', { Region: 'TZ52', District: 'D1', School: 'S1' }, 'svc')
  const contribution = (docId, values, slotKey = 'coach-school-digest:current:usage:T-01') => ({
    slotKey, period: slotKey.split(':')[1], inputId: 'usage', teacherKey: 'T-01', label: 'Asha',
    source: { docId, rev: '1-a', values }
  })

  it('is idempotent: the same source applied twice leaves one entry', () => {
    let d = fold(base(), contribution('usage-1', { 'input:seconds': 120 }), { at: 't0' })
    d = fold(d, contribution('usage-1', { 'input:seconds': 120 }), { at: 't1' })
    expect(Object.keys(d.contributions['coach-school-digest:current:usage:T-01'].sources)).toEqual(['usage-1'])
  })

  it('accumulates distinct sources into the same slot', () => {
    let d = fold(base(), contribution('usage-1', { 'input:seconds': 120 }), { at: 't0' })
    d = fold(d, contribution('usage-2', { 'input:seconds': 60 }), { at: 't0' })
    expect(Object.keys(d.contributions['coach-school-digest:current:usage:T-01'].sources).sort()).toEqual(['usage-1', 'usage-2'])
  })

  it('never overwrites a real label with an absent one', () => {
    let d = fold(base(), contribution('usage-1', {}), { at: 't0' })
    const unlabelled = { ...contribution('usage-2', {}), label: undefined }
    d = fold(d, unlabelled, { at: 't0' })
    expect(d.contributions['coach-school-digest:current:usage:T-01'].label).toBe('Asha')
  })

  it('mutates nothing it is given', () => {
    const original = base()
    const snapshot = JSON.stringify(original)
    fold(original, contribution('usage-1', {}), { at: 't0' })
    expect(JSON.stringify(original)).toBe(snapshot)
  })

  it('unfold removes one source everywhere and DROPS a slot it empties', () => {
    let d = fold(base(), contribution('usage-1', {}), { at: 't0' })
    d = fold(d, contribution('usage-1', {}, 'coach-school-digest:2026-W38:usage:T-01'), { at: 't0' })
    d = fold(d, contribution('usage-2', {}), { at: 't0' })
    d = unfold(d, 'usage-1')
    expect(Object.keys(d.contributions)).toEqual(['coach-school-digest:current:usage:T-01'])
    expect(Object.keys(d.contributions['coach-school-digest:current:usage:T-01'].sources)).toEqual(['usage-2'])
  })

  it('unfold is a no-op for a source that was never folded in', () => {
    const d = fold(base(), contribution('usage-1', {}), { at: 't0' })
    expect(unfold(d, 'usage-99').contributions).toEqual(d.contributions)
  })

  // BOUNDARY: retain is a count of DISTINCT periods, not of slots. Exactly N is kept, N+1 is not.
  it('prune keeps exactly the newest N weeks and N months', () => {
    let d = base()
    for (const week of ['2026-W34', '2026-W35', '2026-W36', '2026-W37']) {
      d = fold(d, contribution('u', {}, `coach-school-digest:${week}:usage:T-01`), { at: 't0' })
    }
    for (const month of ['2026-06', '2026-07', '2026-08']) {
      d = fold(d, contribution('u', {}, `coach-school-digest:${month}:usage:T-01`), { at: 't0' })
    }
    d = fold(d, contribution('u', {}, 'coach-school-digest:current:usage:T-01'), { at: 't0' })
    const pruned = prune(d, { week: 2, month: 1 })
    expect(Object.keys(pruned.contributions).sort()).toEqual([
      'coach-school-digest:2026-08:usage:T-01', 'coach-school-digest:2026-W36:usage:T-01', 'coach-school-digest:2026-W37:usage:T-01', 'coach-school-digest:current:usage:T-01'
    ])
  })

  it('prune never drops `current`, and keeps everything when no retention is declared', () => {
    let d = fold(base(), contribution('u', {}, 'coach-school-digest:current:usage:T-01'), { at: 't0' })
    d = fold(d, contribution('u', {}, 'coach-school-digest:2020-W01:usage:T-01'), { at: 't0' })
    expect(Object.keys(prune(d, { week: 0 }).contributions)).toEqual(['coach-school-digest:current:usage:T-01'])
    expect(Object.keys(prune(d, {}).contributions).length).toBe(2)
  })

  it('prune ranks weeks across a year boundary by the key, not by insertion', () => {
    let d = base()
    for (const week of ['2027-W01', '2026-W52', '2026-W53']) {
      d = fold(d, contribution('u', {}, `coach-school-digest:${week}:usage:T-01`), { at: 't0' })
    }
    expect(Object.keys(prune(d, { week: 2 }).contributions).sort())
      .toEqual(['coach-school-digest:2026-W53:usage:T-01', 'coach-school-digest:2027-W01:usage:T-01'])
  })

  it('unions the contributions of conflicting branches, slot by slot and source by source', () => {
    const left = fold(base(), contribution('usage-1', { 'input:seconds': 120 }), { at: 't0' })
    const right = fold(base(), contribution('usage-2', { 'input:seconds': 60 }), { at: 't0' })
    const other = fold(base(), contribution('usage-3', {}, 'coach-school-digest:2026-W38:usage:T-01'), { at: 't0' })
    const merged = unionContributions([left, right, other])
    expect(Object.keys(merged).sort()).toEqual(['coach-school-digest:2026-W38:usage:T-01', 'coach-school-digest:current:usage:T-01'])
    expect(Object.keys(merged['coach-school-digest:current:usage:T-01'].sources).sort()).toEqual(['usage-1', 'usage-2'])
  })
})

describe('aggregates -- every one order-independent by construction', () => {

  const sources = {
    a: { docId: 'a', values: { n: 4, d: '2026-09-15', t: 100, num: 3, den: 4 } },
    b: { docId: 'b', values: { n: 6, d: '2026-09-15', t: 300, num: 1, den: 4 } },
    c: { docId: 'c', values: { d: '2026-09-16', t: 200 } }
  }

  it('counts entries, or non-empty values of a named field', () => {
    expect(applyAggregate({ fn: 'count' }, sources)).toBe(3)
    expect(applyAggregate({ fn: 'count', field: 'n' }, sources)).toBe(2)
  })

  it('sums, mins and maxes, skipping missing values', () => {
    expect(applyAggregate({ fn: 'sum', field: 'n' }, sources)).toBe(10)
    expect(applyAggregate({ fn: 'min', field: 'n' }, sources)).toBe(4)
    expect(applyAggregate({ fn: 'max', field: 'n' }, sources)).toBe(6)
  })

  it('returns null, not NaN or Infinity, when nothing was collected', () => {
    expect(applyAggregate({ fn: 'sum', field: 'zz' }, sources)).toBe(0)
    expect(applyAggregate({ fn: 'min', field: 'zz' }, sources)).toBeNull()
    expect(applyAggregate({ fn: 'max', field: 'zz' }, sources)).toBeNull()
    expect(applyAggregate({ fn: 'avg', field: 'zz' }, sources)).toEqual({ sum: 0, n: 0, value: null })
  })

  // The one aggregate whose intermediate MUST NOT be the answer. Folding pre-averaged numbers is
  // wrong, so the slot carries {sum, n}.
  it('avg carries {sum, n} beside the value', () => {
    expect(applyAggregate({ fn: 'avg', field: 'n' }, sources)).toEqual({ sum: 10, n: 2, value: 5 })
  })

  it('distinctCount counts the set, not the rows', () => {
    expect(applyAggregate({ fn: 'distinctCount', field: 'd' }, sources)).toEqual({ value: 2, approx: false })
  })

  // BOUNDARY: exactly at the cap is exact; one past it is marked approx rather than growing.
  it('distinctCount is exact at the cap and approx one past it', () => {
    const many = n => Object.fromEntries(
      Array.from({ length: n }, (_, i) => [`s${i}`, { docId: `s${i}`, values: { d: `v${i}` } }]))
    expect(applyAggregate({ fn: 'distinctCount', field: 'd' }, many(DISTINCT_CAP)))
      .toEqual({ value: DISTINCT_CAP, approx: false })
    expect(applyAggregate({ fn: 'distinctCount', field: 'd' }, many(DISTINCT_CAP + 1)))
      .toEqual({ value: DISTINCT_CAP, approx: true })
  })

  it('rate keeps numerator and denominator, and refuses to divide by zero', () => {
    expect(applyAggregate({ fn: 'rate', numerator: 'num', denominator: 'den' }, sources))
      .toEqual({ numerator: 4, denominator: 8, value: 0.5 })
    expect(applyAggregate({ fn: 'rate', numerator: 'num', denominator: 'zz' }, sources))
      .toEqual({ numerator: 4, denominator: 0, value: null })
  })

  it('latestBy resolves by the SOURCES own timestamp, not by arrival order', () => {
    const agg = { fn: 'latestBy', field: 't', value: 'n' }
    const forward = applyAggregate(agg, sources)
    const reversed = applyAggregate(agg, Object.fromEntries(Object.entries(sources).reverse()))
    expect(forward).toEqual({ at: 300, value: 6 })
    expect(reversed).toEqual(forward)
  })

  it('latestBy breaks a timestamp tie on the source id, so it is still deterministic', () => {
    const tied = {
      a: { docId: 'a', values: { t: 100, n: 1 } },
      b: { docId: 'b', values: { t: 100, n: 2 } }
    }
    const agg = { fn: 'latestBy', field: 't', value: 'n' }
    expect(applyAggregate(agg, tied)).toEqual(applyAggregate(agg, { b: tied.b, a: tied.a }))
    expect(applyAggregate(agg, tied).value).toBe(2)
  })

  it('refuses an aggregate function that is not on the allow-list', () => {
    expect(() => applyAggregate({ fn: 'eval' }, sources)).toThrow(DigestRefusal)
  })
})

describe('rollup -- THE invariant', () => {

  const slot = (sources, extra = {}) => ({ inputId: 'usage', teacherKey: 'T-01', ...extra, sources })

  const contributions = {
    'coach-school-digest:current:usage:T-01': slot({
      'u1': { values: { 'input:seconds': 120, 'input:localDate': '2026-09-15' } },
      'u2': { values: { 'input:seconds': 60, 'input:localDate': '2026-09-16' } }
    }, { label: 'Asha' }),
    'coach-school-digest:2026-W38:usage:T-01': slot({ 'u1': { values: { 'input:seconds': 120, 'input:localDate': '2026-09-15' } } }),
    'coach-school-digest:current:usage:T-02': slot({ 'u3': { values: { 'input:seconds': 30, 'input:localDate': '2026-09-15' } } },
      { teacherKey: 'T-02', label: 'Juma' })
  }

  // THE spec. Without it the first transform author writes an order-dependent rollup and multi-source
  // fan-in becomes non-deterministic -- silently, and only under load.
  it('is ORDER-INDEPENDENT: shuffling the contributions map changes nothing', () => {
    const shuffled = Object.fromEntries(Object.entries(contributions).reverse())
    const rotated = Object.fromEntries([
      ...Object.entries(contributions).slice(1), ...Object.entries(contributions).slice(0, 1)
    ])
    const expected = rollup(contributions, PIPELINE)
    expect(rollup(shuffled, PIPELINE)).toEqual(expected)
    expect(rollup(rotated, PIPELINE)).toEqual(expected)
  })

  it('folds each teachers periods and carries the label', () => {
    const { teachers } = rollup(contributions, PIPELINE)
    expect(teachers.map(t => t.teacherKey)).toEqual(['T-01', 'T-02'])
    expect(teachers[0].label).toBe('Asha')
    expect(teachers[0].usage.current).toEqual({
      n: 2, seconds: 180, days: { value: 2, approx: false }
    })
    expect(teachers[0].usage['2026-W38']).toEqual({ n: 1, seconds: 120, days: { value: 1, approx: false } })
  })

  it('totals the teachers into the node, and counts them', () => {
    const { node } = rollup(contributions, PIPELINE)
    expect(node.teachers).toBe(2)
    expect(node.usage.current.n).toBe(3)
    expect(node.usage.current.seconds).toBe(210)
    // A distinctCount summed across teachers is an upper bound, and says so.
    expect(node.usage.current.days).toEqual({ value: 3, approx: true })
  })

  it('adds week/month aliases only when an explicit asOf is given -- never a clock', () => {
    expect(rollup(contributions, PIPELINE).teachers[0].usage.week).toBeUndefined()
    const withAsOf = rollup(contributions, PIPELINE, { asOf: new Date('2026-09-15T00:00:00Z') })
    expect(withAsOf.teachers[0].usage.week).toEqual(withAsOf.teachers[0].usage['2026-W38'])
  })

  // - `meta` is asserted here too: it comes off the DEFINITION, so it is present even when the
  // fold produced nothing. A reader that renders captions must not have to handle it being absent.
  const EMPTY = { node: { teachers: 0 }, teachers: [], meta: { labels: {}, order: ['usage'] } }

  it('skips a slot whose input the pipeline no longer declares', () => {
    const stale = { 'coach-school-digest:current:removed:T-01': slot({ u: { values: {} } }, { inputId: 'removed' }) }
    expect(rollup(stale, PIPELINE)).toEqual(EMPTY)
  })

  it('handles an empty contributions map', () => {
    expect(rollup({}, PIPELINE)).toEqual(EMPTY)
  })
})

describe('rollup -- the rolling week window', () => {

  // `asOf` sits in 2026-W38, so a four-week window is W35..W38 and W34 is one week too far back.
  const AS_OF = new Date('2026-09-15T00:00:00Z')
  const ROLLING = { ...PIPELINE, rollingWeeks: [4] }

  // - THE SAME `localDate` IN EVERY WEEK. Four weekly cells each report `days: 1`; folding them
  // gives 4, and the only way to report the truth -- one distinct day -- is to aggregate the union
  // of the source rows. That is the whole reason this window is not a fold over weekly answers.
  const week = (period, docId) => ({
    inputId: 'usage',
    teacherKey: 'T-01',
    sources: { [docId]: { values: { 'input:seconds': 60, 'input:localDate': '2026-09-15' } } }
  })

  const contributions = {
    'coach-school-digest:2026-W38:usage:T-01': week('2026-W38', 'u38'),
    'coach-school-digest:2026-W37:usage:T-01': week('2026-W37', 'u37'),
    'coach-school-digest:2026-W36:usage:T-01': week('2026-W36', 'u36'),
    'coach-school-digest:2026-W35:usage:T-01': week('2026-W35', 'u35'),
    'coach-school-digest:2026-W34:usage:T-01': week('2026-W34', 'u34')
  }

  it('is absent unless the pipeline asks for it', () => {
    expect(rollup(contributions, PIPELINE, { asOf: AS_OF }).teachers[0].usage.week4).toBeUndefined()
  })

  it('is absent without an asOf -- a rolling window is a question about now', () => {
    expect(rollup(contributions, ROLLING).teachers[0].usage.week4).toBeUndefined()
  })

  it('counts the window from the SOURCE ROWS, so a repeated day is one distinct day', () => {
    const { teachers } = rollup(contributions, ROLLING, { asOf: AS_OF })
    expect(teachers[0].usage.week4).toEqual({
      // Four weeks in the window: W38, W37, W36 and W35. W34 is outside it.
      n: 4,
      seconds: 240,
      // 1, not 4. Folding the weekly cells would have given 4 and called it an upper bound.
      days: { value: 1, approx: false }
    })
  })

  it('leaves the week slots themselves untouched', () => {
    const { teachers } = rollup(contributions, ROLLING, { asOf: AS_OF })
    expect(teachers[0].usage['2026-W34']).toEqual({ n: 1, seconds: 60, days: { value: 1, approx: false } })
  })

  it('totals the window into the node as well', () => {
    const { node } = rollup(contributions, ROLLING, { asOf: AS_OF })
    expect(node.usage.week4.n).toBe(4)
  })

  it('stays order-independent', () => {
    const shuffled = Object.fromEntries(Object.entries(contributions).reverse())
    expect(rollup(shuffled, ROLLING, { asOf: AS_OF }))
      .toEqual(rollup(contributions, ROLLING, { asOf: AS_OF }))
  })

  // A window reaching back past the compaction horizon can only fold what the compacted slot kept,
  // so its distinct count becomes the upper bound it marks itself with. Approximate and SAYS SO is
  // the contract; silently exact-looking is the failure this asserts against.
  it('folds a compacted slot and marks the result approximate', () => {
    const withCompacted = {
      ...contributions,
      'coach-school-digest:2026-W36:usage:T-01': {
        inputId: 'usage',
        teacherKey: 'T-01',
        compacted: true,
        sources: {},
        values: { n: 1, seconds: 60, days: { value: 1, approx: false } }
      }
    }
    const cell = rollup(withCompacted, ROLLING, { asOf: AS_OF }).teachers[0].usage.week4
    expect(cell.n).toBe(4)
    expect(cell.seconds).toBe(240)
    expect(cell.days).toEqual({ value: 2, approx: true })
  })

  it('ignores a window size that is not a whole number of weeks above one', () => {
    for (const rollingWeeks of [[1], [0], [-4], ['4'], [2.5]]) {
      const { teachers } = rollup(contributions, { ...PIPELINE, rollingWeeks }, { asOf: AS_OF })
      expect(Object.keys(teachers[0].usage).filter(k => /^week\d+$/.test(k))).toEqual([])
    }
  })
})

describe('assertUnderMaxBytes -- refuses rather than grows', () => {

  const doc = { _id: 'digest:School:S1', pad: 'x'.repeat(100) }
  const exact = Buffer.byteLength(JSON.stringify(doc), 'utf8')

  // BOUNDARY: exactly at the ceiling passes; one byte over does not.
  it('admits a document exactly at the ceiling', () => {
    expect(assertUnderMaxBytes(doc, exact)).toBe(doc)
  })

  it('refuses a document one byte over, and names the numbers', () => {
    try {
      assertUnderMaxBytes(doc, exact - 1)
      throw new Error('should have refused')
    } catch (error) {
      expect(error).toBeInstanceOf(DigestRefusal)
      expect(error.reason).toBe('digest-too-large')
      expect(error.detail).toEqual({ _id: 'digest:School:S1', bytes: exact, maxDocBytes: exact - 1 })
    }
  })

  it('is a no-op when no ceiling is configured', () => {
    expect(assertUnderMaxBytes(doc, undefined)).toBe(doc)
    expect(assertUnderMaxBytes(doc, 0)).toBe(doc)
  })
})

// The no-location bucket: wanted rows with no location go to one bucket per level instead of dead letters.
// It carries no location stamp (the safety property), so `pull-selector.js` matches it to no coach; server-side only.
describe('resolve -- rows that cannot be placed', () => {

  const { NO_LOCATION_NODE_ID } = require('../../../../shared/integration/digest.js')

  it('buckets a wanted row with no location at all, one bucket per configured level', () => {
    const contributions = resolve(usageDoc({ location: undefined }), PIPELINE)
    expect(contributions.length).toBe(6)                       // 2 levels x 3 periods
    expect([...new Set(contributions.map(c => c.nodeId))]).toEqual([NO_LOCATION_NODE_ID])
    expect([...new Set(contributions.map(c => c.level))]).toEqual(['School', 'District'])
  })

  it('stamps the bucket with NO location, so the pull clause can never deliver it', () => {
    for (const contribution of resolve(usageDoc({ location: undefined }), PIPELINE)) {
      expect(contribution.location).toEqual({})
    }
  })

  it('buckets a row whose location holds none of the configured levels', () => {
    // Previously returned [] -- silently dropped, which is the failure mode this design exists to
    // avoid. `Region` is on the list but is not a correlate level, so the row is still unplaceable.
    const contributions = resolve(usageDoc({ location: { Region: 'TZ52' } }), PIPELINE)
    expect(contributions.length).toBe(6)
    expect([...new Set(contributions.map(c => c.nodeId))]).toEqual([NO_LOCATION_NODE_ID])
  })

  // The bucket is not one undifferentiated pile: its rows split by the SAME partition key every
  // digest uses. With no location there is no teacher-level node either, so the key falls through to
  // the pipeline's declared fallback -- which is the whole reason a fallback is declared.
  it('splits the bucket by the fallback partition key', () => {
    const pipeline = { ...PIPELINE, partitionBy: { by: 'location', level: 'teacher', fallback: 'doc:createdBy' } }
    const mine = resolve(usageDoc({ location: undefined, createdBy: 'T-02' }), pipeline)
    const theirs = resolve(usageDoc({ _id: 'usage-2', location: undefined, createdBy: 'T-03' }), pipeline)
    expect(mine[0].slotKey).toBe('coach-school-digest:current:usage:T-02')
    expect(theirs[0].slotKey).toBe('coach-school-digest:current:usage:T-03')
    // Same bucket document, two separate rows inside it.
    expect(mine[0].nodeId).toBe(theirs[0].nodeId)
  })

  it('falls back to `unassigned` when the row carries no partition value at all', () => {
    expect(resolve(usageDoc({ location: undefined }), PIPELINE)[0].slotKey).toBe('coach-school-digest:current:usage:unassigned')
  })

  // - THE REGRESSION THIS MUST NOT CAUSE. A row collected ABOVE school level is placeable at
  // district and belongs there -- it is not unattributed data. Bucketing it would move real
  // district figures into a bucket nobody can pull.
  it('does NOT bucket a row that is placeable at a coarser configured level', () => {
    const contributions = resolve(usageDoc({ location: { Region: 'TZ52', District: 'D1' } }), PIPELINE)
    expect(contributions.length).toBe(3)                       // District only, 3 periods
    expect([...new Set(contributions.map(c => c.nodeId))]).toEqual(['D1'])
    expect(contributions[0].location).toEqual({ Region: 'TZ52', District: 'D1' })
  })

  it('still returns [] for a row no input wants -- interest before placement', () => {
    expect(resolve(usageDoc({ type: 'attendance', location: undefined }), PIPELINE)).toEqual([])
  })

})

describe('compact -- keep the total, drop the rows that produced it', () => {

  // Compaction replaces a slot's growing `sources` map with the cell it would have produced; safe for the
  // rollup because aggregates store fold intermediates (`avg` keeps {sum, n}).

  const NOW = new Date(Date.UTC(2026, 8, 16))   // 2026-09-16, which is ISO week 2026-W38

  const slotWith = (n, prefix = 'usage-') => ({
    period: 'x', inputId: 'usage', teacherKey: 'T-01', label: 'Asha',
    sources: Object.fromEntries(Array.from({ length: n }, (_, i) =>
      [prefix + i, { rev: '1-a', at: 1, values: { 'input:seconds': 60, 'input:localDate': '2026-09-0' + (i % 9) } }]))
  })

  const digestWith = (slots) => ({ ...emptyDigest('School', 'S1', {}, 'svc'), contributions: slots })

  it('periodEndOf resolves a week, a month, and refuses to date `current`', () => {
    // A week's end is its SUNDAY, not its Monday: compacting from the Monday would compact a week
    // that is still being written to.
    expect(periodEndOf('2026-W37').toISOString().slice(0, 10)).toBe('2026-09-13')
    expect(periodEndOf('2026-09').toISOString().slice(0, 10)).toBe('2026-09-30')
    expect(periodEndOf('current')).toBe(null)
  })

  it('compacts a week slot whose period ended more than the window ago', () => {
    const digest = digestWith({ 'coach-school-digest:2026-W32:usage:T-01': slotWith(5) })
    const next = compact(digest, PIPELINE, { now: NOW, afterWeeks: 4 })
    const slot = next.contributions['coach-school-digest:2026-W32:usage:T-01']
    expect(slot.compacted).toBe(true)
    expect(slot.sources).toBeUndefined()
    expect(slot.sourceCount).toBe(5)
    expect(slot.values).toEqual({ n: 5, seconds: 300, days: { value: 5, approx: false } })
    // The label survives, or a compacted teacher row loses its name in the rollup.
    expect(slot.label).toBe('Asha')
  })

  it('LEAVES a slot inside the window alone -- THE ADMIT CASE', () => {
    // 2026-W37 ended 2026-09-13, three days before NOW. Compacting it would destroy the sources of a
    // period still receiving late rows, which is the whole reason the window is not zero.
    const digest = digestWith({ 'coach-school-digest:2026-W37:usage:T-01': slotWith(5) })
    const next = compact(digest, PIPELINE, { now: NOW, afterWeeks: 4 })
    expect(next.contributions['coach-school-digest:2026-W37:usage:T-01'].compacted).toBeUndefined()
    expect(Object.keys(next.contributions['coach-school-digest:2026-W37:usage:T-01'].sources)).toHaveLength(5)
  })

  it('does NOT compact a `current` slot by age -- it carries no period date', () => {
    const digest = digestWith({ 'coach-school-digest:current:usage:T-01': slotWith(5) })
    expect(compact(digest, PIPELINE, { now: NOW, afterWeeks: 4 }).contributions['coach-school-digest:current:usage:T-01'].compacted)
      .toBeUndefined()
  })

  it('compacts ANY slot past the source cap, including `current` -- the only bound on it', () => {
    // `current:` is never pruned and never ages out, so the cap is the only thing standing between it
    // and the `maxDocBytes` refusal that stops the pipeline.
    const digest = digestWith({ 'coach-school-digest:current:usage:T-01': slotWith(40), 'coach-school-digest:current:usage:T-02': slotWith(3) })
    const next = compact(digest, PIPELINE, { now: NOW, afterWeeks: 4, maxSources: 20 })
    expect(next.contributions['coach-school-digest:current:usage:T-01'].compacted).toBe(true)
    expect(next.contributions['coach-school-digest:current:usage:T-01'].values.n).toBe(40)
    expect(next.contributions['coach-school-digest:current:usage:T-02'].compacted).toBeUndefined()
  })

  it('is idempotent -- compacting twice changes nothing and does not re-zero the values', () => {
    const digest = digestWith({ 'coach-school-digest:2026-W32:usage:T-01': slotWith(5) })
    const once = compact(digest, PIPELINE, { now: NOW, afterWeeks: 4 })
    expect(compact(once, PIPELINE, { now: NOW, afterWeeks: 4 })).toEqual(once)
  })

  it('shrinks the document, which is the entire point', () => {
    const digest = digestWith({ 'coach-school-digest:2026-W32:usage:T-01': slotWith(60) })
    const before = JSON.stringify(digest).length
    const after = JSON.stringify(compact(digest, PIPELINE, { now: NOW, afterWeeks: 4 })).length
    expect(after).toBeLessThan(before / 5)
  })

  it('rollup reads a compacted slot stored values and folds them into the node total', () => {
    // If rollup recomputed from sources it would report zero for every compacted slot -- the digest
    // would appear to lose its history, silently, which is worse than refusing to compact at all.
    const digest = compact(digestWith({
      'coach-school-digest:2026-W32:usage:T-01': slotWith(5),
      'coach-school-digest:2026-W37:usage:T-01': slotWith(2)
    }), PIPELINE, { now: NOW, afterWeeks: 4 })

    const rolled = rollup(digest.contributions, PIPELINE)
    const row = rolled.teachers.find(teacher => teacher.teacherKey === 'T-01')
    expect(row.usage['2026-W32']).toEqual({ n: 5, seconds: 300, days: { value: 5, approx: false } })
    expect(row.usage['2026-W37'].n).toBe(2)
    expect(rolled.node.usage['2026-W32'].n).toBe(5)
    expect(row.label).toBe('Asha')
  })

  // A late row is merged into a compacted slot, not refused: `sourceKeys` tells a first delivery from a replay,
  // and refusing would dead-letter most of a replay from zero (the feed is in sequence order, not period order).
  const lateContribution = (docId = 'usage-99', seconds = 60, localDate = '2026-09-20') => ({
    slotKey: 'coach-school-digest:2026-W32:usage:T-01', period: '2026-W32', inputId: 'usage', teacherKey: 'T-01',
    source: { docId, rev: '1-a', values: { 'input:seconds': seconds, 'input:localDate': localDate } }
  })

  it('fold MERGES a late source document into a compacted slot total', () => {
    const digest = compact(digestWith({ 'coach-school-digest:2026-W32:usage:T-01': slotWith(5) }), PIPELINE, { now: NOW, afterWeeks: 4 })
    const before = digest.contributions['coach-school-digest:2026-W32:usage:T-01']
    expect(before.values.n).toBe(5)
    expect(before.values.seconds).toBe(300)

    const next = fold(digest, lateContribution(), { at: 1, pipeline: PIPELINE })
    const slot = next.contributions['coach-school-digest:2026-W32:usage:T-01']

    // The merged cell is the number a full rebuild would have produced, for every exact aggregate.
    expect(slot.compacted).toBe(true)
    expect(slot.values.n).toBe(6)
    expect(slot.values.seconds).toBe(360)
    expect(slot.sourceCount).toBe(6)
    // Provenance grows with it, or the next re-delivery of this row counts twice.
    expect(slot.sourceKeys).toHaveLength(6)
    expect(compactedHolds(slot, 'usage-99')).toBe(true)
    // No rows come back: merging must not undo the thing compaction exists to do.
    expect(slot.sources).toBeUndefined()
    // PURE. The caller's digest is untouched.
    expect(digest.contributions['coach-school-digest:2026-W32:usage:T-01'].values.n).toBe(5)
  })

  it('distinctCount degrades to approximate when a late row is merged', () => {
    // The sets cannot be re-intersected once the rows are gone, so the merged value is an UPPER
    // BOUND and says so -- the same contract `mergeAggregate` already has for rolling a school into
    // a district. A reader is never handed a bound that calls itself a count.
    const digest = compact(digestWith({ 'coach-school-digest:2026-W32:usage:T-01': slotWith(5) }), PIPELINE, { now: NOW, afterWeeks: 4 })
    expect(digest.contributions['coach-school-digest:2026-W32:usage:T-01'].values.days.approx).toBe(false)

    const next = fold(digest, lateContribution(), { at: 1, pipeline: PIPELINE })
    expect(next.contributions['coach-school-digest:2026-W32:usage:T-01'].values.days.approx).toBe(true)
  })

  it('fold IGNORES a source document a compacted slot already holds', () => {
    // The replay the old refusal was afraid of. `usage-0` is one of the five that were compacted
    // away, so its fingerprint is already in `sourceKeys` and re-delivering it must change nothing.
    const digest = compact(digestWith({ 'coach-school-digest:2026-W32:usage:T-01': slotWith(5) }), PIPELINE, { now: NOW, afterWeeks: 4 })
    const next = fold(digest, lateContribution('usage-0'), { at: 1, pipeline: PIPELINE })
    const slot = next.contributions['coach-school-digest:2026-W32:usage:T-01']
    expect(slot.values.n).toBe(5)
    expect(slot.values.seconds).toBe(300)
    expect(slot.sourceCount).toBe(5)
    expect(slot.sourceKeys).toHaveLength(5)
  })

  it('fold still REFUSES when the aggregates to merge into are unknowable', () => {
    // Without the input definition there is no `fn` to merge by, so there is no honest answer and
    // the old refusal stands. This is the path a legacy slot or a removed input takes.
    const digest = compact(digestWith({ 'coach-school-digest:2026-W32:usage:T-01': slotWith(5) }), PIPELINE, { now: NOW, afterWeeks: 4 })
    expect(() => fold(digest, lateContribution(), { at: 1 })).toThrow(DigestRefusal)
    try { fold(digest, lateContribution(), { at: 1 }) } catch (error) { expect(error.reason).toBe('slot-compacted') }

    const withoutUsage = { ...PIPELINE, inputs: [{ ...PIPELINE.inputs[0], id: 'something-else' }] }
    try {
      fold(digest, lateContribution(), { at: 1, pipeline: withoutUsage })
      throw new Error('expected a refusal')
    } catch (error) { expect(error.reason).toBe('slot-compacted') }
  })

  it('fold still folds a LIVE slot normally when a compacted one sits beside it', () => {
    // THE ADMIT CASE. Reading the pipeline must not change what an ordinary fold does.
    const digest = compact(digestWith({
      'coach-school-digest:2026-W32:usage:T-01': slotWith(5),
      'coach-school-digest:current:usage:T-02': slotWith(3, 'recent-')
    }), PIPELINE, { now: NOW, afterWeeks: 4 })
    const next = fold(digest, {
      slotKey: 'coach-school-digest:current:usage:T-02', period: 'current', inputId: 'usage', teacherKey: 'T-02',
      source: { docId: 'recent-9', rev: '1-a', values: { 'input:seconds': 60 } }
    }, { at: 1, pipeline: PIPELINE })
    expect(Object.keys(next.contributions['coach-school-digest:current:usage:T-02'].sources)).toHaveLength(4)
    expect(next.contributions['coach-school-digest:current:usage:T-02'].compacted).toBeUndefined()
  })

  it('unfold REFUSES to remove a source document from a compacted slot', () => {
    // A delete cannot be un-counted once the values are gone. Silently leaving the total standing
    // would make a deleted row permanently present in the digest with nothing recording why.
    const digest = compact(digestWith({ 'coach-school-digest:2026-W32:usage:T-01': slotWith(5) }), PIPELINE, { now: NOW, afterWeeks: 4 })
    expect(() => unfold(digest, 'usage-0')).toThrow(DigestRefusal)
  })

  it('unfold still removes a source document from a LIVE slot beside a compacted one', () => {
    // THE ADMIT CASE for unfold: one compacted slot must not freeze deletion for the whole document.
    const digest = compact(digestWith({
      'coach-school-digest:2026-W32:usage:T-01': slotWith(5),
      'coach-school-digest:current:usage:T-02': slotWith(3, 'recent-')
    }), PIPELINE, { now: NOW, afterWeeks: 4 })
    // A document the compacted slot never held: its fingerprint is not in `sourceKeys`, so the
    // refusal does not fire and the live slot loses its entry normally.
    const next = unfold(digest, 'recent-1')
    expect(Object.keys(next.contributions['coach-school-digest:current:usage:T-02'].sources)).toHaveLength(2)
    expect(next.contributions['coach-school-digest:2026-W32:usage:T-01'].values.n).toBe(5)
  })
})

/**
 * The second partition dimension (`subgroupBy`, e.g. girls vs boys): a fourth slot-key segment emitted only when configured,
 * so existing three-segment keys fold unchanged. Every subgroup slot also merges into the ungrouped total, which stays whole.
 */
describe('subgroupBy -- the second partition dimension', () => {

  const SEXED = {
    ...PIPELINE,
    periods: ['current'],
    subgroupBy: { field: 'input:sex' }
  }
  const sexedDoc = (id, sex, seconds) => usageDoc({
    _id: id,
    items: [ { inputs: [
      { name: 'type', value: 'session' },
      { name: 'seconds', value: seconds },
      { name: 'localDate', value: '2026-09-15' },
      { name: 'sex', value: sex }
    ] } ]
  })

  const digestOf = (pipeline, docs) => {
    let d = emptyDigest('School', 'S1', { School: 'S1' }, 'svc')
    for (const doc of docs) {
      for (const contribution of resolve(doc, pipeline)) {
        if (contribution.level !== 'School') continue
        d = fold(d, contribution, { at: 't0' })
      }
    }
    return { ...d, rollup: rollup(d.contributions, pipeline) }
  }

  it('leaves the slot key at THREE segments when no subgroup is configured', () => {
    const d = digestOf(PIPELINE, [sexedDoc('u1', 'f', 120)])
    expect(Object.keys(d.contributions)).toContain('coach-school-digest:current:usage:T-01')
  })

  it('adds the subgroup as a FOURTH segment when configured', () => {
    const d = digestOf(SEXED, [sexedDoc('u1', 'f', 120)])
    expect(Object.keys(d.contributions)).toEqual(['coach-school-digest:current:usage:T-01:f'])
  })

  it('keeps girls and boys in separate slots', () => {
    const d = digestOf(SEXED, [sexedDoc('u1', 'f', 120), sexedDoc('u2', 'm', 60)])
    expect(Object.keys(d.contributions).sort())
      .toEqual(['coach-school-digest:current:usage:T-01:f', 'coach-school-digest:current:usage:T-01:m'])
  })

  // THE INVARIANT, for every EXACTLY MERGEABLE aggregate. Turning the dimension on must not move a
  // number that was already reported.
  it('keeps the ungrouped count and sum identical to the same data with no subgroup', () => {
    const docs = [sexedDoc('u1', 'f', 120), sexedDoc('u2', 'm', 60), sexedDoc('u3', 'f', 30)]
    const plain = digestOf({ ...PIPELINE, periods: ['current'] }, docs)
    const split = digestOf(SEXED, docs)
    expect(split.rollup.node.usage.current.n).toBe(plain.rollup.node.usage.current.n)
    expect(split.rollup.node.usage.current.seconds).toBe(plain.rollup.node.usage.current.seconds)
    expect(split.rollup.node.usage.current).toMatchObject({ n: 3, seconds: 210 })
  })

  /**
   * `distinctCount` is the one aggregate that cannot merge exactly (only counts, not id sets); the cell is flagged `approx: true`.
   */
  it('marks distinctCount approximate once it has to merge across subgroups', () => {
    const docs = [sexedDoc('u1', 'f', 120), sexedDoc('u2', 'm', 60), sexedDoc('u3', 'f', 30)]
    expect(digestOf({ ...PIPELINE, periods: ['current'] }, docs).rollup.node.usage.current.days)
      .toEqual({ value: 1, approx: false })
    expect(digestOf(SEXED, docs).rollup.node.usage.current.days)
      .toEqual({ value: 2, approx: true })
    // Inside ONE subgroup it is exact again -- the rows are in a single slot.
    expect(digestOf(SEXED, docs).rollup.node.subgroups.f.usage.current.days)
      .toEqual({ value: 1, approx: false })
  })

  it('reports each subgroup on the node', () => {
    const d = digestOf(SEXED, [sexedDoc('u1', 'f', 120), sexedDoc('u2', 'm', 60), sexedDoc('u3', 'f', 30)])
    expect(d.rollup.node.subgroups.f.usage.current).toMatchObject({ n: 2, seconds: 150 })
    expect(d.rollup.node.subgroups.m.usage.current).toMatchObject({ n: 1, seconds: 60 })
  })

  it('reports each subgroup on the teacher row too', () => {
    const d = digestOf(SEXED, [sexedDoc('u1', 'f', 120), sexedDoc('u2', 'm', 60)])
    const row = d.rollup.teachers.find(t => t.teacherKey === 'T-01')
    expect(row.subgroups.f.usage.current).toMatchObject({ n: 1, seconds: 120 })
    expect(row.subgroups.m.usage.current).toMatchObject({ n: 1, seconds: 60 })
    expect(row.usage.current).toMatchObject({ n: 2, seconds: 180 })
  })

  // A row with no value for the field must not vanish, or the subgroup totals stop summing to the
  // whole and the discrepancy is invisible.
  it('buckets a row with no value under `unassigned` rather than dropping it', () => {
    const noSex = usageDoc({ _id: 'u9', items: [ { inputs: [
      { name: 'type', value: 'session' }, { name: 'seconds', value: 5 }, { name: 'localDate', value: '2026-09-15' }
    ] } ] })
    const d = digestOf(SEXED, [sexedDoc('u1', 'f', 120), noSex])
    expect(Object.keys(d.rollup.node.subgroups).sort()).toEqual(['f', UNASSIGNED])
    expect(d.rollup.node.usage.current.n).toBe(2)
  })

  // Key hygiene applies to the SECOND dimension exactly as it does to the first -- the value comes
  // off a device-typed form item and is templated into a document's slot key.
  it('canonicalises the subgroup value, and buckets an unsafe one rather than templating it', () => {
    const d = digestOf(SEXED, [sexedDoc('u1', '  f ', 10), sexedDoc('u2', '../_security', 10)])
    expect(Object.keys(d.contributions).sort())
      .toEqual(['coach-school-digest:current:usage:T-01:f', `coach-school-digest:current:usage:T-01:${UNASSIGNED}`])
  })

  /**
   * - A subgroup value is an object key: `__proto__` would make `rollup` merge onto `Object.prototype`
   * and leak one teacher's figures into another's. Any tablet can write the value, so it must be refused.
   */
  it('does not let a subgroup value reach Object.prototype', () => {
    const d = digestOf(SEXED, [sexedDoc('u1', 'f', 10), sexedDoc('u2', '__proto__', 10)])
    expect(({}).usage).toBeUndefined()
    expect(Object.keys(d.rollup.node.subgroups).sort()).toEqual(['f', UNASSIGNED])
    // And the row is still counted, because an unsafe key buckets rather than drops.
    expect(d.rollup.node.usage.current.n).toBe(2)
  })

  // The same string on the FIRST dimension. `byTeacher` is a Map, so there is no prototype to
  // reach there -- but the key is still templated into every slot key, and one rule covers both.
  it('buckets a teacher key of __proto__ as unassigned', () => {
    const PROTO_TEACHER = { ...PIPELINE, periods: ['current'], partitionBy: { fallback: 'input:teacher' } }
    const doc = usageDoc({ _id: 'u1', items: [ { inputs: [
      { name: 'type', value: 'session' }, { name: 'seconds', value: 10 },
      { name: 'localDate', value: '2026-09-15' }, { name: 'teacher', value: '__proto__' }
    ] } ] })
    const d = digestOf(PROTO_TEACHER, [doc])
    expect(Object.keys(d.contributions)).toEqual([`coach-school-digest:current:usage:${UNASSIGNED}`])
  })

  it('still resolves the alias periods inside a subgroup', () => {
    const asOf = new Date(Date.UTC(2026, 8, 15))
    const pipeline = { ...SEXED, periods: ['current', 'week'] }
    let d = emptyDigest('School', 'S1', { School: 'S1' }, 'svc')
    for (const contribution of resolve(sexedDoc('u1', 'f', 120), pipeline)) {
      if (contribution.level === 'School') d = fold(d, contribution, { at: 't0' })
    }
    const r = rollup(d.contributions, pipeline, { asOf })
    expect(r.node.subgroups.f.usage.week).toMatchObject({ n: 1, seconds: 120 })
  })
})

/**
 * Per-input `subgroupBy`, overriding the pipeline rule like `partitionBy` does.
 * An input that sets nothing must inherit the pipeline rule and fold byte-identically.
 */
describe('subgroupBy -- the per-input override', () => {

  const digestOf = (pipeline, docs) => {
    let d = emptyDigest('School', 'S1', { School: 'S1' }, 'svc')
    for (const doc of docs) {
      for (const contribution of resolve(doc, pipeline)) {
        if (contribution.level !== 'School') continue
        d = fold(d, contribution, { at: 't0' })
      }
    }
    return { ...d, rollup: rollup(d.contributions, pipeline) }
  }

  const doc = usageDoc({
    _id: 'u1',
    items: [ { inputs: [
      { name: 'type', value: 'session' },
      { name: 'seconds', value: 120 },
      { name: 'localDate', value: '2026-09-15' },
      { name: 'sex', value: 'f' }
    ] } ]
  })

  // Two inputs over the same row: one declares its own second dimension, the other declares none
  // and the pipeline declares none either.
  const MIXED = {
    ...PIPELINE,
    periods: ['current'],
    inputs: [
      PIPELINE.inputs[0],
      {
        id: 'sexed',
        match: { 'doc:type': 'usage-log' },
        where: { 'input:type': 'session' },
        subgroupBy: { field: 'input:sex' },
        aggregate: [ { fn: 'count', as: 'n' } ]
      }
    ]
  }

  it('subgroups only the input that declares it', () => {
    expect(Object.keys(digestOf(MIXED, [doc]).contributions).sort()).toEqual([
      'coach-school-digest:current:sexed:T-01:f',
      'coach-school-digest:current:usage:T-01'
    ])
  })

  // - THE COMPATIBILITY INVARIANT. An input that declares nothing must still inherit the pipeline
  // rule. Dropping the fallback would silently un-subgroup every definition written before the
  // override existed, and the digest would still look well-formed.
  it('inherits the pipeline rule for an input that declares nothing', () => {
    const INHERITED = {
      ...PIPELINE,
      periods: ['current'],
      subgroupBy: { field: 'input:sex' }
    }
    expect(Object.keys(digestOf(INHERITED, [doc]).contributions))
      .toEqual(['coach-school-digest:current:usage:T-01:f'])
  })

  // An input's own rule WINS over the pipeline's rather than merging with it.
  it('prefers the input rule over the pipeline rule when both are set', () => {
    const BOTH = {
      ...PIPELINE,
      periods: ['current'],
      subgroupBy: { field: 'input:sex' },
      inputs: [ { ...PIPELINE.inputs[0], subgroupBy: { field: 'input:localDate' } } ]
    }
    expect(Object.keys(digestOf(BOTH, [doc]).contributions))
      .toEqual(['coach-school-digest:current:usage:T-01:2026-09-15'])
  })
})

/**
 * The age histogram: counts entities whose latest event is older than X, computed after the slot loop (it depends on NOW).
 * Emits a count per age band, never a cutoff, and knows nothing about what it counts.
 */
describe('ageHistogram -- per-entity latest-event age', () => {

  const WEEK_MS = 7 * 24 * 60 * 60 * 1000
  const AS_OF = new Date(Date.UTC(2026, 8, 15))

  /** A placement-log row: answers at DOCUMENT level, not in items[].inputs[]. */
  const moveDoc = (id, childId, at, group = 'g1') => ({
    _id: id,
    _rev: '1-a',
    collection: 'TangyFormResponse',
    type: 'placement-log',
    timestamp: Date.UTC(2026, 8, 15, 10, 0, 0),
    location: { Region: 'TZ52', District: 'D1', School: 'S1', teacher: 'T-01' },
    studentId: childId,
    groupNodeId: group,
    at
  })

  const MOVES = {
    ...PIPELINE,
    periods: ['current'],
    inputs: [
      {
        id: 'placement',
        match: { 'doc:type': 'placement-log' },
        subgroupBy: { field: 'doc:studentId' },
        aggregate: [
          { as: 'since', fn: 'latestBy', field: 'doc:at', value: 'doc:at' },
          { as: 'group', fn: 'latestBy', field: 'doc:at', value: 'doc:groupNodeId' }
        ],
        ageHistogram: { as: 'age', from: 'since', bandWeeks: 1, bands: 12 }
      }
    ]
  }

  const rollupOf = (pipeline, docs) => {
    let d = emptyDigest('School', 'S1', { School: 'S1' }, 'svc')
    for (const doc of docs) {
      for (const contribution of resolve(doc, pipeline)) {
        if (contribution.level !== 'School') continue
        d = fold(d, contribution, { at: 't0' })
      }
    }
    return rollup(d.contributions, pipeline, { asOf: AS_OF })
  }

  const weeksAgo = n => AS_OF.getTime() - n * WEEK_MS

  it('counts each entity once, in the band its latest event falls in', () => {
    const r = rollupOf(MOVES, [
      moveDoc('m1', 'c1', weeksAgo(2)),
      moveDoc('m2', 'c2', weeksAgo(5))
    ])
    expect(r.node.placement.current.age).toEqual({ b2: 1, b5: 1 })
  })

  /**
   * - A non-positive instant is an absent one, not an ancient one: roster-seeded placement rows carry `at: 0`
   * and would otherwise land every never-moved entity in the oldest bucket.
   */
  it('buckets an entity whose latest instant is zero as `never`, not as the oldest band', () => {
    const r = rollupOf(MOVES, [
      moveDoc('m1', 'c1', weeksAgo(2)),
      moveDoc('m2', 'c2', 0)
    ])
    expect(r.node.placement.current.age).toEqual({ b2: 1, never: 1 })
  })

  // Entities past the last band are counted under `over`.
  it('collects everything past the last band in `over`', () => {
    const r = rollupOf(MOVES, [
      moveDoc('m1', 'c1', weeksAgo(2)),
      moveDoc('m2', 'c2', weeksAgo(12)),
      moveDoc('m3', 'c3', weeksAgo(40))
    ])
    expect(r.node.placement.current.age).toEqual({ b2: 1, over: 2 })
  })

  /**
   * The optional second key (the `value` of another `latestBy` aggregate) lets the reader slice by it without a module change.
   * Cardinality stays bounded by configuration: keys times bands.
   */
  it('keys the bands by a second aggregate when `by` is set', () => {
    const BY_GROUP = {
      ...MOVES,
      inputs: [ { ...MOVES.inputs[0], ageHistogram: { ...MOVES.inputs[0].ageHistogram, by: 'group' } } ]
    }
    const r = rollupOf(BY_GROUP, [
      moveDoc('m1', 'c1', weeksAgo(2), 'g1'),
      moveDoc('m2', 'c2', weeksAgo(5), 'g2'),
      moveDoc('m3', 'c3', weeksAgo(2), 'g1')
    ])
    expect(r.node.placement.current.age).toEqual({
      g1: { b2: 2 },
      g2: { b5: 1 }
    })
  })

  /**
   * - One entity, one count however many teachers wrote its rows: cells are read from `node.subgroups` after the merge,
   * so a transferred child is not counted twice.
   */
  it('counts a child once when two teachers wrote its moves', () => {
    const byT2 = { ...moveDoc('m2', 'c1', weeksAgo(2)), location: { Region: 'TZ52', District: 'D1', School: 'S1', teacher: 'T-02' } }
    const r = rollupOf(MOVES, [ moveDoc('m1', 'c1', weeksAgo(9)), byT2 ])
    expect(r.node.placement.current.age).toEqual({ b2: 1 })
  })

  const byTeacher = (doc, teacher) => ({ ...doc, location: { ...doc.location, teacher } })
  const rowOf = (r, key) => r.teachers.find(row => row.teacherKey === key)

  it('gives each teacher row the histogram of the children that teacher moved', () => {
    const r = rollupOf(MOVES, [
      moveDoc('m1', 'c1', weeksAgo(2)),
      moveDoc('m2', 'c2', weeksAgo(5)),
      byTeacher(moveDoc('m3', 'c3', weeksAgo(9)), 'T-02')
    ])
    expect(rowOf(r, 'T-01').placement.current.age).toEqual({ b2: 1, b5: 1 })
    expect(rowOf(r, 'T-02').placement.current.age).toEqual({ b9: 1 })
    expect(r.node.placement.current.age).toEqual({ b2: 1, b5: 1, b9: 1 })
  })

  /**
   * - A child two teachers moved counts on both rows, aged by its latest move from either teacher.
   */
  it('ages a shared child on each teacher row by its latest move from any teacher', () => {
    const r = rollupOf(MOVES, [
      moveDoc('m1', 'c1', weeksAgo(9)),
      byTeacher(moveDoc('m2', 'c1', weeksAgo(2)), 'T-02')
    ])
    expect(rowOf(r, 'T-01').placement.current.age).toEqual({ b2: 1 })
    expect(rowOf(r, 'T-02').placement.current.age).toEqual({ b2: 1 })
  })

  // The buckets must account for every entity. A bucket silently dropped is a figure that is wrong
  // by an amount nobody can see.
  it('sums every bucket to the number of entities', () => {
    const docs = [
      moveDoc('m1', 'c1', weeksAgo(1)), moveDoc('m2', 'c2', weeksAgo(5)),
      moveDoc('m3', 'c3', 0), moveDoc('m4', 'c4', weeksAgo(99)),
      moveDoc('m5', 'c5', weeksAgo(5))
    ]
    const r = rollupOf(MOVES, docs)
    const total = Object.values(r.node.placement.current.age).reduce((a, b) => a + b, 0)
    expect(total).toBe(5)
    expect(Object.keys(r.node.subgroups)).toHaveLength(5)
  })

  /**
   * - Identical across compaction: `latestBy` merges exactly, so the histogram needs no `unknowable` guard (unlike `rollingDays`).
   */
  it('reports the same histogram before and after compaction', () => {
    const docs = [ moveDoc('m1', 'c1', weeksAgo(2)), moveDoc('m2', 'c2', weeksAgo(5)) ]
    let d = emptyDigest('School', 'S1', { School: 'S1' }, 'svc')
    for (const doc of docs) {
      for (const contribution of resolve(doc, MOVES)) {
        if (contribution.level === 'School') d = fold(d, contribution, { at: 't0' })
      }
    }
    const before = rollup(d.contributions, MOVES, { asOf: AS_OF }).node.placement.current.age
    const squashed = compact(d, MOVES, { now: AS_OF, maxSources: 0 })
    expect(Object.values(squashed.contributions).every(s => s.compacted)).toBe(true)
    const after = rollup(squashed.contributions, MOVES, { asOf: AS_OF }).node.placement.current.age
    expect(after).toEqual(before)
  })

  // The invariant the whole module rests on, applied to the new stage.
  it('is independent of the order the rows were folded in', () => {
    const docs = [
      moveDoc('m1', 'c1', weeksAgo(2)), moveDoc('m2', 'c2', weeksAgo(5)),
      moveDoc('m3', 'c1', weeksAgo(7)), moveDoc('m4', 'c3', 0)
    ]
    const forward = rollupOf(MOVES, docs)
    const backward = rollupOf(MOVES, [...docs].reverse())
    expect(JSON.stringify(backward.node.placement.current.age))
      .toBe(JSON.stringify(forward.node.placement.current.age))
  })

  /**
   * The shipping configuration: one four-week band, keys `b0`, `over` and `never`.
   * The boundary is `>=` via floor division: 4.0 weeks lands in `over`, 3.9 weeks stays in `b0`.
   */
  it('counts a child at exactly four weeks as stuck, and one just under as not', () => {
    const FOUR_WEEKS = {
      ...MOVES,
      inputs: [ { ...MOVES.inputs[0], ageHistogram: {
        as: 'age', from: 'since', bandWeeks: 4, bands: 1
      } } ]
    }
    const r = rollupOf(FOUR_WEEKS, [
      moveDoc('m1', 'c1', weeksAgo(4)),
      moveDoc('m2', 'c2', AS_OF.getTime() - (4 * WEEK_MS - 1)),
      moveDoc('m3', 'c3', weeksAgo(9)),
      moveDoc('m4', 'c4', 0)
    ])
    expect(r.node.placement.current.age).toEqual({ b0: 1, over: 2, never: 1 })
  })

  /**
   * The exclusion: entities whose latest state means staleness is expected (graduated child, closed class, deactivated teacher)
   * are dropped, since staleness is only a finding for an entity still in play.
   */
  it('skips an entity whose latest excluded field holds an excluded value', () => {
    const EXCLUDING = {
      ...MOVES,
      inputs: [ { ...MOVES.inputs[0], ageHistogram: {
        ...MOVES.inputs[0].ageHistogram, exclude: { from: 'group', values: ['graduated'] }
      } } ]
    }
    const r = rollupOf(EXCLUDING, [
      moveDoc('m1', 'c1', weeksAgo(2), 'g1'),
      moveDoc('m2', 'c2', weeksAgo(5), 'graduated')
    ])
    expect(r.node.placement.current.age).toEqual({ b2: 1 })
  })

  /**
   * - The exclusion drops the entity, never the row: a row-level `where` would make `latestBy` fall back to an older move
   * and report the graduate as more overdue. If this ever reports `b9`, the filter moved back to row level.
   */
  it('does not resurface an earlier row when the latest one is excluded', () => {
    const EXCLUDING = {
      ...MOVES,
      inputs: [ { ...MOVES.inputs[0], ageHistogram: {
        ...MOVES.inputs[0].ageHistogram, exclude: { from: 'group', values: ['graduated'] }
      } } ]
    }
    const r = rollupOf(EXCLUDING, [
      moveDoc('m1', 'c1', weeksAgo(9), 'g1'),
      moveDoc('m2', 'c1', weeksAgo(2), 'graduated')
    ])
    expect(r.node.placement.current.age).toEqual({})
  })

  // `exclude.from` names an aggregate in its own right, so the field the reader filters on does not
  // have to be the field the bands are keyed by.
  it('excludes on an aggregate other than the one `by` keys on', () => {
    const EXCLUDING = {
      ...MOVES,
      inputs: [ { ...MOVES.inputs[0],
        aggregate: [ ...MOVES.inputs[0].aggregate,
          { as: 'status', fn: 'latestBy', field: 'doc:at', value: 'doc:status' } ],
        ageHistogram: {
          ...MOVES.inputs[0].ageHistogram, by: 'group', exclude: { from: 'status', values: ['left'] }
        } } ]
    }
    const r = rollupOf(EXCLUDING, [
      { ...moveDoc('m1', 'c1', weeksAgo(2), 'g1'), status: 'active' },
      { ...moveDoc('m2', 'c2', weeksAgo(5), 'g1'), status: 'left' }
    ])
    expect(r.node.placement.current.age).toEqual({ g1: { b2: 1 } })
  })
})

/**
 * The teacher lookup row: logs carry the profile GUID in `createdBy` but no employment number, so the `user-profile`
 * (its `_id` is that GUID, holding `teacher_no`) is folded in as a third input.
 * Specced: a profile's `location` is an array of `{level, value, label}`, and `partitionBy` must resolve per input.
 */
describe('a user-profile folds in as the teacher lookup row', () => {

  const ARRAY_LOCATION = [
    { level: 'Region', value: 'TZ52', label: 'Kusini Unguja' },
    { level: 'District', value: 'D1', label: 'KUSINI' },
    { level: 'School', value: 'S1', label: 'KIONGONI MSINGI' }
  ]

  const profileDoc = (overrides = {}) => ({
    _id: '0053d0c9-a343-405c-a097-651fe394e569',
    _rev: '1-p',
    collection: 'TangyFormResponse',
    type: 'response',
    form: { id: 'user-profile' },
    timestamp: Date.UTC(2026, 8, 15, 10, 0, 0),
    // The roster import wrote the profile, NOT the teacher. 301 of 302 on the rig look like this,
    // which is exactly why `doc:createdBy` cannot be the key for this input.
    createdBy: 'roster-import-service',
    location: ARRAY_LOCATION,
    items: [ { inputs: [ { name: 'teacher_no', value: '231214' } ] } ],
    ...overrides
  })

  const PROFILE_INPUT = {
    id: 'profile',
    match: { 'doc:type': 'response', 'doc:form.id': 'user-profile' },
    partitionBy: { fallback: 'doc:_id', labelField: 'input:teacher_no' },
    aggregate: [ { fn: 'count', as: 'n' } ]
  }

  const WITH_PROFILE = { ...PIPELINE, inputs: [...PIPELINE.inputs, PROFILE_INPUT] }

  // ── the location shape ──

  // ADMIT FIRST: the object shape a log uses must keep working, or a passing array test proves
  // only that the reader was replaced, not that it was widened.
  it('still places the OBJECT location shape a usage-log carries', () => {
    expect(nodesFor({ Region: 'TZ52', District: 'D1', School: 'S1' }, LEVELS, ['School']))
      .toEqual([{ level: 'School', nodeId: 'S1', location: { Region: 'TZ52', District: 'D1', School: 'S1' } }])
  })

  it('places the ARRAY location shape a user-profile carries, with the same ancestry', () => {
    expect(nodesFor(ARRAY_LOCATION, LEVELS, ['School']))
      .toEqual([{ level: 'School', nodeId: 'S1', location: { Region: 'TZ52', District: 'D1', School: 'S1' } }])
  })

  it('refuses a partial ARRAY ancestry exactly as it refuses a partial object one', () => {
    const gapped = [{ level: 'Region', value: 'TZ52' }, { level: 'School', value: 'S1' }]
    expect(nodesFor(gapped, LEVELS, ['School'])).toEqual([])
  })

  it('reads the partition level off an ARRAY location too', () => {
    expect(teacherKeyOf({ location: ARRAY_LOCATION }, { level: 'School' })).toBe('S1')
  })

  // ── per-input partitionBy ──

  it('keys the profile row on doc:_id while the usage row stays on the pipeline rule', () => {
    const profile = resolve(profileDoc(), WITH_PROFILE)
    expect(profile.length).toBeGreaterThan(0)
    expect([...new Set(profile.map(c => c.teacherKey))])
      .toEqual(['0053d0c9-a343-405c-a097-651fe394e569'])

    // Unchanged: the log keeps the pipeline-level rule, `partitionBy.level: 'teacher'`.
    expect([...new Set(resolve(usageDoc(), WITH_PROFILE).map(c => c.teacherKey))]).toEqual(['T-01'])
  })

  it('labels the profile row with teacher_no while the usage row keeps teacherName', () => {
    expect([...new Set(resolve(profileDoc(), WITH_PROFILE).map(c => c.label))]).toEqual(['231214'])
    expect([...new Set(resolve(usageDoc(), WITH_PROFILE).map(c => c.label))]).toEqual(['Asha'])
  })

  it('lands the profile in its own slot, so it cannot overwrite a usage slot', () => {
    const keys = resolve(profileDoc(), WITH_PROFILE)
      .filter(c => c.level === 'School' && c.period === 'current')
      .map(c => c.slotKey)
    expect(keys).toEqual(['coach-school-digest:current:profile:0053d0c9-a343-405c-a097-651fe394e569'])
  })

  // A profile with no employment number must still produce a row. Dropping it would make a teacher
  // who has one vanish from the lookup with nothing to show for it.
  it('still produces a row when teacher_no is absent, with no label', () => {
    const noNumber = profileDoc({ items: [ { inputs: [] } ] })
    const rows = resolve(noNumber, WITH_PROFILE)
    expect(rows.length).toBeGreaterThan(0)
    expect(rows[0].teacherKey).toBe('0053d0c9-a343-405c-a097-651fe394e569')
    expect(rows[0].label).toBeUndefined()
  })

  // ── the existing contract is untouched ──

  it('a pipeline with no per-input override resolves exactly as it did before', () => {
    expect(resolve(usageDoc(), PIPELINE)).toEqual(resolve(usageDoc(), WITH_PROFILE))
  })
})

/**
 * A dimensional input has no clock: a `user-profile` has no timestamp, so `instantOf` would refuse it as
 * `undatable-source-doc`. The input declares its own periods and lives only in the `current` slot.
 */
describe('an input may declare its own periods', () => {

  const undated = {
    _id: 'profile-1',
    _rev: '1-p',
    type: 'response',
    form: { id: 'user-profile' },
    location: { Region: 'TZ52', District: 'D1', School: 'S1' },
    items: [ { inputs: [ { name: 'teacher_no', value: '231214' } ] } ]
  }

  const DIMENSIONAL = {
    id: 'profile',
    match: { 'doc:type': 'response', 'doc:form.id': 'user-profile' },
    partitionBy: { fallback: 'doc:_id', labelField: 'input:teacher_no' },
    periods: ['current'],
    aggregate: [ { fn: 'count', as: 'n' } ]
  }

  const WITH_DIMENSIONAL = { ...PIPELINE, inputs: [...PIPELINE.inputs, DIMENSIONAL] }

  it('folds an undated document when the input asks only for current', () => {
    const rows = resolve(undated, WITH_DIMENSIONAL)
    expect(rows.length).toBeGreaterThan(0)
    expect([...new Set(rows.map(c => c.period))]).toEqual(['current'])
    expect(rows[0].label).toBe('231214')
  })

  // The refusal must still bite. An input that asks for week or month and gets an undated document
  // is a real defect, and widening the dimensional case must not silence it.
  it('still refuses an undated document when the input wants week or month', () => {
    const dated = { ...DIMENSIONAL, periods: ['current', 'week'] }
    expect(() => resolve(undated, { ...PIPELINE, inputs: [dated] }))
      .toThrow(expect.objectContaining({ reason: 'undatable-source-doc' }))
  })

  // The contract, rather than a hardcoded week number: adding a dimensional input must not change
  // what a dated input resolves to.
  it('leaves an input that declares no periods on the pipeline rule', () => {
    expect(resolve(usageDoc(), WITH_DIMENSIONAL)).toEqual(resolve(usageDoc(), PIPELINE))
    expect([...new Set(resolve(usageDoc(), WITH_DIMENSIONAL).map(c => c.period))])
      .toEqual(expect.arrayContaining(['current', '2026-09', '2026-W38']))
  })
})

/**
 * Every input's label survives to the rollup under its own input id: `row.label` is first-wins and would hide the
 * profile's label, so `row.labels[inputId]` carries each one (the pipeline decides what labels with).
 */
describe('rollup keeps each inputs label', () => {

  const LABELLED = {
    ...PIPELINE,
    inputs: [
      ...PIPELINE.inputs,
      {
        id: 'profile',
        match: { 'doc:type': 'response', 'doc:form.id': 'user-profile' },
        partitionBy: { fallback: 'doc:createdBy', labelField: 'input:teacher_no' },
        periods: ['current'],
        aggregate: [ { fn: 'count', as: 'n' } ]
      }
    ]
  }

  const profileFor = (createdBy, teacherNo) => ({
    _id: 'profile-' + teacherNo,
    _rev: '1-p',
    type: 'response',
    form: { id: 'user-profile' },
    location: { Region: 'TZ52', District: 'D1', School: 'S1' },
    createdBy,
    items: [ { inputs: [ { name: 'teacher_no', value: teacherNo } ] } ]
  })

  const digestFrom = (docs) => {
    let d = emptyDigest('School', 'S1', { School: 'S1' }, 'svc')
    for (const doc of docs) {
      for (const contribution of resolve(doc, LABELLED)) {
        if (contribution.level === 'School') d = fold(d, contribution, { at: 't0' })
      }
    }
    return d
  }

  it('exposes the profile label even though the usage label sorts first', () => {
    const d = digestFrom([usageDoc({ createdBy: 'T-01' }), profileFor('T-01', '990002')])
    const row = rollup(d.contributions, LABELLED, { asOf: new Date(Date.UTC(2026, 8, 15)) })
      .teachers.find(t => t.teacherKey === 'T-01')

    expect(row.labels.profile).toBe('990002')
    expect(row.labels.usage).toBe('Asha')
    // Unchanged for every existing reader.
    expect(row.label).toBe('Asha')
  })

  it('omits labels entirely when no input carries one', () => {
    const bare = { ...PIPELINE, partitionBy: { by: 'location', level: 'teacher', fallback: 'createdBy' } }
    let d = emptyDigest('School', 'S1', { School: 'S1' }, 'svc')
    for (const contribution of resolve(usageDoc(), bare)) {
      if (contribution.level === 'School') d = fold(d, contribution, { at: 't0' })
    }
    const row = rollup(d.contributions, bare, { asOf: new Date(Date.UTC(2026, 8, 15)) }).teachers[0]
    expect(row.labels).toBeUndefined()
    expect(row.label).toBeUndefined()
  })
})

describe('rollup meta -- the display names travel WITH the digest', () => {

  // - The reader must not hold a vocabulary: the definition supplies on-screen captions for every id and aggregate `as`.
  const LABELLED = {
    ...PIPELINE,
    inputs: [
      {
        ...PIPELINE.inputs[0],
        label: 'Sessions',
        aggregate: [
          { fn: 'count', as: 'n', label: 'Sessions' },
          { fn: 'sum', field: 'input:seconds', as: 'seconds', label: 'Seconds in the app' },
          { fn: 'distinctCount', field: 'input:localDate', as: 'days' }
        ]
      },
      {
        id: 'evals',
        label: 'Evaluations',
        match: { 'doc:type': 'student-log' },
        aggregate: [
          { fn: 'count', as: 'n' },
          { fn: 'distinctCount', field: 'doc:studentId', as: 'students', label: 'Children assessed' }
        ]
      }
    ]
  }

  it('carries a label for an input and for a named aggregate', () => {
    const { meta } = rollup({}, LABELLED)
    expect(meta.labels).toEqual({
      usage: 'Sessions',
      'usage.n': 'Sessions',
      'usage.seconds': 'Seconds in the app',
      evals: 'Evaluations',
      'evals.students': 'Children assessed'
    })
  })

  // REFUSE as well as admit: an unlabelled aggregate must be ABSENT, not an empty string. A reader
  // falls back to its own translation key, and `''` would render a blank caption instead.
  it('omits what the definition does not name', () => {
    const { meta } = rollup({}, LABELLED)
    expect('usage.days' in meta.labels).toBe(false)
    expect('evals.n' in meta.labels).toBe(false)
  })

  it('states the pipelines own input order, so a screen need not invent one', () => {
    expect(rollup({}, LABELLED).meta.order).toEqual(['usage', 'evals'])
  })

  /**
   * - A histogram band is a figure shown on screen, so the definition must be able to caption `ageHistogram`'s own `as` and band keys.
   */
  it('carries a label for each band the histogram was given one for', () => {
    const withHistogram = {
      ...PIPELINE,
      inputs: [{
        ...PIPELINE.inputs[0],
        id: 'placement',
        label: 'Children flagged as stuck',
        aggregate: [{ fn: 'latestBy', as: 'since', field: 'doc:at', value: 'doc:at' }],
        ageHistogram: {
          as: 'age',
          from: 'since',
          bandWeeks: 4,
          bands: 1,
          labels: { over: 'Children flagged as stuck', never: 'Never placed' }
        }
      }]
    }
    const { meta } = rollup({}, withHistogram)
    expect(meta.labels['placement.age.over']).toBe('Children flagged as stuck')
    expect(meta.labels['placement.age.never']).toBe('Never placed')
    // REFUSE as well: a band the definition did not name stays absent, so the reader falls back
    // rather than rendering a blank caption.
    expect('placement.age.b0' in meta.labels).toBe(false)
  })

  // A definition written before labels existed must still produce a usable digest.
  it('is an empty label map rather than absent when nothing is labelled', () => {
    const { meta } = rollup({}, PIPELINE)
    expect(meta.labels).toEqual({})
    expect(meta.order).toEqual(['usage'])
  })
})

/**
 * A slot must name the pipeline that wrote it: all pipelines share one master digest, so two with the same input id
 * would silently overwrite each other's slot. It also makes slots attributable for a per-pipeline reprocess.
 */
describe('slot keys carry the pipeline', () => {
  it('emits the pipeline id as the first segment', () => {
    expect(slotKey('p1', 'current', 'usage', 'T-01')).toBe('p1:current:usage:T-01')
  })

  it('keeps the optional subgroup as the LAST segment, so the tail stays optional', () => {
    expect(slotKey('p1', 'current', 'usage', 'T-01', 'sg')).toBe('p1:current:usage:T-01:sg')
    expect(parseSlotKey('p1:current:usage:T-01')).toEqual({
      pipelineId: 'p1', period: 'current', inputId: 'usage', teacherKey: 'T-01', subgroup: undefined
    })
    expect(parseSlotKey('p1:current:usage:T-01:sg')).toEqual({
      pipelineId: 'p1', period: 'current', inputId: 'usage', teacherKey: 'T-01', subgroup: 'sg'
    })
  })

  // THE COLLISION ITSELF. Same document, same input id, same teacher, two pipelines.
  it('does not let two pipelines share a slot', () => {
    const a = resolve(usageDoc(), { ...PIPELINE, id: 'pipeline-a' })
    const b = resolve(usageDoc(), { ...PIPELINE, id: 'pipeline-b' })
    expect(a[0].slotKey).not.toBe(b[0].slotKey)
    expect(a[0].slotKey.startsWith('pipeline-a:')).toBe(true)
    expect(b[0].slotKey.startsWith('pipeline-b:')).toBe(true)

    // And the consequence the key exists to prevent: folding both keeps BOTH, rather than the
    // second upserting over the first.
    let digest = emptyDigest('School', 'S1', {})
    digest = fold(digest, a[0])
    digest = fold(digest, b[0])
    expect(Object.keys(digest.contributions)).toEqual([a[0].slotKey, b[0].slotKey])
  })

  // - Fail closed: a pipeline with no usable id (possible via a definition written straight into CouchDB) is refused and dead-lettered.
  it('refuses a pipeline whose id is missing or unusable', () => {
    for (const bad of [undefined, '', '  ', 'has:colon', '__proto__', 'a'.repeat(65)]) {
      const pipeline = { ...PIPELINE, id: bad }
      expect(() => resolve(usageDoc(), pipeline)).toThrow(DigestRefusal)
    }
  })
})

/**
 * The rolling day window: `rollingDays: [14]` publishes `day14`, matching Teach's 14-day "due for testing" rule,
 * which ISO-week windows cannot express. `resolve` stamps the row's instant (`on`) onto the source and `fold` keeps it.
 */
describe('resolve / fold -- a row keeps its own date when a day window is declared', () => {
  const DAYS = { ...PIPELINE, rollingDays: [14] }

  it('stamps the row instant onto every dated contribution', () => {
    const contributions = resolve(usageDoc(), DAYS)
    const dated = contributions.filter(c => c.period !== 'current')
    expect(dated.length).toBeGreaterThan(0)
    for (const c of dated) expect(c.source.on).toBe(Date.UTC(2026, 8, 15))
  })

  it('stamps nothing when no day window is declared, so existing digests are byte-identical', () => {
    for (const c of resolve(usageDoc(), PIPELINE)) expect(c.source).not.toHaveProperty('on')
  })

  it('stamps nothing on an input that lives in current alone -- it has no clock to read', () => {
    const profileOnly = { ...DAYS, inputs: [{ ...PIPELINE.inputs[0], periods: ['current'] }] }
    const undated = usageDoc({ timestamp: undefined, items: [{ inputs: [{ name: 'type', value: 'session' }] }] })
    for (const c of resolve(undated, profileOnly)) expect(c.source).not.toHaveProperty('on')
  })

  it('fold keeps the date on the stored source', () => {
    const [c] = resolve(usageDoc(), DAYS).filter(x => x.period !== 'current')
    const digest = fold(emptyDigest('School', 'S1', {}, 'u'), c, { at: 1, pipeline: DAYS })
    expect(digest.contributions[c.slotKey].sources['usage-1'].on).toBe(Date.UTC(2026, 8, 15))
  })
})

describe('rollup -- the rolling day window', () => {
  const DAY = 24 * 60 * 60 * 1000
  // A Tuesday in 2026-W38.
  const AS_OF = new Date('2026-09-15T00:00:00Z')
  const DAYS = {
    ...PIPELINE,
    rollingDays: [14],
    inputs: [{
      id: 'evals',
      match: { 'doc:type': 'student-log' },
      aggregate: [
        { fn: 'count', as: 'n' },
        { fn: 'distinctCount', field: 'doc:studentId', as: 'students' }
      ]
    }]
  }
  const source = (student, daysAgo) => ({
    values: { 'doc:studentId': student }, on: AS_OF.getTime() - daysAgo * DAY
  })
  const slot = (sources) => ({ inputId: 'evals', teacherKey: 'T-01', sources })

  // Teach's boundary, row by row: 13 days old is NOT due, 14 days old IS.
  const contributions = {
    'coach-school-digest:2026-W38:evals:T-01': slot({ e1: source('A', 1) }),
    'coach-school-digest:2026-W36:evals:T-01': slot({ e2: source('B', 13), e3: source('C', 14) }),
    'coach-school-digest:2026-W35:evals:T-01': slot({ e4: source('D', 20) }),
    // The same rows again under the month, as a real digest holds them. Unioned by id, not counted twice.
    'coach-school-digest:2026-09:evals:T-01': slot({ e1: source('A', 1), e2: source('B', 13), e3: source('C', 14) }),
    'coach-school-digest:current:evals:T-01': slot({
      e1: source('A', 1), e2: source('B', 13), e3: source('C', 14), e4: source('D', 20)
    })
  }

  it('counts exactly the rows less than 14 days old -- the Teach boundary', () => {
    const { teachers } = rollup(contributions, DAYS, { asOf: AS_OF })
    expect(teachers[0].evals.day14).toEqual({ n: 2, students: { value: 2, approx: false } })
  })

  it('counts a student assessed twice in the window once', () => {
    const twice = {
      ...contributions,
      'coach-school-digest:2026-W37:evals:T-01': slot({ e5: source('A', 6) })
    }
    expect(rollup(twice, DAYS, { asOf: AS_OF }).teachers[0].evals.day14.students)
      .toEqual({ value: 2, approx: false })
  })

  it('totals the window into the node as well', () => {
    expect(rollup(contributions, DAYS, { asOf: AS_OF }).node.evals.day14.n).toBe(2)
  })

  it('is absent unless the pipeline asks for it', () => {
    const { rollingDays, ...without } = DAYS
    expect(rollup(contributions, without, { asOf: AS_OF }).teachers[0].evals.day14).toBeUndefined()
  })

  it('is absent without an asOf -- a rolling window is a question about now', () => {
    expect(rollup(contributions, DAYS).teachers[0].evals.day14).toBeUndefined()
  })

  // A row folded before the window existed carries no date. Counting it would guess; leaving it out
  // under-counts "assessed recently" until a replay stamps it, which over-states "due" -- the
  // direction that sends a teacher to a child, never the one that hides a child.
  it('leaves out a row that carries no date', () => {
    const undated = {
      'coach-school-digest:2026-W38:evals:T-01': slot({ e1: source('A', 1), old: { values: { 'doc:studentId': 'Z' } } })
    }
    expect(rollup(undated, DAYS, { asOf: AS_OF }).teachers[0].evals.day14.n).toBe(1)
  })

  // A compacted slot dropped its rows, so it cannot say which of them fall inside the window. One
  // reaching into the window makes the figure unknowable, and an unknowable figure is not published.
  it('publishes no window when a compacted slot reaches into it', () => {
    const withCompacted = {
      ...contributions,
      'coach-school-digest:2026-W37:evals:T-01': {
        inputId: 'evals', teacherKey: 'T-01', compacted: true, sources: {},
        values: { n: 3, students: { value: 3, approx: false } }
      }
    }
    expect(rollup(withCompacted, DAYS, { asOf: AS_OF }).teachers[0].evals.day14).toBeUndefined()
  })

  it('ignores a compacted slot that ended before the window', () => {
    const withOld = {
      ...contributions,
      'coach-school-digest:2026-W30:evals:T-01': {
        inputId: 'evals', teacherKey: 'T-01', compacted: true, sources: {},
        values: { n: 3, students: { value: 3, approx: false } }
      }
    }
    expect(rollup(withOld, DAYS, { asOf: AS_OF }).teachers[0].evals.day14.n).toBe(2)
  })

  it('stays order-independent', () => {
    const shuffled = Object.fromEntries(Object.entries(contributions).reverse())
    expect(rollup(shuffled, DAYS, { asOf: AS_OF })).toEqual(rollup(contributions, DAYS, { asOf: AS_OF }))
  })

  it('ignores a window size that is not a whole number of days above zero', () => {
    for (const rollingDays of [[0], [-14], ['14'], [2.5]]) {
      const { teachers } = rollup(contributions, { ...DAYS, rollingDays }, { asOf: AS_OF })
      expect(Object.keys(teachers[0].evals).filter(k => /^day\d+$/.test(k))).toEqual([])
    }
  })
})

/**
 * The `sync` input: per-user last-sync stamps (`server/src/security/sync-stamp.js`) folded into
 * "how many teachers at this school have gone quiet". One stamp document per user, rewritten in
 * place, carrying the user's own location in the `user-profile` array shape.
 */
describe('sync -- per-user last sync', () => {

  const WEEK_MS = 7 * 24 * 60 * 60 * 1000
  const AS_OF = new Date(Date.UTC(2026, 8, 15))
  const weeksAgo = n => AS_OF.getTime() - n * WEEK_MS

  /** A stamp exactly as `writeSyncStamp` writes it: array location, no timestamp, no createdBy. */
  const stampDoc = (userProfileId, lastSync, school = 'S1') => ({
    _id: `sync-stamp:${userProfileId}`,
    _rev: '1-a',
    type: 'sync-stamp',
    userProfileId,
    lastSync,
    location: [
      { level: 'Region', value: 'TZ52' },
      { level: 'District', value: 'D1' },
      { level: 'School', value: school }
    ]
  })

  const SYNC_INPUT = {
    id: 'sync',
    label: 'Last sync',
    match: { 'doc:type': 'sync-stamp' },
    partitionBy: { fallback: 'doc:userProfileId' },
    subgroupBy: { field: 'doc:userProfileId' },
    periods: ['current'],
    aggregate: [
      { as: 'since', fn: 'latestBy', field: 'doc:lastSync', value: 'doc:lastSync' }
    ],
    ageHistogram: {
      as: 'age',
      from: 'since',
      bandWeeks: 2,
      bands: 1,
      labels: {
        b0: 'Teachers synced in the last 2 weeks',
        over: 'Teachers not synced for 2 weeks',
        never: 'Teachers never synced'
      }
    }
  }

  const SYNC = { ...PIPELINE, inputs: [SYNC_INPUT] }

  const rollupOf = (pipeline, docs) => {
    let d = emptyDigest('School', 'S1', { School: 'S1' }, 'svc')
    for (const doc of docs) {
      for (const contribution of resolve(doc, pipeline)) {
        // One digest per node, as the pipeline writes them: a stamp from another school is a
        // contribution to that school's document, not to this one.
        if (contribution.level !== 'School' || contribution.nodeId !== 'S1') continue
        d = fold(d, contribution, { at: 't0' })
      }
    }
    return rollup(d.contributions, pipeline, { asOf: AS_OF })
  }

  it('places a stamp at the school from the profile-shaped array location', () => {
    const r = rollupOf(SYNC, [stampDoc('teacher-a', weeksAgo(1))])
    expect(r.node.sync.current.age).toEqual({ b0: 1 })
  })

  it('counts a teacher who has not synced for over two weeks as overdue', () => {
    const r = rollupOf(SYNC, [
      stampDoc('teacher-a', weeksAgo(1)),
      stampDoc('teacher-b', weeksAgo(6))
    ])
    expect(r.node.sync.current.age).toEqual({ b0: 1, over: 1 })
  })

  it('counts each teacher once however many times their stamp was rewritten', () => {
    const latest = { ...stampDoc('teacher-a', weeksAgo(1)), _rev: '9-z' }
    const r = rollupOf(SYNC, [stampDoc('teacher-a', weeksAgo(6)), latest])
    expect(r.node.sync.current.age).toEqual({ b0: 1 })
  })

  it('reports a teacher whose stamp carries no instant as never synced, not as ancient', () => {
    const r = rollupOf(SYNC, [
      stampDoc('teacher-a', weeksAgo(1)),
      { ...stampDoc('teacher-b', 0) }
    ])
    expect(r.node.sync.current.age).toEqual({ b0: 1, never: 1 })
  })

  it('keeps a stamp from another school out of this school', () => {
    const r = rollupOf(SYNC, [
      stampDoc('teacher-a', weeksAgo(1), 'S1'),
      stampDoc('teacher-b', weeksAgo(1), 'S2')
    ])
    expect(r.node.sync.current.age).toEqual({ b0: 1 })
  })

  it('carries the authored band labels to the reader', () => {
    const r = rollupOf(SYNC, [stampDoc('teacher-a', weeksAgo(1))])
    expect(r.meta.labels['sync.age.over']).toBe('Teachers not synced for 2 weeks')
    expect(r.meta.labels['sync.age.b0']).toBe('Teachers synced in the last 2 weeks')
  })

  it('puts the stamp on the row of the user it belongs to', () => {
    const r = rollupOf(SYNC, [stampDoc('teacher-a', weeksAgo(1))])
    const keys = r.teachers.map(row => row.teacherKey)
    expect(keys).toContain('teacher-a')
    const row = r.teachers.find(t => t.teacherKey === 'teacher-a')
    expect(row.sync.current.since.value).toBe(weeksAgo(1))
  })
})
