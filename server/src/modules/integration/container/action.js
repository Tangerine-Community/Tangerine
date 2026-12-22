/**
 * The wedge action, called and awaited once per change (so the ack follows a durable destination write); glue only, logic is in `lib/pipeline.js`.
 * The credentialed URLs arrive by `-e`; `state.json` is also a credential file: keep it gitignored and chmod 600.
 */

const fs = require('fs/promises')
const { createCouchClient } = require('./lib/couch.js')
const {
  preflight, checkSourceIdentity, createSerializer, createDeadLetters, createHeartbeat, createCompactor,
  createDigestManifest, processChange
} = require('./lib/pipeline.js')
const { MARKER_DOC_ID } = require('../services/install.js')

const DEST_ENDPOINT = process.env.T_INTEGRATION_DEST_ENDPOINT
const DEST_GROUP = process.env.T_INTEGRATION_DEST_GROUP
const DEAD_DIR = process.env.T_INTEGRATION_DEAD_DIR || '/data/dead'
const IDENTITY_PATH = process.env.T_INTEGRATION_IDENTITY_PATH || '/data/source-identity'
const RETRY_TIMEOUT_MS = Number(process.env.T_INTEGRATION_RETRY_TIMEOUT_MS || 60000)
const CREATED_BY = process.env.T_INTEGRATION_SERVICE_PROFILE_ID || 'integration-service-profile'
const TZ_OFFSET_MINUTES = Number(process.env.T_INTEGRATION_TZ_OFFSET_MINUTES || 0)
const HEARTBEAT_INTERVAL_MS = Number(process.env.T_INTEGRATION_HEARTBEAT_INTERVAL_MS || 60000)

// Longer than one full retry window, so a write still retrying is never cut short by its own queue.
const serializer = createSerializer({ timeoutMs: 2 * RETRY_TIMEOUT_MS + 30000 })
let booted = null

/**
 * Liveness and housekeeping, once per batch, throttled by the marker document. No timers or module state:
 * each batch runs in a fresh child process, so the last-run stamps live on the marker; neither needs `boot()`.
 */
const destinationForHousekeeping = createCouchClient(DEST_ENDPOINT, DEST_GROUP)
const heartbeat = createHeartbeat({
  destination: destinationForHousekeeping,
  intervalMs: HEARTBEAT_INTERVAL_MS
})
let liveness = {}
const beat = (late) => heartbeat.beat({ ...liveness, endTime: new Date().toISOString() }, late)

// Beat on module load so a caught-up worker still reports (`subscribe-worker.js` requires this before querying `_changes`).
// The marker's own stamp keeps it to one write per interval. Fire and forget: `beat` never throws.
beat().catch(() => {})

/**
 * One-time boot: read the pipelines, read the destination's marker, pre-flight, guard the source's
 * identity. Done on first invocation rather than at import so a failure is reported against a real
 * change rather than into a container that exits before anyone reads the log.
 */
async function boot (sourceDb) {
  const destination = createCouchClient(DEST_ENDPOINT, DEST_GROUP)
  const groupsMeta = createCouchClient(DEST_ENDPOINT, 'groups')

  // Pipeline DEFINITIONS live in the server-only `<groupId>-integration` database -- `_admin` only,
  // never replicated to a device, the same property `<groupId>-devices` was given for `user-trust:`.
  // They are data, so they change live on the next poll cycle; transform CODE ships by image rebuild.
  const definitionsDb = createCouchClient(DEST_ENDPOINT, `${DEST_GROUP}-integration`)
  const rows = await definitionsDb.allDocs({ include_docs: true })
  const pipelines = (rows.rows || [])
    .map(row => row.doc)
    .filter(doc => doc && doc.type === 'integration-pipeline' && doc.enabled !== false)

  const marker = await destination.get(MARKER_DOC_ID).catch(() => null)
  const groupMeta = await groupsMeta.get(DEST_GROUP).catch(() => null)

  // The group this worker reads comes from the feed's own `db_name`, not a definition's `source.groupId` claim; reused by the guard below.
  const sourceInfo = await sourceDb.info()
  const sourceGroupId = sourceInfo && sourceInfo.db_name

  const failures = []
  const warnings = []
  for (const pipeline of pipelines) {
    const result = preflight({ groupMeta, marker, pipeline, paidAllowance: process.env.T_PAID_ALLOWANCE, sourceGroupId })
    for (const failure of result.failures) failures.push({ pipeline: pipeline._id, ...failure })
    for (const warning of result.warnings || []) warnings.push({ pipeline: pipeline._id, ...warning })
  }
  if (warnings.length) {
    // Said once per batch process, not written anywhere: a warning that cost a document write would
    // be a write per batch, which is the closed loop the heartbeat throttle exists to stop.
    const lines = warnings.map(w => '  - ' + w.check + ': ' + JSON.stringify(w.detail))
    console.warn('integration pre-flight warnings:\n' + lines.join('\n'))
  }
  if (pipelines.length === 0) failures.push({ check: 'no-enabled-pipeline', detail: `${DEST_GROUP}-integration` })
  if (failures.length) {
    // Refuse to run. Every failure at once, so a restart is not needed per problem.
    throw new Error(`integration pre-flight refused:\n${failures.map(f => `  - ${f.check}: ${JSON.stringify(f.detail)}`).join('\n')}`)
  }

  const storedIdentity = await fs.readFile(IDENTITY_PATH, 'utf8').catch(() => null)
  const identity = checkSourceIdentity(storedIdentity && storedIdentity.trim(), sourceInfo)
  if (identity.action !== 'ok') {
    // A restored source has a lower update_seq than the checkpoint; fail loudly, the fix is deleting state.json (replay is safe, slot-keyed).
    console.error(`integration: source identity ${identity.action} (${identity.identity}). If this is a RESET, delete state.json to replay.`)
    await fs.mkdir(IDENTITY_PATH.replace(/\/[^/]*$/, ''), { recursive: true }).catch(() => {})
    await fs.writeFile(IDENTITY_PATH, identity.identity, 'utf8')
  }

  await fs.mkdir(DEAD_DIR, { recursive: true }).catch(() => {})
  // The review copy goes to the DEFINITIONS database, not the group database: the worker subscribes
  // to the group database on this pilot, so writing there would feed its own changes back to itself.
  const definitions = createCouchClient(DEST_ENDPOINT, `${DEST_GROUP}-integration`)
  const deadLetters = createDeadLetters({
    dir: DEAD_DIR,
    writeFile: (p, c) => fs.writeFile(p, c, 'utf8'),
    putDoc: (doc) => definitions.put(doc)
  })

  // The master digest (with `contributions`, the folding state) lives in this `_admin`-only, never-replicated database,
  // not the group database: it must structurally never reach a device, and PouchDB replicates whole documents.

  // - One ranged read per batch keeps deletions affordable; built in `boot`, which runs once per batch process.
  const manifest = await createDigestManifest(definitions)

  return { destination, state: definitions, pipelines, marker, deadLetters, manifest }
}

/** CouchDB 2+ sequences are `<number>-<opaque base64>`; only the number is comparable. */
function seqNumber (seq) {
  const number = parseInt(String(seq == null ? '' : seq).split('-')[0], 10)
  return Number.isFinite(number) ? number : null
}

module.exports = async function action (change, sourceDb) {
  if (!booted) booted = boot(sourceDb)
  const { destination, state, pipelines, marker, deadLetters, manifest } = await booted

  const now = new Date().toISOString()
  const asOf = new Date(Date.now() + TZ_OFFSET_MINUTES * 60000)
  const locationNodes = (marker && marker.locations && marker.locations.nodesByLevel) || null

  for (const pipeline of pipelines) {
    await processChange({
      change,
      source: sourceDb,
      pipeline: { ...pipeline, tzOffsetMinutes: TZ_OFFSET_MINUTES },
      destination,
      state,
      deadLetters,
      locationNodes,
      createdBy: CREATED_BY,
      now,
      asOf,
      serializer,
      manifest,
      retryTimeoutMs: RETRY_TIMEOUT_MS,
      sleep: ms => new Promise(r => setTimeout(r, ms))
    })
  }

  // Liveness, AFTER the digest writes, so it never claims progress the worker has not made. The beat
  // itself is throttled by the marker's own stamp, so a thousand-change batch still costs at most one
  // marker revision, and a failure to report liveness can never fail a durable digest write.
  liveness = {
    lastSeq: change && change.seq,
    deadLetterCount: deadLetters.count,
    lastError: deadLetters.last || undefined
  }
  // - `lag` costs a round trip to the source's head, so it is passed to `beat` as a late field, fetched only when the beat is written.
  await beat(async () => {
    const head = seqNumber((await sourceDb.info()).update_seq)
    const at = seqNumber(change && change.seq)
    return { lag: head !== null && at !== null ? Math.max(head - at, 0) : undefined }
  })

  // Housekeeping last, and only if a pipeline asked for it. Compaction is per DATABASE and rewrites
  // the whole destination group file, so it is off unless configured -- CouchDB's smoosh is the right
  // mechanism on an install where it works. Never throws.
  for (const pipeline of pipelines) {
    if (!pipeline.compactDatabase) continue
    await createCompactor({ destination: destinationForHousekeeping, settings: pipeline.compactDatabase }).run()
  }
}
