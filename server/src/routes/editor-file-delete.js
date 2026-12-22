const fs = require('fs-extra')
const { groupClientPath } = require('../util/safe-names.js')

// DELETE /editor/file/save: remove an authoring file from a group's client dir.
// `filePath` and `groupId` arrive URL-decoded in the query string and `app.param` does not guard them,
// so this handler must apply the containment guard itself.
module.exports = async function (req, res) {
  const { filePath } = req.query
  // Finding 99: the group is whatever `permitOnGroupIf` authorized, NOT `?groupId`. Reading the query
  // param here let a bodyless `?groupId=victim` diverge from the group the gate cleared via `body.group`.
  const groupId = req.authorizedGroupId
  if (!filePath || !groupId) {
    return res.sendStatus(500)
  }
  let actualFilePath
  try {
    actualFilePath = groupClientPath(groupId, filePath)
  } catch (e) {
    return res.status(400).send({ status: 'error', error: 'invalid_path' })
  }
  await fs.remove(actualFilePath)
  res.send({ status: 'ok' })
}
