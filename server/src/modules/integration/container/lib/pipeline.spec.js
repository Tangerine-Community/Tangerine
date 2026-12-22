/**
 * The wedge worker's pipeline: pre-flight, dead letters, retry, conflict union, and one change end to
 * end.
 *
 * Every dependency is injected, so what is under test is ORDERING and FAILURE HANDLING rather than
 * CouchDB. The database mock is keyed `<dbName>/<docId>`: keyed by document id alone it could not
 * detect cross-database access, which is the entire point of a cross-group worker.
 */

const {
  preflight, checkSourceIdentity, createSerializer, createDeadLetters, withRetry, createCompactor,
  readDigest, writeDigest, processChange, createDigestManifest, DIGEST_ID_PREFIX
} = require('./pipeline.js')
const { DigestRefusal, digestDocId } = require('../../../../../../shared/integration/digest.js')

const LEVELS = ['Region', 'District', 'School']

const PIPELINE = {
  id: 'coach-school-digest',
  _id: 'integration-pipeline:coach-school-digest',
  // The group the authoring route checked `can_access_data` on. The worker now checks that it is
  // also the group this worker is actually subscribed to -- see the pre-flight tests.
  source: { groupId: 'group-source' },
  locationLevels: LEVELS,
  correlate: { by: 'location', levels: ['School', 'District'] },
  partitionBy: { by: 'location', level: 'teacher', fallback: 'createdBy' },
  periods: ['current'],
  retain: { week: 8, month: 12 },
  errors: { maxDocBytes: 1000000 },
  inputs: [{
    id: 'usage',
    match: { 'doc:type': 'usage-log' },
    aggregate: [
      { fn: 'count', as: 'n' },
      { fn: 'sum', field: 'input:seconds', as: 'seconds' }
    ]
  }]
}

const usageChange = (id = 'usage-1', overrides = {}) => ({
  id,
  doc: {
    _id: id,
    _rev: '1-a',
    type: 'usage-log',
    timestamp: Date.UTC(2026, 8, 15),
    location: { Region: 'TZ52', District: 'D1', School: 'S1', teacher: 'T-01' },
    items: [{ inputs: [{ name: 'seconds', value: 120 }] }],
    ...overrides
  }
})

const MARKER = { locations: { levels: LEVELS, nodesByLevel: { Region: ['TZ52'], District: ['D1'], School: ['S1'] } } }
const GROUP_META = { _id: 'group-coach', config: { improvedSync: { registrationMode: 'open' } } }

/**
 * A CouchDB stand-in keyed `<dbName>/<docId>`.
 * `log` records every read and write IN ORDER, which is how "ack after the durable write" is proven.
 */
function fakeCouch (dbName, seed = {}) {
  const store = {}
  for (const [id, doc] of Object.entries(seed)) store[`${dbName}/${id}`] = doc
  const log = []
  return {
    dbName,
    store,
    log,
    branches: {},
    async get (docId, { conflicts, rev } = {}) {
      log.push(`get ${dbName}/${docId}${rev ? `?rev=${rev}` : ''}`)
      if (rev) {
        const branch = (this.branches[`${dbName}/${docId}`] || []).find(b => b._rev === rev)
        if (!branch) { const e = new Error('missing'); e.status = 404; throw e }
        return branch
      }
      const doc = store[`${dbName}/${docId}`]
      if (!doc) { const e = new Error('missing'); e.status = 404; throw e }
      const conflictRevs = (this.branches[`${dbName}/${docId}`] || []).map(b => b._rev)
      return conflicts && conflictRevs.length ? { ...doc, _conflicts: conflictRevs } : { ...doc }
    },
    async put (doc) {
      log.push(`put ${dbName}/${doc._id}`)
      store[`${dbName}/${doc._id}`] = { ...doc, _rev: '2-x' }
      return { ok: true, rev: '2-x' }
    },
    async remove (docId, rev) {
      log.push(`remove ${dbName}/${docId}?rev=${rev}`)
      this.branches[`${dbName}/${docId}`] =
        (this.branches[`${dbName}/${docId}`] || []).filter(b => b._rev !== rev)
      return { ok: true }
    },
    async allDigestIds (prefix) {
      log.push(`allDigestIds ${dbName}/${prefix}`)
      return Object.keys(store)
        .filter(key => key.startsWith(`${dbName}/${prefix}`))
        .map(key => key.slice(dbName.length + 1))
    },
    async allDigests (prefix) {
      log.push(`allDigests ${dbName}/${prefix}`)
      return Object.keys(store)
        .filter(key => key.startsWith(`${dbName}/${prefix}`))
        .map(key => ({ ...store[key] }))
    }
  }
}

/**
 * MASTER and DELIVERED live in DIFFERENT databases: the master (contributions) in the server-only
 * `<group>-integration`, the delivered projection (rollup only) in the group database. Memoised per
 * destination so a test keeps saying `fakeCouch('group-coach')` and reaches its master through
 * `master(db)`.
 */
const STATES = new WeakMap()
function stateFor (db, seed) {
  if (!STATES.has(db)) STATES.set(db, fakeCouch(`${db.dbName}-integration`, seed))
  return STATES.get(db)
}
const master = (db, docId = 'digest:School:S1') => stateFor(db).store[`${db.dbName}-integration/${docId}`]

function fakeDeadLetters () {
  const written = []
  return {
    written,
    get count () { return written.length },
    async record (reason, payload) { written.push({ reason, ...payload }); return { reason } }
  }
}

describe('preflight -- refuse to run rather than accumulate digests nobody syncs', () => {

  const args = extra => ({ groupMeta: GROUP_META, marker: MARKER, pipeline: PIPELINE, paidAllowance: 'unlimited', sourceGroupId: 'group-source', ...extra })

  // ADMIT first.
  it('admits a correctly configured destination', () => {
    expect(preflight(args())).toEqual({ ok: true, failures: [], warnings: [] })
  })

  it('refuses a destination with no groups document -- the typo case', () => {
    const { ok, failures } = preflight(args({ groupMeta: null }))
    expect(ok).toBe(false)
    expect(failures.map(f => f.check)).toContain('destination-group-missing')
  })

  // A legacy destination is not a cosmetic problem: the coach tablet offers the digest back, the
  // guard refuses it, and a forbidden inside a 2xx _bulk_docs retries every five seconds forever.
  it('refuses a LEGACY destination', () => {
    const { failures } = preflight(args({ groupMeta: { _id: 'g', config: {} } }))
    expect(failures.map(f => f.check)).toContain('destination-not-on-improved-sync')
  })

  it('refuses when the destination has no location snapshot', () => {
    expect(preflight(args({ marker: null })).failures.map(f => f.check))
      .toContain('destination-has-no-location-snapshot')
    expect(preflight(args({ marker: { locations: { levels: [] } } })).failures.map(f => f.check))
      .toContain('destination-has-no-location-snapshot')
  })

  it('refuses a correlate level that is not on the destination list', () => {
    const pipeline = { ...PIPELINE, correlate: { levels: ['School', 'Ward'] } }
    const { failures } = preflight(args({ pipeline }))
    expect(failures).toEqual([{ check: 'level-not-on-destination-list', detail: 'Ward' }])
  })

  // ⛔ A LEVEL DISAGREEMENT IS A WARNING, NOT A REFUSAL, and the reason is that the real control
  // lives elsewhere. The per-contribution node check (`node-not-on-destination-location-list`)
  // compares the ids the DATA actually produced against the destination's own list, which is both
  // narrower and more accurate than comparing two level vocabularies at startup. Refusing here
  // blocked a legitimate setup: the coach list carries a `Teacher` level below the pipeline's
  // School grain, and may list schools the teacher app does not cover at all.
  it('ADMITS a destination list that is deeper than the pipeline declares, and warns', () => {
    const marker = { locations: { levels: [...LEVELS, 'Teacher'], nodesByLevel: { School: ['S1'] } } }
    const { ok, failures, warnings } = preflight(args({ marker }))
    expect(ok).toBe(true)
    expect(failures).toEqual([])
    expect(warnings.map(w => w.check)).toContain('location-levels-disagree-with-destination')
  })

  it('admits a reordered list too -- the node check is what refuses an undeliverable id', () => {
    const pipeline = { ...PIPELINE, locationLevels: ['Region', 'School', 'District'] }
    const { ok, warnings } = preflight(args({ pipeline }))
    expect(ok).toBe(true)
    expect(warnings.map(w => w.check)).toContain('location-levels-disagree-with-destination')
  })

  // REFUSE as well as ADMIT: the warning must not fire on a configuration that agrees, or an
  // operator learns to ignore it.
  it('does not warn when the two lists agree', () => {
    expect(preflight(args()).warnings).toEqual([])
  })

  // A correlate level that is absent is still a REFUSAL -- it is the pipeline asking for a level
  // the destination cannot deliver at all, not a vocabulary that merely runs deeper.
  it('still refuses a correlate level the destination does not have, deeper list or not', () => {
    const marker = { locations: { levels: [...LEVELS, 'Teacher'], nodesByLevel: { School: ['S1'] } } }
    const pipeline = { ...PIPELINE, correlate: { levels: ['Ward'] } }
    expect(preflight(args({ marker, pipeline })).ok).toBe(false)
  })

  it('refuses a metered install, and ignores the check when the allowance is not configured', () => {
    expect(preflight(args({ paidAllowance: '5000' })).failures.map(f => f.check))
      .toContain('paid-allowance-not-unlimited')
    expect(preflight(args({ paidAllowance: undefined })).ok).toBe(true)
  })

  it('refuses an output kind this worker does not implement, and admits the one it does', () => {
    // The authoring route refuses this too, but the route is not the only way a definition lands in
    // the definitions database -- anyone with the admin credential can PUT one straight into CouchDB.
    // Folding an unimplemented kind as a digest is a fail-OPEN: no error, no log line, wrong pipeline.
    const kinded = (kind) => Object.assign({}, PIPELINE, { output: { kind } })
    expect(preflight(args({ pipeline: kinded('form-input') })).failures.map(f => f.check))
      .toContain('unsupported-output-kind')
    // THE ADMIT CASE, both spellings: explicit and absent.
    expect(preflight(args({ pipeline: kinded('digest') })).ok).toBe(true)
    expect(preflight(args({ pipeline: PIPELINE })).ok).toBe(true)
  })

  /**
   * ⛔ THE AUTHORING ROUTE'S DUAL-GROUP CHECK WAS BOUND TO A LABEL, NOT TO THE DATA.
   *
   * `routes.js` gates a pipeline write on `can_access_data` for the `source.groupId` in the BODY.
   * Nothing downstream ever read that field: which database this worker reads is fixed by one
   * container env var, so a caller could name a group they legitimately hold, pass the check, and
   * have the worker fold a DIFFERENT group's documents into their destination. The same move
   * re-labels a pipeline somebody else authored.
   *
   * The binding belongs here, for the same reason `unsupported-output-kind` is here and not only in
   * the route: anyone holding the admin credential this worker itself uses can write a definition
   * straight into the definitions database, and a declared source nobody ever compares is a check
   * that reads as passing while enforcing nothing.
   */
  it('refuses a pipeline whose declared source is not the group this worker reads', () => {
    const elsewhere = { ...PIPELINE, source: { groupId: 'group-somewhere-else' } }
    const { ok, failures } = preflight(args({ pipeline: elsewhere }))
    expect(ok).toBe(false)
    expect(failures).toContainEqual({
      check: 'pipeline-source-not-subscribed',
      detail: { declared: 'group-somewhere-else', subscribed: 'group-source' }
    })
  })

  // Fail CLOSED, the same way the route does: with no source group there is nothing to compare, and
  // "nothing to compare" must never read as "the comparison passed". The route refuses to WRITE one
  // without a source, so a definition lacking it came in through the admin credential.
  it('refuses a pipeline that declares no source group at all', () => {
    for (const source of [undefined, {}, { groupId: '' }]) {
      const { ok, failures } = preflight(args({ pipeline: { ...PIPELINE, source } }))
      expect(ok).toBe(false)
      expect(failures.map(f => f.check)).toContain('pipeline-source-not-subscribed')
    }
  })

  // And closed on the other side too: if the worker cannot say which group it is reading, it cannot
  // prove any definition belongs to it.
  it('refuses every pipeline when the worker cannot name its own source', () => {
    expect(preflight(args({ sourceGroupId: null })).failures.map(f => f.check))
      .toContain('source-group-unknown')
    expect(preflight(args({ sourceGroupId: '' })).failures.map(f => f.check))
      .toContain('source-group-unknown')
  })

  // THE ADMIT CASE. A refusal alone proves nothing.
  it('admits the pipeline whose source IS the subscribed group', () => {
    expect(preflight(args()).ok).toBe(true)
  })

  it('reports EVERY failure at once, so a restart is not needed per problem', () => {
    const { failures } = preflight({ groupMeta: null, marker: null, pipeline: PIPELINE, paidAllowance: '1', sourceGroupId: 'group-source' })
    expect(failures.map(f => f.check).sort()).toEqual([
      'destination-group-missing',
      'destination-has-no-location-snapshot',
      'paid-allowance-not-unlimited'
    ])
  })
})

describe('checkSourceIdentity -- a restored source would silently process nothing forever', () => {

  const info = { uuid: 'u1', instance_start_time: '1000' }

  it('adopts an identity on the very first run', () => {
    expect(checkSourceIdentity(null, info)).toEqual({ action: 'adopt', identity: 'u1:1000' })
  })

  it('is ok when the source is the same database it was', () => {
    expect(checkSourceIdentity('u1:1000', info).action).toBe('ok')
  })

  it('demands a reset when EITHER the uuid or the start time changed', () => {
    expect(checkSourceIdentity('u1:1000', { uuid: 'u1', instance_start_time: '2000' }).action).toBe('reset')
    expect(checkSourceIdentity('u1:1000', { uuid: 'u2', instance_start_time: '1000' }).action).toBe('reset')
  })

  it('treats a server that reports neither field as one identity, not as a reset every poll', () => {
    expect(checkSourceIdentity(':', {}).action).toBe('ok')
  })
})

describe('createSerializer -- writes to one destination document do not race', () => {

  it('runs same-key work strictly in order', async () => {
    const run = createSerializer()
    const order = []
    const slow = ms => new Promise(r => setTimeout(r, ms))
    await Promise.all([
      run('digest:School:S1', async () => { await slow(20); order.push('first') }),
      run('digest:School:S1', async () => { order.push('second') })
    ])
    expect(order).toEqual(['first', 'second'])
  })

  it('does not serialise different keys against each other', async () => {
    const run = createSerializer()
    const order = []
    const slow = ms => new Promise(r => setTimeout(r, ms))
    await Promise.all([
      run('a', async () => { await slow(20); order.push('a') }),
      run('b', async () => { order.push('b') })
    ])
    expect(order).toEqual(['b', 'a'])
  })

  it('a rejection reaches the caller but does not poison the next write to that key', async () => {
    const run = createSerializer()
    await expect(run('k', async () => { throw new Error('boom') })).rejects.toThrow('boom')
    await expect(run('k', async () => 'ok')).resolves.toBe('ok')
  })
})

describe('dead letters are files, replayable by document id', () => {

  it('names the file after the document and records the reason', async () => {
    const files = {}
    const dead = createDeadLetters({
      dir: '/data/dead', writeFile: async (p, c) => { files[p] = c }, now: () => '2026-09-15T10:00:00.000Z'
    })
    await dead.record('source-doc-has-no-location', { change: usageChange(), pipelineId: 'p1', detail: 'x' })
    const [path] = Object.keys(files)
    expect(path).toBe('/data/dead/2026-09-15T10-00-00-000Z-usage-1.json')
    expect(JSON.parse(files[path])).toMatchObject({ reason: 'source-doc-has-no-location', docId: 'usage-1', pipelineId: 'p1' })
    expect(dead.count).toBe(1)
    // The heartbeat reports this: a count with no reason is not actionable at 3am.
    expect(dead.last).toBe('source-doc-has-no-location')
  })

  // BOUNDARY: the id that could not be templated is exactly the id a file name must not take either.
  it('never puts an unsafe document id in the file name', async () => {
    const files = {}
    const dead = createDeadLetters({ dir: '/d', writeFile: async (p, c) => { files[p] = c }, now: () => 'T' })
    await dead.record('unsafe-source-doc-id', { change: { id: '../../etc/passwd' } })
    // Substituted, not rejected: a colon-bearing Tangerine id must stay readable in the file name,
    // and nothing that survives the substitution can traverse a path.
    expect(Object.keys(files)).toEqual(['/d/T-.._.._etc_passwd.json'])
    expect(JSON.parse(files['/d/T-.._.._etc_passwd.json']).docId).toBe('../../etc/passwd')
  })

  it('falls back to `unknown` for a change with no id at all', async () => {
    const files = {}
    const dead = createDeadLetters({ dir: '/d', writeFile: async (p, c) => { files[p] = c }, now: () => 'T' })
    await dead.record('change-has-no-doc', { change: {} })
    expect(Object.keys(files)).toEqual(['/d/T-unknown.json'])
  })
})

describe('withRetry -- a failed delivery is retried, an invalid message never is', () => {

  const noSleep = () => Promise.resolve()

  it('returns the first success without sleeping', async () => {
    expect(await withRetry(async () => 'ok', { retryTimeoutMs: 0, sleep: noSleep })).toBe('ok')
  })

  it('retries a transport failure and returns the eventual success', async () => {
    let calls = 0
    const result = await withRetry(
      async () => { calls += 1; if (calls < 3) throw new Error('ECONNREFUSED'); return 'ok' },
      { retryTimeoutMs: 10000, sleep: noSleep, now: () => 0 }
    )
    expect([result, calls]).toEqual(['ok', 3])
  })

  // BOUNDARY: at the deadline it gives up, so the caller can dead-letter rather than spin forever.
  it('gives up once the retry timeout has passed', async () => {
    let clock = 0
    await expect(withRetry(
      async () => { throw new Error('ECONNREFUSED') },
      { retryTimeoutMs: 100, sleep: async () => { clock += 100 }, now: () => clock }
    )).rejects.toThrow('ECONNREFUSED')
  })

  it('never retries a DigestRefusal -- waiting does not give a document a location', async () => {
    let calls = 0
    await expect(withRetry(
      async () => { calls += 1; throw new DigestRefusal('source-doc-has-no-location') },
      { retryTimeoutMs: 100000, sleep: noSleep, now: () => 0 }
    )).rejects.toThrow(DigestRefusal)
    expect(calls).toBe(1)
  })
})

describe('readDigest -- a losing conflict branch must not vanish from the rollup', () => {

  it('returns null for a digest that does not exist yet', async () => {
    expect(await readDigest(fakeCouch('group-coach'), 'digest:School:S1')).toEqual({ doc: null, losingRevs: [] })
  })

  it('returns the document untouched when there are no conflicts', async () => {
    const db = fakeCouch('group-coach', { 'digest:School:S1': { _id: 'digest:School:S1', contributions: { a: { sources: {} } } } })
    const { doc, losingRevs } = await readDigest(db, 'digest:School:S1')
    expect(losingRevs).toEqual([])
    expect(Object.keys(doc.contributions)).toEqual(['a'])
  })

  it('UNIONS every branch, so a slot held only by a loser survives', async () => {
    const db = fakeCouch('group-coach', { 'digest:School:S1': {
      _id: 'digest:School:S1', _rev: '3-win', contributions: { 'coach-school-digest:current:usage:T-01': { sources: { u1: { values: {} } } } }
    } })
    db.branches['group-coach/digest:School:S1'] = [{
      _id: 'digest:School:S1', _rev: '3-lose',
      contributions: {
        'coach-school-digest:current:usage:T-01': { sources: { u2: { values: {} } } },
        'coach-school-digest:current:usage:T-02': { sources: { u3: { values: {} } } }
      }
    }]
    const { doc, losingRevs } = await readDigest(db, 'digest:School:S1')
    expect(losingRevs).toEqual(['3-lose'])
    expect(Object.keys(doc.contributions).sort()).toEqual(['coach-school-digest:current:usage:T-01', 'coach-school-digest:current:usage:T-02'])
    expect(Object.keys(doc.contributions['coach-school-digest:current:usage:T-01'].sources).sort()).toEqual(['u1', 'u2'])
  })
})

describe('writeDigest', () => {

  const contribution = (docId, seconds, slotKey = 'coach-school-digest:current:usage:T-01') => ({
    slotKey, period: slotKey.split(':')[1], inputId: 'usage', teacherKey: 'T-01',
    source: { docId, rev: '1-a', values: { 'input:seconds': seconds } }
  })
  const opts = extra => ({
    docId: 'digest:School:S1', level: 'School', nodeId: 'S1',
    location: { Region: 'TZ52', District: 'D1', School: 'S1' },
    pipeline: PIPELINE, createdBy: 'svc', now: 't0', ...extra
  })

  it('creates the digest with its full ancestry, rosterOwned and a computed rollup', async () => {
    const db = fakeCouch('group-coach')
    await writeDigest(stateFor(db), db, opts({ contributions: [contribution('u1', 120)] }))
    const written = db.store['group-coach/digest:School:S1']
    expect(written.rosterOwned).toBe(true)
    expect(written.form).toEqual({ id: 'integration-digest' })
    expect(written.location).toEqual({ Region: 'TZ52', District: 'D1', School: 'S1' })
    expect(written.rollup.teachers[0]).toEqual({ teacherKey: 'T-01', usage: { current: { n: 1, seconds: 120 } } })
    expect(written.classId).toBeUndefined()
  })

  it('is idempotent: replaying the same source leaves the rollup identical', async () => {
    const db = fakeCouch('group-coach')
    await writeDigest(stateFor(db), db, opts({ contributions: [contribution('u1', 120)] }))
    const first = JSON.stringify(db.store['group-coach/digest:School:S1'].rollup)
    await writeDigest(stateFor(db), db, opts({ contributions: [contribution('u1', 120)] }))
    expect(JSON.stringify(db.store['group-coach/digest:School:S1'].rollup)).toBe(first)
  })

  it('accumulates a second source into the same slot', async () => {
    const db = fakeCouch('group-coach')
    await writeDigest(stateFor(db), db, opts({ contributions: [contribution('u1', 120)] }))
    await writeDigest(stateFor(db), db, opts({ contributions: [contribution('u2', 60)] }))
    expect(db.store['group-coach/digest:School:S1'].rollup.node.usage.current).toEqual({ n: 2, seconds: 180 })
  })

  it('removes one source and recomputes, leaving the others', async () => {
    const db = fakeCouch('group-coach')
    await writeDigest(stateFor(db), db, opts({ contributions: [contribution('u1', 120), contribution('u2', 60)] }))
    await writeDigest(stateFor(db), db, opts({ removeSourceDocId: 'u1', location: null }))
    expect(db.store['group-coach/digest:School:S1'].rollup.node.usage.current).toEqual({ n: 1, seconds: 60 })
  })

  it('refreshes a stale ancestry rather than leaving a path no coach matches', async () => {
    const db = fakeCouch('group-coach')
    stateFor(db, { 'digest:School:S1': {
      _id: 'digest:School:S1', level: 'School', location: { School: 'S1' }, contributions: {}, rollup: {}
    } })
    await writeDigest(stateFor(db), db, opts({ contributions: [contribution('u1', 10)] }))
    expect(db.store['group-coach/digest:School:S1'].location)
      .toEqual({ Region: 'TZ52', District: 'D1', School: 'S1' })
  })

  it('REFUSES a digest over the ceiling and writes nothing', async () => {
    const db = fakeCouch('group-coach')
    const pipeline = { ...PIPELINE, errors: { maxDocBytes: 200 } }
    await expect(writeDigest(stateFor(db), db, opts({ pipeline, contributions: [contribution('u1', 120)] })))
      .rejects.toThrow(DigestRefusal)
    expect(db.log.filter(line => line.startsWith('put'))).toEqual([])
    expect(stateFor(db).log.filter(line => line.startsWith('put'))).toEqual([])
  })

  it('deletes losing conflict branches only AFTER the merged write is durable', async () => {
    const db = fakeCouch('group-coach')
    const state = stateFor(db, { 'digest:School:S1': {
      _id: 'digest:School:S1', _rev: '3-win', level: 'School', contributions: {}, rollup: {}
    } })
    state.branches['group-coach-integration/digest:School:S1'] = [{ _id: 'digest:School:S1', _rev: '3-lose', contributions: {} }]
    const result = await writeDigest(state, db, opts({ contributions: [contribution('u1', 10)] }))
    expect(result.merged).toBe(1)
    expect(state.log.indexOf('put group-coach-integration/digest:School:S1'))
      .toBeLessThan(state.log.indexOf('remove group-coach-integration/digest:School:S1?rev=3-lose'))
  })

  it('prunes to the retention window on every write', async () => {
    const db = fakeCouch('group-coach')
    const pipeline = { ...PIPELINE, retain: { week: 1 } }
    await writeDigest(stateFor(db), db, opts({ pipeline, contributions: [
      contribution('u1', 10, 'coach-school-digest:2026-W36:usage:T-01'),
      contribution('u2', 10, 'coach-school-digest:2026-W37:usage:T-01'),
      contribution('u3', 10, 'coach-school-digest:current:usage:T-01')
    ] }))
    expect(Object.keys(master(db).contributions).sort())
      .toEqual(['coach-school-digest:2026-W37:usage:T-01', 'coach-school-digest:current:usage:T-01'])
  })
})

describe('processChange -- one change, end to end', () => {

  const base = extra => {
    const opts = {
      pipeline: PIPELINE, locationNodes: MARKER.locations.nodesByLevel,
      createdBy: 'svc', now: 't0', retryTimeoutMs: 0, sleep: () => Promise.resolve(), ...extra
    }
    if (!opts.state && opts.destination) opts.state = stateFor(opts.destination)
    return opts
  }

  it('writes one digest per configured level, each with its own ancestry', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    const result = await processChange(base({ change: usageChange(), destination: db, deadLetters: dead }))
    expect(result.outcome).toBe('written')
    expect(Object.keys(db.store).sort())
      .toEqual(['group-coach/digest:District:D1', 'group-coach/digest:School:S1'])
    expect(db.store['group-coach/digest:District:D1'].location).toEqual({ Region: 'TZ52', District: 'D1' })
    expect(dead.count).toBe(0)
  })

  // ACK AFTER THE DURABLE WRITE. wedge awaits the action, so this resolving before the put would be
  // exactly the reporting-worker defect: a cursor that advances past a change that never landed.
  it('does not resolve until the destination write has happened', async () => {
    const db = fakeCouch('group-coach')
    const seen = []
    const slowPut = db.put.bind(db)
    db.put = async doc => { await new Promise(r => setTimeout(r, 10)); seen.push('put'); return slowPut(doc) }
    await processChange(base({ change: usageChange(), destination: db, deadLetters: fakeDeadLetters() }))
    seen.push('resolved')
    expect(seen).toEqual(['put', 'put', 'resolved'])
  })

  it('skips a document that matches no input, without a dead letter', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    const change = usageChange('att-1', { type: 'attendance' })
    expect((await processChange(base({ change, destination: db, deadLetters: dead }))).outcome).toBe('skipped')
    expect([Object.keys(db.store).length, dead.count]).toEqual([0, 0])
  })

  // ⛔ RULE CHANGED 2026-09-16, owner's decision. A wanted row with no location used to be
  // dead-lettered, which read as a pipeline failure when the truth was "this data cannot be
  // attributed". It now lands in a per-level bucket that carries NO location stamp, so it is
  // counted server-side and delivered to nobody.
  it('buckets a source document with no location rather than dead-lettering it', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    const change = usageChange('usage-2', { location: undefined })
    const result = await processChange(base({ change, destination: db, deadLetters: dead }))
    expect(result.outcome).toBe('written')
    expect(dead.count).toBe(0)
    expect(Object.keys(db.store).sort()).toEqual([
      'group-coach/digest:District:no-location', 'group-coach/digest:School:no-location'
    ])
    // The safety property: no location stamp, so `pull-selector.js` can match no coach.
    expect(db.store['group-coach/digest:School:no-location'].location).toEqual({})
  })

  // ⛔ MEASURED against couchdb-wedge@1.2.5: its batch loop calls `db.changes({include_docs: false})`,
  // so EVERY change reaches the action with no `doc`. Without this fetch the pipeline dead-letters the
  // entire feed while reporting each one as a bad change.
  it('fetches the document when the change carries none -- wedge passes include_docs: false', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    const full = usageChange('usage-9').doc
    const source = { get: async (id) => (id === 'usage-9' ? full : (() => { const e = new Error('missing'); e.status = 404; throw e })()) }
    const result = await processChange(base({
      change: { id: 'usage-9', seq: 12 }, source, destination: db, deadLetters: dead
    }))
    expect(result.outcome).toBe('written')
    expect(Object.keys(db.store).sort()).toEqual(['group-coach/digest:District:D1', 'group-coach/digest:School:S1'])
    expect(dead.count).toBe(0)
  })

  it('SKIPS a change whose document has vanished -- a delete that raced the fetch is not a failure', async () => {
    const dead = fakeDeadLetters()
    const source = { get: async () => { const e = new Error('missing'); e.status = 404; throw e } }
    const result = await processChange(base({
      change: { id: 'gone' }, source, destination: fakeCouch('g'), deadLetters: dead
    }))
    expect(result.outcome).toBe('skipped')
    expect(dead.count).toBe(0)
  })

  it('dead-letters a change that carries no document and cannot be fetched either', async () => {
    const dead = fakeDeadLetters()
    const result = await processChange(base({ change: { id: 'x' }, destination: fakeCouch('g'), deadLetters: dead }))
    expect(result.reason).toBe('change-has-no-doc')
    expect(dead.written[0].reason).toBe('change-has-no-doc')
  })

  // A node id minted in the SOURCE group's list that does not exist in the destination's produces a
  // digest that syncs to nobody. Silent by nature, so it is a dead letter, not a warning.
  it('dead-letters an unknown node but still delivers the levels that ARE on the list', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    const change = usageChange('usage-3', {
      location: { Region: 'TZ52', District: 'D1', School: 'S-NOT-ON-LIST', teacher: 'T-01' }
    })
    const result = await processChange(base({ change, destination: db, deadLetters: dead }))
    expect(result.outcome).toBe('written')
    expect(Object.keys(db.store)).toEqual(['group-coach/digest:District:D1'])
    expect(dead.written.map(d => d.reason)).toEqual(['node-not-on-destination-location-list'])
  })

  it('delivers everything when no location snapshot is supplied -- the check is opt-in per level', async () => {
    const db = fakeCouch('group-coach')
    const change = usageChange('usage-4', {
      location: { Region: 'TZ52', District: 'D1', School: 'S-NEW', teacher: 'T-01' }
    })
    await processChange(base({ change, destination: db, deadLetters: fakeDeadLetters(), locationNodes: null }))
    expect(Object.keys(db.store).sort())
      .toEqual(['group-coach/digest:District:D1', 'group-coach/digest:School:S-NEW'])
  })

  it('removes a deleted sources contribution from every digest that held it', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    await processChange(base({ change: usageChange('usage-1'), destination: db, deadLetters: dead }))
    await processChange(base({ change: usageChange('usage-2'), destination: db, deadLetters: dead }))

    const result = await processChange(base({
      change: { id: 'usage-1', deleted: true }, destination: db, deadLetters: dead
    }))
    expect(result.outcome).toBe('deleted')
    expect(result.touched.sort()).toEqual(['digest:District:D1', 'digest:School:S1'])
    expect(db.store['group-coach/digest:School:S1'].rollup.node.usage.current).toEqual({ n: 1, seconds: 120 })
    expect(dead.count).toBe(0)
  })

  // ⛔ MEASURED on the rig 2026-10-29: a replay hit ~2900 deletions in a row and every one rewrote all
  // ~146 digests (master AND delivered), so a batch of 100 took 15 minutes instead of 5 seconds and
  // each deletion pushed a fresh revision of every digest to every coach tablet. A digest that never
  // held the row has nothing to change and must not be written.
  it('a deletion writes only the digests that held the row -- the rest are left alone', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    const elsewhere = usageChange('usage-2', { location: { Region: 'TZ52', District: 'D2', School: 'S2', teacher: 'T-02' } })
    await processChange(base({ change: usageChange('usage-1'), destination: db, deadLetters: dead, locationNodes: null }))
    await processChange(base({ change: elsewhere, destination: db, deadLetters: dead, locationNodes: null }))
    db.log.length = 0
    stateFor(db).log.length = 0

    const result = await processChange(base({
      change: { id: 'usage-1', deleted: true }, destination: db, deadLetters: dead, locationNodes: null
    }))
    expect(result.touched.sort()).toEqual(['digest:District:D1', 'digest:School:S1'])
    const puts = [...db.log, ...stateFor(db).log].filter(line => line.startsWith('put'))
    expect(puts.filter(line => /D2|S2/.test(line))).toEqual([])
    expect(puts.filter(line => /D1|S1/.test(line))).toHaveLength(4)
    expect(dead.count).toBe(0)
  })

  it('treats an ARCHIVED source the same as a deleted one', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    await processChange(base({ change: usageChange('usage-1'), destination: db, deadLetters: dead }))
    await processChange(base({
      change: usageChange('usage-1', { archived: true }), destination: db, deadLetters: dead
    }))
    expect(master(db).contributions).toEqual({})
  })

  it('dead-letters a deletion whose document id could not be templated', async () => {
    const dead = fakeDeadLetters()
    const result = await processChange(base({
      change: { id: '../_security', deleted: true }, destination: fakeCouch('g'), deadLetters: dead
    }))
    expect(result).toEqual({ outcome: 'dead-lettered', reason: 'unsafe-source-doc-id' })
    expect(dead.written[0].reason).toBe('unsafe-source-doc-id')
  })

  it('scans only the digest range, never the whole destination database', async () => {
    const db = fakeCouch('group-coach', { 'student-registration-1': { _id: 'student-registration-1' } })
    await processChange(base({ change: { id: 'usage-1', deleted: true }, destination: db, deadLetters: fakeDeadLetters() }))
    expect(stateFor(db).log[0]).toBe(`allDigestIds group-coach-integration/${DIGEST_ID_PREFIX}`)
    expect(stateFor(db).log.filter(line => line.includes('student-registration'))).toEqual([])
  })

  // A poison document must never stall the pipeline: the failure is recorded and the batch advances.
  it('dead-letters a delivery that exhausts its retry budget, and does NOT throw', async () => {
    const db = fakeCouch('group-coach')
    db.put = async () => { throw new Error('ECONNREFUSED') }
    const dead = fakeDeadLetters()
    let clock = 0
    const result = await processChange(base({
      change: usageChange(), destination: db, deadLetters: dead,
      retryTimeoutMs: 100, sleep: async () => { clock += 100 }, clock: () => clock
    }))
    expect(result.outcome).toBe('dead-lettered')
    expect(dead.written.map(d => d.reason)).toEqual(['delivery-failed', 'delivery-failed'])
  })

  it('dead-letters an over-ceiling digest without retrying it', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    let puts = 0
    const realPut = db.put.bind(db)
    db.put = async doc => { puts += 1; return realPut(doc) }
    await processChange(base({
      change: usageChange(), destination: db, deadLetters: dead,
      pipeline: { ...PIPELINE, errors: { maxDocBytes: 200 } }, retryTimeoutMs: 100000
    }))
    expect(dead.written.map(d => d.reason)).toEqual(['digest-too-large', 'digest-too-large'])
    expect(puts).toBe(0)
  })

  it('serialises concurrent changes that land on the same digest', async () => {
    const db = fakeCouch('group-coach')
    const serializer = createSerializer()
    const realPut = db.put.bind(db)
    db.put = async doc => { await new Promise(r => setTimeout(r, 5)); return realPut(doc) }
    await Promise.all([
      processChange(base({ change: usageChange('usage-1'), destination: db, deadLetters: fakeDeadLetters(), serializer })),
      processChange(base({ change: usageChange('usage-2'), destination: db, deadLetters: fakeDeadLetters(), serializer }))
    ])
    // Without serialisation the second read would race the first write and lose one source.
    expect(db.store[`group-coach/${digestDocId('School', 'S1')}`].rollup.node.usage.current)
      .toEqual({ n: 2, seconds: 240 })
  })
})

// ---------------------------------------------------------------------------------------------
// The heartbeat. The backend screen reads worker liveness out of the marker document, because the
// two containers share no filesystem -- `state.json` lives on the host beside the worker and the
// Tangerine process cannot see it. D4's rule is the thing these tests hold: the worker writes a
// STATUS, never a path and never a credential.
// ---------------------------------------------------------------------------------------------
describe('createHeartbeat', () => {

  const marker = (status) => ({ _id: 'integration-pipeline', _rev: '1-a', type: 'integration-pipeline-marker', ...(status ? { status } : {}) })

  function destinationWith (doc) {
    const db = { store: { 'integration-pipeline': doc }, puts: [], conflictsLeft: 0 }
    return {
      db,
      get: async (id) => {
        const found = db.store[id]
        if (!found) { const error = new Error('missing'); error.status = 404; throw error }
        return { ...found }
      },
      put: async (next) => {
        db.puts.push(next)
        if (db.conflictsLeft > 0) {
          db.conflictsLeft -= 1
          // A conflicting writer moved the document on; the heartbeat must re-read, not clobber.
          db.store[next._id] = { ...db.store[next._id], _rev: '2-b', pipelines: ['written-by-someone-else'] }
          const error = new Error('conflict'); error.status = 409; throw error
        }
        db.store[next._id] = { ...next, _rev: '9-z' }
        return { ok: true }
      }
    }
  }

  it('writes the status fields the screen reads', async () => {
    const destination = destinationWith(marker())
    const { createHeartbeat } = require('./pipeline.js')
    const heartbeat = createHeartbeat({ destination, intervalMs: 0, now: () => 1000 })

    await heartbeat.beat({ endTime: '2026-09-16T09:00:00.000Z', lastSeq: '120-abc', lag: 7, deadLetterCount: 3, lastError: 'source-doc-has-no-location' })

    expect(destination.db.store['integration-pipeline'].status).toEqual({
      endTime: '2026-09-16T09:00:00.000Z',
      lastSeq: '120-abc',
      lag: 7,
      deadLetterCount: 3,
      lastError: 'source-doc-has-no-location'
    })
  })

  // ⛔ MEASURED on the rig 2026-11-25: `action.js` computed `lag` with `sourceDb.info()` on EVERY
  // change, one HTTP round trip per change, to fill a field the throttle then threw away on all but
  // one beat per interval. The figure only exists on the source, so it cannot be cached -- it has to
  // be fetched late, after the throttle has decided this beat will actually be written.
  it('does not pay for a late field on a throttled beat', async () => {
    const recent = marker()
    recent.status = { endTime: new Date(1000).toISOString() }
    const destination = destinationWith(recent)
    const { createHeartbeat } = require('./pipeline.js')
    const heartbeat = createHeartbeat({ destination, intervalMs: 30000, now: () => 1000 })

    let asked = 0
    const result = await heartbeat.beat({ lastSeq: '120-abc' }, async () => { asked++; return { lag: 7 } })

    expect(result).toEqual({ written: false, skipped: true })
    expect(asked).toBe(0)
  })

  // THE ADMIT CASE: the field must still reach the marker on the beat that is written.
  it('asks for the late field once, and writes it, on a beat that goes through', async () => {
    const destination = destinationWith(marker())
    const { createHeartbeat } = require('./pipeline.js')
    const heartbeat = createHeartbeat({ destination, intervalMs: 0, now: () => 1000 })

    let asked = 0
    await heartbeat.beat({ lastSeq: '120-abc' }, async () => { asked++; return { lag: 7 } })

    expect(asked).toBe(1)
    expect(destination.db.store['integration-pipeline'].status).toEqual({ lastSeq: '120-abc', lag: 7 })
  })

  // A heartbeat must never be the thing that fails a batch: the lag is a nicety, the beat is not.
  it('still beats when the late field cannot be fetched', async () => {
    const destination = destinationWith(marker())
    const { createHeartbeat } = require('./pipeline.js')
    const heartbeat = createHeartbeat({ destination, intervalMs: 0, now: () => 1000 })

    await heartbeat.beat({ lastSeq: '120-abc' }, async () => { throw new Error('ECONNREFUSED') })

    expect(destination.db.store['integration-pipeline'].status).toEqual({ lastSeq: '120-abc' })
  })

  it('never writes a path or a credential, whatever it is handed', async () => {
    const destination = destinationWith(marker())
    const { createHeartbeat } = require('./pipeline.js')
    const heartbeat = createHeartbeat({ destination, intervalMs: 0, now: () => 1000 })

    // `state.json` holds the full credentialed url and the action path. A future author reaching for
    // "just put the whole state in" is what this refuses -- the marker replicates to nothing today,
    // but it is a Tangerine-readable document and the rule is that no such document holds a secret.
    await heartbeat.beat({
      endTime: '2026-09-16T09:00:00.000Z',
      url: 'http://admin:password@couchdb:5984/group-a',
      statePath: '/state/state.json',
      actionPath: '/app/action.js'
    })

    const written = destination.db.store['integration-pipeline'].status
    expect(Object.keys(written).sort()).toEqual(['endTime'])
    expect(JSON.stringify(written)).not.toMatch(/password|state\.json|\/app\//)
  })

  it('throttles: one write per interval, however many changes arrive', async () => {
    // The stamps are REAL timestamps because the throttle now reads the marker's own `endTime`
    // rather than a closure variable -- see the process-restart block below for why it had to move.
    const destination = destinationWith(marker())
    const { createHeartbeat } = require('./pipeline.js')
    let clock = Date.parse('2026-09-16T12:00:00.000Z')
    const heartbeat = createHeartbeat({ destination, intervalMs: 30000, now: () => clock })
    const stamp = () => new Date(clock).toISOString()

    await heartbeat.beat({ endTime: stamp() })   // no stored stamp yet -- writes
    await heartbeat.beat({ endTime: stamp() })   // same instant -- skipped
    clock += 29999
    await heartbeat.beat({ endTime: stamp() })   // still inside the interval -- skipped
    clock += 1
    const last = stamp()
    await heartbeat.beat({ endTime: last })      // interval elapsed -- written

    expect(destination.db.puts.length).toBe(2)
    expect(destination.db.store['integration-pipeline'].status.endTime).toBe(last)
  })

  it('re-reads on a 409 rather than clobbering another writer', async () => {
    const destination = destinationWith(marker())
    destination.db.conflictsLeft = 1
    const { createHeartbeat } = require('./pipeline.js')
    const heartbeat = createHeartbeat({ destination, intervalMs: 0, now: () => 1000 })

    await heartbeat.beat({ endTime: 'x' })

    const stored = destination.db.store['integration-pipeline']
    expect(stored.status.endTime).toBe('x')
    // The install's own field survived the retry -- the heartbeat merged onto the NEW revision.
    expect(stored.pipelines).toEqual(['written-by-someone-else'])
  })

  it('a failing heartbeat never fails the change', async () => {
    const destination = destinationWith(marker())
    destination.put = async () => { throw new Error('couch is down') }
    const { createHeartbeat } = require('./pipeline.js')
    const heartbeat = createHeartbeat({ destination, intervalMs: 0, now: () => 1000 })

    // Liveness reporting is diagnostics. A digest that was written durably must not be re-processed
    // because the heartbeat could not be recorded.
    await expect(heartbeat.beat({ endTime: 'x' })).resolves.toEqual({ written: false })
  })

})

describe('compaction in the write path -- the digest stops growing without losing its history', () => {

  // A slot's `sources` map grows by one entry per source document, and a `current:` slot is never
  // pruned at all. Left alone the digest climbs until `assertUnderMaxBytes` REFUSES it and the
  // pipeline stops for that node. `writeDigest` therefore compacts after the fold and before the
  // rollup: settled slots keep their total and lose the rows that produced it.

  const base = extra => {
    const opts = {
      pipeline: PIPELINE, locationNodes: MARKER.locations.nodesByLevel,
      createdBy: 'svc', now: 't0', retryTimeoutMs: 0, sleep: () => Promise.resolve(), ...extra
    }
    if (!opts.state && opts.destination) opts.state = stateFor(opts.destination)
    return opts
  }

  // A pipeline that compacts a `current:` slot the moment it holds more than two source rows, so the
  // behaviour is reachable without writing two hundred changes.
  const TIGHT = { ...PIPELINE, compact: { afterWeeks: 4, maxSources: 2 } }

  const writeMany = async (db, dead, count, pipeline) => {
    for (let i = 0; i < count; i++) {
      await processChange(base({ change: usageChange('usage-' + i), destination: db, deadLetters: dead, pipeline }))
    }
  }

  it('compacts a slot past the cap, keeping the total and dropping the rows', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    await writeMany(db, dead, 3, TIGHT)

    const digest = master(db)
    const slot = digest.contributions['coach-school-digest:current:usage:T-01']
    expect(slot.compacted).toBe(true)
    expect(slot.sources).toBeUndefined()
    expect(slot.sourceCount).toBe(3)
    // THE POINT: the numbers survive. Three rows of 120 seconds each.
    expect(slot.values).toEqual({ n: 3, seconds: 360 })
    expect(digest.rollup.node.usage.current).toEqual({ n: 3, seconds: 360 })
    expect(dead.count).toBe(0)
  })

  it('leaves the slot alone under the cap -- THE ADMIT CASE', async () => {
    const db = fakeCouch('group-coach')
    await writeMany(db, fakeDeadLetters(), 2, TIGHT)
    const slot = master(db).contributions['coach-school-digest:current:usage:T-01']
    expect(slot.compacted).toBeUndefined()
    expect(Object.keys(slot.sources)).toHaveLength(2)
  })

  it('MERGES a later row into a compacted slot, end to end', async () => {
    // Supersedes the 2026-09-16 ruling that this be dead-lettered. The feed is in SEQUENCE order,
    // never period order, so refusing meant a replay sealed every old period on its first row and
    // dropped the rest -- 26 of the first 100 changes, measured on the rig 2026-10-22 -- and a tablet
    // offline past the compaction window lost its uploads the same way in production.
    //
    // This is the test that proves the CALLER passes `pipeline` through to `fold`. Without it the
    // merge cannot know which aggregates to combine and the refusal stands, so a unit test of
    // `foldIntoCompacted` alone would still pass with the wiring missing.
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    await writeMany(db, dead, 3, TIGHT)
    expect(dead.count).toBe(0)

    const result = await processChange(base({
      change: usageChange('usage-late'), destination: db, deadLetters: dead, pipeline: TIGHT
    }))
    expect(result.outcome).toBe('written')
    expect(dead.count).toBe(0)

    const slot = master(db).contributions['coach-school-digest:current:usage:T-01']
    expect(slot.compacted).toBe(true)
    expect(slot.sources).toBeUndefined()
    expect(slot.values).toEqual({ n: 4, seconds: 480 })
    expect(slot.sourceCount).toBe(4)
    // The delivered projection carries the merged number, or the coach reads a stale total.
    expect(master(db).rollup.node.usage.current).toEqual({ n: 4, seconds: 480 })
  })

  it('IGNORES a re-delivered row the compacted slot already holds', async () => {
    // The replay the old refusal existed to prevent. `sourceKeys` answers it: the same change handed
    // over twice must leave the stored total exactly where it was.
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    await writeMany(db, dead, 3, TIGHT)

    await processChange(base({
      change: usageChange('usage-late'), destination: db, deadLetters: dead, pipeline: TIGHT
    }))
    await processChange(base({
      change: usageChange('usage-late'), destination: db, deadLetters: dead, pipeline: TIGHT
    }))

    const slot = master(db).contributions['coach-school-digest:current:usage:T-01']
    expect(slot.values).toEqual({ n: 4, seconds: 480 })
    expect(slot.sourceCount).toBe(4)
    expect(dead.count).toBe(0)
  })

  it('does NOT compact when the pipeline turns both triggers off', async () => {
    // A pipeline may opt out; the digest then grows until `maxDocBytes` refuses it, which is the
    // pre-compaction behaviour and must stay reachable rather than being silently overridden.
    const db = fakeCouch('group-coach')
    const off = { ...PIPELINE, compact: { afterWeeks: null, maxSources: null } }
    await writeMany(db, fakeDeadLetters(), 5, off)
    const slot = master(db).contributions['coach-school-digest:current:usage:T-01']
    expect(slot.compacted).toBeUndefined()
    expect(Object.keys(slot.sources)).toHaveLength(5)
  })

  it('a delete of a row inside a compacted slot dead-letters under its own name', async () => {
    // Not 'delete-failed': the operator needs to know the row was compacted away, because the fix is
    // to rebuild the digest, not to retry the delete.
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    await writeMany(db, dead, 3, TIGHT)

    const result = await processChange(base({
      change: { id: 'usage-1', deleted: true }, destination: db, deadLetters: dead, pipeline: TIGHT
    }))
    expect(result.outcome).toBe('deleted')
    expect(dead.written[dead.written.length - 1].reason).toBe('slot-compacted')
  })

  it('a delete of a row that was never in a compacted slot still applies', async () => {
    // THE ADMIT CASE for deletion: one compacted slot must not freeze deletion for the document.
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    await writeMany(db, dead, 3, TIGHT)
    const before = master(db).contributions['coach-school-digest:current:usage:T-01'].values

    await processChange(base({
      change: { id: 'never-seen', deleted: true }, destination: db, deadLetters: dead, pipeline: TIGHT
    }))
    expect(dead.count).toBe(0)
    expect(master(db).contributions['coach-school-digest:current:usage:T-01'].values).toEqual(before)
  })
})

describe('heartbeat throttling SURVIVES a process restart -- the feedback loop', () => {

  const { createHeartbeat } = require('./pipeline.js')

  // ⛔ MEASURED ON THE RIG 2026-09-16. couchdb-wedge's Subscribe.js runs subscribe-worker-batch.js as
  // a SEPARATE CHILD PROCESS per batch (`exec`), so the action module is re-loaded in a brand-new
  // node process every batch and NO module-scope state survives. A throttle held in a closure
  // variable therefore never engages: every batch beat, every beat wrote the marker, and because the
  // pilot's source group IS its destination group that write was itself a change in the subscribed
  // feed. Closed loop, ~4 writes per second, ~345k marker revisions a day.
  //
  // The second-order damage is what actually hurt: CouchDB's smoosh enqueued the shard every five
  // minutes, started compacting, and logged "Compaction file still behind main file. Retrying."
  // forever -- compaction cannot catch a database being written four times a second. The file sat at
  // 4.86x its active size and no amount of scheduled _compact would have helped.
  //
  // So the throttle must live in the ONLY state that outlives the process: the marker document.

  const markerWith = (endTime) => ({
    _id: 'integration-pipeline', _rev: '1-a', type: 'integration-pipeline-marker',
    status: endTime ? { endTime } : undefined
  })

  const fakeMarkerDb = (marker) => {
    const writes = []
    return {
      writes,
      async get () { return marker },
      async put (doc) { writes.push(doc); marker = { ...doc, _rev: '2-b' }; return { ok: true } }
    }
  }

  it('SKIPS the write when the stored endTime is inside the interval -- fresh process, no memory', async () => {
    const db = fakeMarkerDb(markerWith('2026-09-16T12:00:00.000Z'))
    // A brand-new heartbeat, exactly as a fresh child process would build it.
    const heartbeat = createHeartbeat({
      destination: db, intervalMs: 60000, now: () => Date.parse('2026-09-16T12:00:30.000Z')
    })
    const result = await heartbeat.beat({ endTime: '2026-09-16T12:00:30.000Z' })
    expect(result.skipped).toBe(true)
    expect(db.writes).toEqual([])
  })

  it('WRITES once the interval has passed -- THE ADMIT CASE', async () => {
    // A throttle that never writes is not a fix; the screen would report the worker as never seen.
    const db = fakeMarkerDb(markerWith('2026-09-16T12:00:00.000Z'))
    const heartbeat = createHeartbeat({
      destination: db, intervalMs: 60000, now: () => Date.parse('2026-09-16T12:01:30.000Z')
    })
    expect((await heartbeat.beat({ endTime: '2026-09-16T12:01:30.000Z' })).written).toBe(true)
    expect(db.writes).toHaveLength(1)
  })

  it('WRITES when the marker has never carried a status', async () => {
    const db = fakeMarkerDb(markerWith(null))
    const heartbeat = createHeartbeat({ destination: db, intervalMs: 60000, now: () => 1 })
    expect((await heartbeat.beat({ endTime: 'x' })).written).toBe(true)
  })

  it('WRITES when the stored endTime is unparseable rather than skipping forever', async () => {
    // Fail toward the noisier direction: a corrupt stamp must not silence liveness permanently,
    // because "worker last seen never" is the one thing the screen exists to tell an operator.
    const db = fakeMarkerDb(markerWith('not-a-date'))
    const heartbeat = createHeartbeat({ destination: db, intervalMs: 60000, now: () => Date.now() })
    expect((await heartbeat.beat({ endTime: 'x' })).written).toBe(true)
  })

  it('two independent heartbeats sharing one marker beat ONCE, as two batches would', async () => {
    // The regression in one line: each is a fresh "process", and only the first may write.
    const db = fakeMarkerDb(markerWith(null))
    const at = (iso) => ({ destination: db, intervalMs: 60000, now: () => Date.parse(iso) })
    const first = await createHeartbeat(at('2026-09-16T12:00:00.000Z'))
      .beat({ endTime: '2026-09-16T12:00:00.000Z' })
    const second = await createHeartbeat(at('2026-09-16T12:00:10.000Z'))
      .beat({ endTime: '2026-09-16T12:00:10.000Z' })
    expect(first.written).toBe(true)
    expect(second.skipped).toBe(true)
    expect(db.writes).toHaveLength(1)
  })
})

describe('the worker never re-processes its own writes', () => {

  const base = extra => {
    const opts = {
      pipeline: PIPELINE, locationNodes: MARKER.locations.nodesByLevel,
      createdBy: 'svc', now: 't0', retryTimeoutMs: 0, sleep: () => Promise.resolve(), ...extra
    }
    if (!opts.state && opts.destination) opts.state = stateFor(opts.destination)
    return opts
  }

  // Belt and braces beside the persisted throttle. On this pilot the source group IS the destination
  // group, so the worker's OWN writes appear in the feed it subscribes to. Neither document can ever
  // be a source row, so skipping them by shape keeps the feed genuinely quiet rather than merely slow.
  it('skips the integration-pipeline marker without a dead letter', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    const change = {
      id: 'integration-pipeline',
      doc: { _id: 'integration-pipeline', type: 'integration-pipeline-marker', status: { endTime: 'x' } }
    }
    expect((await processChange(base({ change, destination: db, deadLetters: dead }))).outcome).toBe('skipped')
    expect([Object.keys(db.store).length, dead.count]).toEqual([0, 0])
  })

  it('skips a digest the worker itself wrote', async () => {
    // Same loop, one step further out: a digest write is also a change in the subscribed feed.
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    const change = {
      id: 'digest:School:S1',
      doc: { _id: 'digest:School:S1', type: 'integration-digest', form: { id: 'integration-digest' } }
    }
    expect((await processChange(base({ change, destination: db, deadLetters: dead }))).outcome).toBe('skipped')
    expect([Object.keys(db.store).length, dead.count]).toEqual([0, 0])
  })
})

describe('createCompactor -- scheduled database compaction, opt-in per pipeline', () => {

  // CouchDB compaction is PER DATABASE, not per document: there is no way to compact only the seven
  // digests, so this rewrites the whole destination group file -- every response, every assessment.
  // It is also asynchronous: the POST returns 202 immediately and the work happens in the background.
  //
  // ⭐ It should normally be UNNECESSARY. CouchDB 3's smoosh already auto-compacts any shard whose
  // file/active ratio reaches 2.0. The rig sat at 4.86 only because the worker was writing four times
  // a second and smoosh could never catch up -- see the heartbeat block above. With that fixed smoosh
  // converges on its own, which is why this is OPT-IN and off by default.
  //
  // The throttle lives in the MARKER, for the same reason the heartbeat's does: wedge runs each batch
  // in a fresh process, so a closure variable is not state.

  const markerAt = (compactedAt) => ({
    _id: 'integration-pipeline', _rev: '1-a', type: 'integration-pipeline-marker',
    ...(compactedAt ? { compaction: { at: compactedAt } } : {})
  })

  const fakeDb = (marker, info = { sizes: { file: 100, active: 10 } }) => {
    const calls = []
    return {
      calls,
      async get () { return marker },
      async put (doc) { calls.push({ put: doc }); marker = { ...doc, _rev: '2-b' }; return { ok: true } },
      async info () { return info },
      async compact () { calls.push({ compact: true }); return { ok: true } }
    }
  }

  const at = (iso) => Date.parse(iso)

  it('does NOTHING when the pipeline has not asked for it -- THE DEFAULT', async () => {
    // Off by default: smoosh is the right mechanism and this exists for installs where it is not.
    const db = fakeDb(markerAt(null))
    const result = await createCompactor({ destination: db, settings: {}, now: () => at('2026-09-16T12:00:00Z') }).run()
    expect(result).toEqual({ compacted: false, reason: 'not-enabled' })
    expect(db.calls).toEqual([])
  })

  it('compacts when enabled, the ratio is over the threshold and the interval has passed', async () => {
    // THE ADMIT CASE.
    const db = fakeDb(markerAt('2026-09-16T00:00:00.000Z'), { sizes: { file: 1000, active: 200 } })
    const result = await createCompactor({
      destination: db,
      settings: { enabled: true, minRatio: 2, everyHours: 6 },
      now: () => at('2026-09-16T12:00:00Z')
    }).run()
    expect(result.compacted).toBe(true)
    expect(result.ratio).toBe(5)
    expect(db.calls.some(call => call.compact)).toBe(true)
    // The run is stamped on the marker, which is what the NEXT process reads instead of a closure.
    expect(db.calls.some(call => call.put && call.put.compaction.at === '2026-09-16T12:00:00.000Z')).toBe(true)
  })

  it('SKIPS while the file is already tight enough -- compaction is not free', async () => {
    const db = fakeDb(markerAt(null), { sizes: { file: 1100, active: 1000 } })
    const result = await createCompactor({
      destination: db, settings: { enabled: true, minRatio: 2, everyHours: 6 }, now: () => at('2026-09-16T12:00:00Z')
    }).run()
    expect(result).toEqual({ compacted: false, reason: 'ratio-below-threshold', ratio: 1.1 })
    expect(db.calls).toEqual([])
  })

  it('SKIPS inside the interval, however many batches run -- the wedge restart case', async () => {
    // Each batch is a fresh process. Without the marker stamp every batch would POST _compact, which
    // on a busy database is exactly the starvation that caused this investigation in the first place.
    const db = fakeDb(markerAt('2026-09-16T11:00:00.000Z'), { sizes: { file: 1000, active: 100 } })
    const settings = { enabled: true, minRatio: 2, everyHours: 6 }
    const result = await createCompactor({ destination: db, settings, now: () => at('2026-09-16T12:00:00Z') }).run()
    expect(result.compacted).toBe(false)
    expect(result.reason).toBe('inside-interval')
    expect(db.calls).toEqual([])
  })

  it('NEVER throws -- a failed compaction must not cost a durably written digest', async () => {
    // Same rule the heartbeat follows. Housekeeping that can fail a change would make the worker
    // re-process documents it already delivered.
    const db = fakeDb(markerAt(null), { sizes: { file: 1000, active: 100 } })
    db.compact = async () => { throw new Error('boom') }
    const result = await createCompactor({
      destination: db, settings: { enabled: true, minRatio: 2, everyHours: 6 }, now: () => at('2026-09-16T12:00:00Z')
    }).run()
    expect(result).toEqual({ compacted: false, reason: 'failed', detail: 'boom' })
  })

  it('treats an absent active size as "do not compact" rather than dividing by zero', async () => {
    const db = fakeDb(markerAt(null), { sizes: {} })
    const result = await createCompactor({
      destination: db, settings: { enabled: true, minRatio: 2, everyHours: 6 }, now: () => at('2026-09-16T12:00:00Z')
    }).run()
    expect(result.compacted).toBe(false)
    expect(db.calls).toEqual([])
  })
})

describe('a dead letter is also a DOCUMENT, so an operator can review it without a shell', () => {

  // ⛔ WHY A DOCUMENT AT ALL. Dead letters are files in THIS container, and D4 deliberately refuses to
  // mount them back into the Tangerine container -- so the only thing the screen could show was a
  // count. "23 dead letters" with no way to see which documents is not a review screen.
  //
  // The server-only `<groupId>-integration` database is the one store both halves already reach: the
  // worker holds admin on it, the status route already reads it, it is `_admin` only and never
  // replicates to a device.
  //
  // ⛔ NOT the group database. The worker SUBSCRIBES to that on this pilot (source group ===
  // destination group), so a dead letter written there would re-enter the feed it is reading.
  //
  // The FILE keeps the full change body; the DOCUMENT must not. Read is destination-only by design --
  // a caller with `can_read_integration` on the destination may hold no access to the SOURCE group --
  // so putting a source document's body in a database they can read discloses the very data the
  // dual-group check exists to gate.

  const capture = () => {
    const files = {}
    const docs = []
    const dead = createDeadLetters({
      dir: '/d',
      writeFile: async (p, c) => { files[p] = c },
      putDoc: async (doc) => { docs.push(doc) },
      now: () => '2026-09-16T12:00:00.000Z'
    })
    return { files, docs, dead }
  }

  const CHANGE = {
    id: 'usage-log_teacher-9',
    doc: { _id: 'usage-log_teacher-9', type: 'usage-log', studentName: 'Amina', location: {} }
  }

  it('writes a reviewable document beside the file', async () => {
    const { docs, dead } = capture()
    await dead.record('source-doc-has-no-location', { change: CHANGE, pipelineId: 'coach-school-digest' })

    expect(docs).toHaveLength(1)
    expect(docs[0]._id).toBe('dead:2026-09-16T12:00:00.000Z:usage-log_teacher-9')
    expect(docs[0].type).toBe('integration-dead-letter')
    expect(docs[0].reason).toBe('source-doc-has-no-location')
    expect(docs[0].docId).toBe('usage-log_teacher-9')
    expect(docs[0].pipelineId).toBe('coach-school-digest')
  })

  it('the document carries NO source body -- the file keeps it, the database must not', async () => {
    // THE disclosure case. A destination reader may have no source access at all.
    const c = capture()
    await c.dead.record('source-doc-has-no-location', { change: CHANGE, pipelineId: 'p' })
    expect(c.docs[0].change).toBeUndefined()
    expect(c.docs[0].doc).toBeUndefined()
    expect(JSON.stringify(c.docs[0])).not.toContain('Amina')
    // ...but the container-local file still has everything, because replay needs it.
    expect(JSON.stringify(Object.values(c.files)[0])).toContain('Amina')
  })

  it('the document id is sortable by time and safe as a doc id', async () => {
    const c = capture()
    await c.dead.record('slot-compacted', { change: { id: 'a/b/../_security' }, pipelineId: 'p' })
    expect(c.docs[0]._id).toBe('dead:2026-09-16T12:00:00.000Z:a_b_..__security')
    expect(c.docs[0]._id).not.toMatch(/\//)
  })

  it('a failed document write NEVER costs the dead letter -- the file is the record of record', async () => {
    // Same rule the heartbeat follows. Housekeeping that can throw would fail a change the pipeline
    // has already decided it cannot process, and the worker would re-process it forever.
    const files = {}
    const dead = createDeadLetters({
      dir: '/d',
      writeFile: async (p, c) => { files[p] = c },
      putDoc: async () => { throw new Error('conflict') },
      now: () => 'T'
    })
    expect(await dead.record('r', { change: { id: 'x' }, pipelineId: 'p' })).toEqual({ reason: 'r', docId: 'x' })
    expect(Object.keys(files)).toHaveLength(1)
    expect(dead.count).toBe(1)
  })

  it('still works with NO putDoc at all -- THE ADMIT CASE for the old file-only shape', async () => {
    const files = {}
    const dead = createDeadLetters({ dir: '/d', writeFile: async (p, c) => { files[p] = c }, now: () => 'T' })
    await dead.record('r', { change: { id: 'x' }, pipelineId: 'p' })
    expect(Object.keys(files)).toHaveLength(1)
  })
})

/**
 * MASTER / DELIVERED SPLIT.
 *
 * Measured on the rig 2026-09-16: `digest:School:12210517` was 158 769 bytes, of which 153 718 were
 * `contributions` -- the worker's own folding state -- and 4 658 were the `rollup` a coach actually
 * reads. PouchDB replicates WHOLE DOCUMENTS, so every source row re-transferred all 158 KB to every
 * coach tablet over the worst link in the system.
 *
 * So the state and the answer are two documents. The MASTER (contributions + rollup) lives in the
 * server-only `<groupId>-integration` database -- `_admin` only, structurally unable to reach a
 * device, the same store the definitions and dead letters already use. The DELIVERED document, in the
 * group database, carries the rollup and the delivery stamp and NOTHING ELSE.
 *
 * Keeping the master in the group database and trusting it not to match a pull clause was rejected:
 * that is a guarantee resting on ABSENCE, the same shape as the `filterByLocation: false` leak.
 */
describe('master/delivered split -- the coach syncs the answer, not the working state', () => {

  const base = extra => {
    const opts = {
      pipeline: PIPELINE, locationNodes: MARKER.locations.nodesByLevel,
      createdBy: 'svc', now: 't0', retryTimeoutMs: 0, sleep: () => Promise.resolve(), ...extra
    }
    if (!opts.state && opts.destination) opts.state = stateFor(opts.destination)
    return opts
  }

  const run = async (change = usageChange(), extra = {}) => {
    const state = fakeCouch('group-coach-integration')
    const db = fakeCouch('group-coach')
    const result = await processChange(base({ change, destination: db, state, deadLetters: fakeDeadLetters(), ...extra }))
    return { state, db, result }
  }

  it('keeps contributions ONLY in the server-only state database', async () => {
    const { state, db } = await run()
    expect(state.store['group-coach-integration/digest:School:S1'].contributions).toBeDefined()
    expect(db.store['group-coach/digest:School:S1'].contributions).toBeUndefined()
  })

  it('delivers the rollup, so the coach still gets the numbers', async () => {
    const { state, db } = await run()
    const master = state.store['group-coach-integration/digest:School:S1']
    expect(db.store['group-coach/digest:School:S1'].rollup).toEqual(master.rollup)
    expect(master.rollup).toBeDefined()
  })

  it('delivers a document carrying the whole delivery stamp', async () => {
    const { db } = await run()
    const delivered = db.store['group-coach/digest:School:S1']
    expect(delivered.form).toEqual({ id: 'integration-digest' })
    expect(delivered.collection).toBe('TangyFormResponse')
    expect(delivered.type).toBe('integration-digest')
    expect(delivered.level).toBe('School')
    expect(delivered.location).toEqual({ Region: 'TZ52', District: 'D1', School: 'S1' })
    expect(delivered.rosterOwned).toBe(true)
    expect(delivered.createdBy).toBe('svc')
    expect(delivered.rollup).toBeDefined()
  })

  // The whole point. If this ever stops holding, the tablet is back to downloading the working state.
  it('makes the delivered document dramatically smaller than the master', async () => {
    const { state, db } = await run()
    const master = JSON.stringify(state.store['group-coach-integration/digest:School:S1']).length
    const delivered = JSON.stringify(db.store['group-coach/digest:School:S1']).length
    expect(delivered).toBeLessThan(master)
  })

  // A digest with no classId is what keeps isStampable off it. The slim doc must not acquire one.
  it('delivers no classId and no contributions-derived detail', async () => {
    const { db } = await run()
    const delivered = db.store['group-coach/digest:School:S1']
    expect(delivered.classId).toBeUndefined()
    expect(delivered.contributions).toBeUndefined()
  })

  it('folds a SECOND change into the master and re-delivers the updated rollup', async () => {
    const state = fakeCouch('group-coach-integration')
    const db = fakeCouch('group-coach')
    const opts = extra => base({ destination: db, state, deadLetters: fakeDeadLetters(), ...extra })
    await processChange(opts({ change: usageChange('usage-1') }))
    await processChange(opts({ change: usageChange('usage-2') }))
    const master = state.store['group-coach-integration/digest:School:S1']
    const sources = Object.values(master.contributions)[0].sources
    expect(Object.keys(sources).sort()).toEqual(['usage-1', 'usage-2'])
    expect(db.store['group-coach/digest:School:S1'].rollup).toEqual(master.rollup)
  })

  // The group database IS read once per write -- for the delivered document's own `_rev`. What must
  // never happen is the MASTER being read from there: the conflict-union read (`{conflicts: true}`,
  // the one that reconstructs contributions across branches) belongs to the state database alone.
  it('reads the master from the state database, and the group database only for a rev', async () => {
    const { state, db } = await run()
    expect(state.log).toContain('get group-coach-integration/digest:School:S1')
    expect(db.log.filter(line => line.includes('digest:School:S1'))).toEqual([
      'get group-coach/digest:School:S1', 'put group-coach/digest:School:S1'
    ])
    expect(db.store['group-coach/digest:School:S1'].contributions).toBeUndefined()
  })
})

/**
 * ⛔ MEASURED ON THE RIG 2026-11-25, replaying `group-a3a2a054` into `group-7636d0a5`: 125 of the
 * first 3,000 changes were deletions, and each one opened all 150 digests to find out which held
 * the row -- 18,750 reads against ~2,875 for every other change combined. A deleted row arrives
 * with no body, so there is nothing to derive the containing digests FROM; the ids are bare GUIDs
 * with no type prefix, so the scan cannot even be skipped by type. The throughput was 33 changes a
 * minute and a full replay was quoted at 41 hours.
 *
 * The manifest is the index that was missing, held for the life of ONE BATCH (wedge runs each batch
 * in its own child process, so nothing longer-lived is possible anyway) and built with a single
 * ranged read of documents that total 213 KB. It must index BOTH spellings a slot records a source
 * under -- `sources` while the slot is live, and the `sourceKeys` fingerprints a compacted slot
 * keeps -- or a delete of a compacted row would silently skip instead of dead-lettering, and the
 * operator would never learn the digest needs a rebuild.
 */
describe('the digest manifest -- a deletion stops opening every digest', () => {

  const base = extra => {
    const opts = {
      pipeline: PIPELINE, locationNodes: MARKER.locations.nodesByLevel,
      createdBy: 'svc', now: 't0', retryTimeoutMs: 0, sleep: () => Promise.resolve(), ...extra
    }
    if (!opts.state && opts.destination) opts.state = stateFor(opts.destination)
    return opts
  }

  /** Compacts a `current:` slot past two source rows, so a compacted slot is two writes away. */
  const TIGHT = { ...PIPELINE, compact: { afterWeeks: 4, maxSources: 2 } }
  const writeMany = async (db, dead, count, pipeline) => {
    for (let i = 0; i < count; i++) {
      await processChange(base({ change: usageChange('usage-' + i), destination: db, deadLetters: dead, pipeline }))
    }
  }

  it('opens nothing when no digest holds the deleted row', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    await processChange(base({ change: usageChange('usage-1'), destination: db, deadLetters: dead }))
    const manifest = await createDigestManifest(stateFor(db))
    stateFor(db).log.length = 0
    db.log.length = 0

    const result = await processChange(base({
      change: { id: 'never-folded', deleted: true }, destination: db, deadLetters: dead, manifest
    }))
    expect(result.outcome).toBe('deleted')
    expect(result.touched).toEqual([])
    expect(stateFor(db).log).toEqual([])
    expect(db.log).toEqual([])
    expect(dead.count).toBe(0)
  })

  // THE ADMIT CASE. An index that finds nothing is indistinguishable from one that works, so the
  // row that IS held has to come back -- and the digests that do not hold it still must not be read.
  it('opens only the digests that hold the row, and still removes it', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    const elsewhere = usageChange('usage-2', { location: { Region: 'TZ52', District: 'D2', School: 'S2', teacher: 'T-02' } })
    await processChange(base({ change: usageChange('usage-1'), destination: db, deadLetters: dead, locationNodes: null }))
    await processChange(base({ change: elsewhere, destination: db, deadLetters: dead, locationNodes: null }))
    const manifest = await createDigestManifest(stateFor(db))
    stateFor(db).log.length = 0

    const result = await processChange(base({
      change: { id: 'usage-1', deleted: true }, destination: db, deadLetters: dead, locationNodes: null, manifest
    }))
    expect(result.touched.sort()).toEqual(['digest:District:D1', 'digest:School:S1'])
    expect(stateFor(db).log.filter(line => /S2|D2/.test(line))).toEqual([])
    expect(master(db).contributions).toEqual({})
    expect(dead.count).toBe(0)
  })

  // ⛔ THE ONE THAT WOULD LOSE DATA SILENTLY. A batch folds a row and then deletes it; the manifest
  // was built before the fold, so unless the fold updates it the delete finds nothing, skips, and
  // the deleted row stays counted in the digest forever with nothing recorded anywhere.
  it('finds a row that was folded by an earlier change in the same batch', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    const manifest = await createDigestManifest(stateFor(db))
    await processChange(base({ change: usageChange('usage-1'), destination: db, deadLetters: dead, manifest }))

    const result = await processChange(base({
      change: { id: 'usage-1', deleted: true }, destination: db, deadLetters: dead, manifest
    }))
    expect(result.touched.sort()).toEqual(['digest:District:D1', 'digest:School:S1'])
    expect(master(db).contributions).toEqual({})
  })

  // A compacted slot has no `sources` map left -- only fingerprints. Indexing one spelling and not
  // the other turns a dead letter the operator acts on into a silent no-op.
  it('still dead-letters a delete whose row was compacted away', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    await writeMany(db, dead, 3, TIGHT)
    const manifest = await createDigestManifest(stateFor(db))

    const result = await processChange(base({
      change: { id: 'usage-1', deleted: true }, destination: db, deadLetters: dead, pipeline: TIGHT, manifest
    }))
    expect(result.outcome).toBe('deleted')
    expect(dead.written[dead.written.length - 1].reason).toBe('slot-compacted')
  })

  // Without a manifest the old full scan stands, so the worker still works if the batch could not
  // build one.
  it('falls back to scanning the digest range when no manifest is given', async () => {
    const db = fakeCouch('group-coach')
    const dead = fakeDeadLetters()
    await processChange(base({ change: usageChange('usage-1'), destination: db, deadLetters: dead }))
    stateFor(db).log.length = 0

    const result = await processChange(base({
      change: { id: 'usage-1', deleted: true }, destination: db, deadLetters: dead
    }))
    expect(stateFor(db).log[0]).toBe(`allDigestIds group-coach-integration/${DIGEST_ID_PREFIX}`)
    expect(result.touched.sort()).toEqual(['digest:District:D1', 'digest:School:S1'])
  })
})
