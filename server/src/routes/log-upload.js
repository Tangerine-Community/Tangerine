const log = require('tangy-log').log

// Logs one line per uploaded form response so `docker logs tangerine` shows who
// uploaded what: group, form id, doc id, the tablet username + user profile id
// (the client embeds tabletUserName/userProfileId in the doc's inputs), whether
// the response is complete, and how many inputs it has. Count the UPLOAD lines in
// a sync window to get the total number of results uploaded.
module.exports = function logUpload(groupId, doc) {
  try {
    doc = doc || {}
    const inputs = (doc.items || []).reduce(
      (acc, item) => acc.concat(item && item.inputs ? item.inputs : []),
      []
    )
    const getInput = (name) => {
      const found = inputs.find((input) => input && input.name === name)
      return found === undefined ? undefined : found.value
    }
    log.info(
      `UPLOAD group=${groupId} form=${doc.form && doc.form.id} docId=${doc._id} ` +
      `user=${getInput('tabletUserName') || '?'} ` +
      `userProfileId=${getInput('userProfileId') || '?'} ` +
      `complete=${doc.complete} inputs=${inputs.length}`
    )
  } catch (e) {
    log.error('UPLOAD log failed: ' + (e && e.message))
  }
}
