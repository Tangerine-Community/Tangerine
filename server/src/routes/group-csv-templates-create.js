const PouchDB = require('pouchdb')
const { couchUrl } = require('../util/couch-url.js')

module.exports = async (req, res) => {
  const db = new PouchDB(couchUrl(`${req.params.groupId}-csv-templates`))
  const response = await db.post({
    title: '',
    formId: '',
    headers: []
  })
  const doc = await db.get(response.id)
  return res.send(doc)
}