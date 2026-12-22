/**
 * The integration module's HTTP surface: a status read and PUT|DELETE pipeline authoring.
 * - Every write needs `can_configure_integration` on the destination AND `can_access_data` on the source named in the body (re-checked in the handler).
 * - Reading is destination-only by design, so inbound links stay auditable without source access.
 */

const express = require('express')
const DB = require('../../db.js')
const isAuthenticated = require('../../middleware/is-authenticated.js')
const { permitOnGroupIf, permitOnGroupIfEither, holdsGroupPermission } = require('../../middleware/permitted.js')
const { isSafeCallerDocId } = require('../../util/safe-names.js')
const { getOrNull } = require('../../util/couch-docs.js')
const { MARKER_DOC_ID } = require('./services/install.js')
const { moduleEnabledFor, requireModule } = require('../module-enabled.js')

/** Mirrors the worker's own prefix in `container/lib/pipeline.js`. */
const DEAD_LETTER_PREFIX = 'dead:'
const DEAD_LETTER_PAGE = 10
const DEAD_LETTER_MAX_PAGE = 100

// Either permission reads. `can_configure_integration` is the write permission; a role that may
// change a definition and not see it would be absurd.
const READ_PERMISSIONS = ['can_read_integration', 'can_configure_integration']


const DEFINITION_PREFIX = 'integration-pipeline:'

// The output kinds this worker implements. A definition asking for any other kind must be refused, not silently run as a digest.
const OUTPUT_KINDS = ['digest']

/**
 * Everything about a definition that can be decided without a database. PURE.
 *
 * Returns the source group id to check, or a refusal reason.
 */
function validateDefinition (definition, { group, id }) {
  if (!isSafeCallerDocId(id)) return { error: 'unsafe-definition-id' }
  if (!definition || typeof definition !== 'object') return { error: 'no-definition' }

  // Fail CLOSED on a missing source: with no source group there is no second group to check, and
  // "nothing to check" must never read as "the check passed".
  const sourceGroupId = ((definition.source || {}).groupId)
  if (typeof sourceGroupId !== 'string' || !sourceGroupId) return { error: 'no-source-group' }

  // The route's group is the one the middleware gated. A body naming a different destination would
  // make the body decide where the data lands while something else decided who may write.
  const destinationGroupId = (definition.destination || {}).groupId
  if (destinationGroupId && destinationGroupId !== group) return { error: 'destination-group-mismatch' }

  const kind = (definition.output || {}).kind
  if (kind !== undefined && !OUTPUT_KINDS.includes(kind)) return { error: 'unsupported-output-kind' }

  return { sourceGroupId }
}

/** The source-group half of the dual check. `holdsGroupPermission` passes the super-admin itself. */
const mayReadSource = (user, sourceGroupId) =>
  holdsGroupPermission(user, sourceGroupId, 'can_access_data')

const isSuperuser = (req) => !!(req.user && req.user.isSuperAdmin)
const unlessSuperuser = (middleware) => (req, res, next) =>
  isSuperuser(req) ? next() : middleware(req, res, next)

function register (app, { isEnabled, instanceModules = [] } = {}) {
  // `mergeParams` is not optional: mounted at '/api/:group/integration', without it every handler
  // sees `req.params.group === undefined`.
  const router = express.Router({ mergeParams: true })
  router.use(requireModule('integration', isEnabled || moduleEnabledFor('integration', instanceModules)))

  router.get('/status', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const group = req.params.group
    const marker = await new DB(group).get(MARKER_DOC_ID).catch(() => null)

    // Definitions live in the server-only `<groupId>-integration` database; report "absent" separately from "no pipelines" (different fixes).
    let pipelines = []
    let definitionsDb = 'present'
    try {
      const rows = await new DB(`${group}-integration`, { skip_setup: true }).allDocs({ include_docs: true })
      pipelines = (rows.rows || [])
        .map(row => row.doc)
        .filter(doc => doc && doc.type === 'integration-pipeline')
    } catch (error) {
      definitionsDb = 'absent'
    }

    res.send({ marker, pipelines, definitionsDb })
  })


  /**
   * The dead-letter review listing. A page of ten, newest first.
   *
   * A dead letter is a source document the worker could not process -- no location, a slot already
   * compacted, an unknown filter operator. It is recorded and SKIPPED rather than retried forever,
   * because one poison document must never block every document behind it. Until this route the
   * screen could only show a count, which says something is wrong and nothing about what.
   *
   * - What it discloses is deliberately thin: the source document's ID, the reason, and the pipeline.
   * NEVER the source document's contents -- a caller with `can_read_integration` here may hold no
   * access to the source group, and the body would be exactly the data the dual-group write check
   * exists to gate. The worker keeps the full body in a file in its own container.
   *
   * Paged with skip/limit rather than a bookmark: at this size skip costs nothing and the screen
   * needs no state. ponytail: swap to a startkey bookmark if a group ever holds thousands.
   */
  router.get('/dead-letters', unlessSuperuser(permitOnGroupIfEither(READ_PERMISSIONS)), async (req, res) => {
    const group = req.params.group
    const asCount = (raw, fallback, max) => {
      const value = parseInt(raw, 10)
      return Number.isFinite(value) && value >= 0 ? Math.min(value, max) : fallback
    }
    const limit = Math.max(asCount(req.query.limit, DEAD_LETTER_PAGE, DEAD_LETTER_MAX_PAGE), 1)
    const skip = asCount(req.query.skip, 0, 100000)

    try {
      // One more than the page, so "is there another page" needs no second count query.
      // Descending over the `dead:` range: the id leads with the timestamp, so this is newest-first
      // with no view and no design document.
      const result = await new DB(`${group}-integration`, { skip_setup: true }).allDocs({
        include_docs: true,
        startkey: `${DEAD_LETTER_PREFIX}￰`,
        endkey: DEAD_LETTER_PREFIX,
        descending: true,
        limit: limit + 1,
        skip
      })
      const rows = (result.rows || [])
        .map(row => row.doc)
        .filter(doc => doc && doc.type === 'integration-dead-letter')
      res.send({
        deadLetters: rows.slice(0, limit),
        limit,
        skip,
        hasMore: rows.length > limit,
        definitionsDb: 'present'
      })
    } catch (error) {
      // Same "absent" reporting the status route uses: a group enabled before the definitions
      // database shipped has none, and that has a different fix from "no dead letters".
      res.send({ deadLetters: [], limit, skip, hasMore: false, definitionsDb: 'absent' })
    }
  })

  router.put('/pipelines/:id', unlessSuperuser(permitOnGroupIf('can_configure_integration')), async (req, res) => {
    const group = req.params.group
    const definition = req.body
    const { error, sourceGroupId } = validateDefinition(definition, { group, id: req.params.id })
    if (error) return res.status(400).send({ error })

    // The second group. Explicit, in the handler, because no middleware covers a group in the body.
    if (!mayReadSource(req.user, sourceGroupId)) {
      return res.status(403).send({ error: 'no-source-access', group: sourceGroupId })
    }

    const db = new DB(`${group}-integration`, { skip_setup: true })
    const _id = `${DEFINITION_PREFIX}${req.params.id}`
    // Only a 404 is "no stored definition". A failed read used to read as one, and the stored-source
    // check below is gated on it -- so a blip turned the dual-group control into a single-group one.
    let existing
    try { existing = await getOrNull(db, _id) } catch (e) { return res.status(503).send({ error: 'definitions_unavailable' }) }

    // - An edit needs access to both the source it names and the source it already has (re-labelling must not launder access).
    const storedSourceGroupId = existing && (existing.source || {}).groupId
    if (storedSourceGroupId && storedSourceGroupId !== sourceGroupId &&
        !mayReadSource(req.user, storedSourceGroupId)) {
      return res.status(403).send({ error: 'no-source-access', group: storedSourceGroupId })
    }

    // - The name comes from the route, not the body: `id` is what `_id`, DELETE and the worker's dead letters use.
    const doc = Object.assign({}, definition, {
      _id,
      id: req.params.id,
      type: 'integration-pipeline',
      destination: Object.assign({ groupId: group }, definition.destination),
      updatedAt: new Date().toISOString(),
      updatedBy: (req.user || {}).name
    })
    if (existing) doc._rev = existing._rev

    await db.put(doc)
    res.send({ ok: true, _id })
  })

  router.delete('/pipelines/:id', unlessSuperuser(permitOnGroupIf('can_configure_integration')), async (req, res) => {
    const group = req.params.group
    if (!isSafeCallerDocId(req.params.id)) return res.status(400).send({ error: 'unsafe-definition-id' })

    const db = new DB(`${group}-integration`, { skip_setup: true })
    let existing
    try { existing = await getOrNull(db, `${DEFINITION_PREFIX}${req.params.id}`) } catch (e) { return res.status(503).send({ error: 'definitions_unavailable' }) }
    if (!existing) return res.status(404).send({ error: 'no-such-definition' })

    // Deleting is a change to the same cross-group link, so it takes the same dual check -- read from
    // the STORED definition, since a delete carries no body to name a source.
    if (!mayReadSource(req.user, (existing.source || {}).groupId)) {
      return res.status(403).send({ error: 'no-source-access' })
    }

    await db.put(Object.assign({}, existing, { _deleted: true }))
    res.send({ ok: true })
  })

  app.use('/api/:group/integration', isAuthenticated, express.json(), router)
}

module.exports = { register, READ_PERMISSIONS, validateDefinition, OUTPUT_KINDS }
