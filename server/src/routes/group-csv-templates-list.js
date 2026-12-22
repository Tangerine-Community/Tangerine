const PouchDB = require('pouchdb')
const { couchUrl } = require('../util/couch-url.js')

module.exports = async (req, res) => {
  const db = new PouchDB(couchUrl(`${req.params.groupId}-csv-templates`))
  const all_docs = await db.allDocs({include_docs:true})
  return res.send(all_docs.rows.map(row => row.doc))
}