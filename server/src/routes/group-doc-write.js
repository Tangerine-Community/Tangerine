const DB = require('../db.js')
const clog = require('tangy-log').clog
const log = require('tangy-log').log
const { getOrNull } = require('../util/couch-docs.js')
const { isSafeCallerDocId } = require('../util/safe-names.js')
const { writeRefusal } = require('../security/write-scope.js')

module.exports = async (req, res) => {
  // Express decodes the parameter and this writes with the admin credential: refuse `_design/`, `_local/` and `_security`,
  // and require the shared caller-id rule (a stored `../zz` would climb in a later interpolated URL).
  if (!isSafeCallerDocId(req.params.docId)) {
    return res.status(400).send({ error: 'refused_doc_id' })
  }
  const groupDb = new DB(req.params.groupId)
  let doc = req.body
  let existingDoc
  try {
    // Only a 404 means "new document"; any other failure is not a licence to write without its _rev.
    existingDoc = await getOrNull(groupDb, req.params.docId)
  } catch (err) {
    log.error(err)
    return res.status(503).send({ error: 'doc_lookup_failed' })
  }
  if (existingDoc && existingDoc._rev) {
    doc._rev = existingDoc._rev
  }
  doc._id = req.params.docId
  // Admin credential, so the roster-guard never runs: apply its rules here (ADR-125 D2, audit run-5
  // #19). This route has no delete verb, so a body tombstone is refused too.
  const reason = doc._deleted
    ? 'A document cannot be deleted through this route.'
    : writeRefusal(doc, existingDoc, req.params.groupId)
  if (reason) {
    return res.status(403).send({ error: 'write_refused', reason })
  }
  try {
    await groupDb.post(doc)
  } catch (err) {
    return res.status(500).send(err);
  }
  return res.send(doc)
}