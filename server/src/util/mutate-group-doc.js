/**
 * The one way to change part of a group document (GROUPS_DB): re-read the stored copy, let `change(doc)` touch only its own part,
 * save, retry on 409 (`couch-docs.js` `mutateDoc`). Never send the whole document back; the document must already exist.
 */
const { mutateDoc } = require('./couch-docs.js')

const mutateGroupDoc = (db, groupId, change, options = {}) => mutateDoc(db, groupId, change, { ...options, label: `group ${groupId}` })

module.exports = { mutateGroupDoc }
