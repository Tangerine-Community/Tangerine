/**
 * The reporting column headers for one form in one group.
 * `formId` is interpolated into a CouchDB URL with admin credentials and Express decodes `%2F`, so it must be refused
 * unless document-id shaped (400) and also encoded into the URL. See `util/safe-names.js`.
 */
const axios = require('axios')
const { couchUrl } = require('../util/couch-url.js')
const log = require('tangy-log').log
const { isSafeCallerDocId } = require('../util/safe-names.js')

module.exports = async (req, res) => {
  const { groupId, formId } = req.params
  if (!isSafeCallerDocId(formId)) {
    log.warn(`Refused unsafe form id at ${req.url}`)
    return res.status(400).send({ error: 'invalid_form_id' })
  }
  const url = couchUrl(`${groupId}-reporting/${encodeURIComponent(formId)}`)
    .replace(/([^:])\/\//g, '$1/')
  try {
    const response = await axios.get(url)
    // A reporting document with no headers yet is not an error; answer with an empty list rather than
    // `undefined`, which serialises to an empty body and reads as a failure.
    return res.send(response.data.columnHeaders || [])
  } catch (error) {
    // A missing form is a 404, not a 500. The previous handler had no catch at all, so every miss was
    // an internal error -- which is also how the traversal above stayed invisible: the only signal
    // that a lookup had SUCCEEDED was a different status code than the one everybody expected.
    const status = error.response && error.response.status === 404 ? 404 : 500
    log.warn(`csv-headers ${status} for ${groupId}/${formId}`)
    return res.status(status).send({ error: status === 404 ? 'not_found' : 'reporting_read_failed' })
  }
}
