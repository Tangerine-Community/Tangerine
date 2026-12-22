/**
 * Save an edited CSV template. The body `_id` is untrusted (never `_design/...`), so the target must be an existing
 * template found by lookup, and only picked fields are written.
 */
const PouchDB = require('pouchdb')
const { couchUrl } = require('../util/couch-url.js')
const log = require('tangy-log').log
const { isSafeCallerDocId } = require('../util/safe-names.js')

/** Only these fields are a caller's to set. Anything else in the body is discarded, not merged. */
const pickTemplate = (body) => ({
  title: typeof body.title === 'string' ? body.title : '',
  formId: typeof body.formId === 'string' ? body.formId : '',
  headers: Array.isArray(body.headers) ? body.headers : []
})

module.exports = async (req, res) => {
  const body = req.body || {}
  // `_design/...` and `_all_docs` are refused by isSafeCallerDocId's leading-underscore rule, so a
  // caller cannot address CouchDB's own namespace even though this database is theirs to write.
  if (!isSafeCallerDocId(body._id)) {
    log.warn(`Refused unsafe template id at ${req.url}`)
    return res.status(400).send({ error: 'invalid_template_id' })
  }
  const db = new PouchDB(couchUrl(`${req.params.groupId}-csv-templates`))

  let existing
  try {
    existing = await db.get(body._id)
  } catch (e) {
    // An update that names no existing template is a 404. Creating one is what `csv-templates/create`
    // is for, and it is behind the same permission -- so this is not a capability being withdrawn,
    // only a document being identified.
    return res.status(404).send({ error: 'unknown_template' })
  }

  // Use the caller's _rev, not the fresh one: otherwise every save would silently discard a concurrent edit.
  if (typeof body._rev !== 'string') {
    return res.status(409).send({ error: 'rev_required' })
  }

  try {
    const response = await db.put({ ...existing, ...pickTemplate(body), _id: existing._id, _rev: body._rev })
    return res.send(response)
  } catch (error) {
    // A conflict means somebody else saved first; that is the caller's problem to retry, not a 500.
    const status = error.status === 409 ? 409 : 500
    return res.status(status).send({ error: status === 409 ? 'conflict' : 'template_write_failed' })
  }
}
