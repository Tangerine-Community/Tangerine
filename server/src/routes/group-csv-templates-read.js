const PouchDB = require('pouchdb')
const { couchUrl } = require('../util/couch-url.js')
const { isSafeCallerDocId } = require('../util/safe-names.js')
const { getOrNull } = require('../util/couch-docs.js')

// The template id is a caller's document id: `_all_docs`, `_security`, `_changes` and `_design/...`
// would otherwise be fetched with admin credentials and returned (finding F, rig 2026-11-13).
module.exports = async (req, res) => {
  if (!isSafeCallerDocId(req.params.templateId)) return res.status(400).send({ error: 'invalid_template_id' })
  const db = new PouchDB(couchUrl(`${req.params.groupId}-csv-templates`))
  const doc = await getOrNull(db, req.params.templateId)
  if (!doc) return res.status(404).send({ error: 'unknown_template' })
  return res.send(doc)
}
