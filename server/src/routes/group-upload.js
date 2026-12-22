const DB = require('../db.js')
const clog = require('tangy-log').clog
const log = require('tangy-log').log
const logUpload = require('./log-upload.js')
const { unadmittedAuthor, keepServerTrustStamp, callerRefusal } = require('./upload-author-gate.js')
const { readUploadPacket } = require('../security/upload-packet.js')
const { tokenMayWrite } = require('../security/upload-token-scope.js')
const { getOrNull, recordRefusalStatus } = require('../util/couch-docs.js')

module.exports = async function groupUpload(req, res) {
  // Body shape, inflate ceiling and the `_`-id refusal live in readUploadPacket (audit run-3 #16/#17).
  const read = readUploadPacket(req.body)
  if (read.error) { return res.status(read.status).send(read.error) }
  const packet = read.packet
  let db = new DB(req.params.groupId)
  try {
    // Only a form response, never a server-owned or roster-owned document (security/upload-token-scope.js).
    const stored = packet.doc._id ? await getOrNull(db, packet.doc._id) : null
    await keepServerTrustStamp(db, packet.doc)
    if (!tokenMayWrite(packet.doc, stored, req.params.groupId)) {
      log.warn(`UPLOAD refused group=${req.params.groupId} docId=${packet.doc._id}: not a document the upload token may write`)
      return res.status(403).send({ error: 'refused_document' })
    }
    const callerRefused = await callerRefusal(req, req.params.groupId, packet.doc, stored)
    if (callerRefused) {
      log.warn(`UPLOAD refused group=${req.params.groupId} docId=${packet.doc._id}: ${callerRefused.error}`)
      return res.status(callerRefused.status).send({ error: callerRefused.error })
    }
    logUpload(req.params.groupId, packet.doc)
    const refused = await unadmittedAuthor(req.params.groupId, packet.doc)
    if (refused) {
      log.warn(`UPLOAD refused group=${req.params.groupId} docId=${packet.doc._id}: author ${refused} was never admitted to this group`)
      return res.status(403).send({ error: 'author_not_admitted' })
    }
    // Force insert even if doc exists.
    if (stored) {
      packet.doc._rev = stored._rev
    } else {
      delete packet.doc._rev
    }
    // A put that fails is thrown to the catch below: answering `ok` made the tablet mark a response
    // uploaded that the server never stored.
    await db.put(packet.doc)
    res.send({ status: 'ok'})
  } catch (e) {
    log.error(e)
    // A refusal is about this document: its 4xx lets the tablet set it aside and send the rest.
    const refused = recordRefusalStatus(e)
    if (refused) { return res.status(refused).send({ error: refused === 403 ? 'forbidden' : (e.name || 'refused'), reason: e.message }) }
    // Answer, or the tablet waits on a request that never ends. The author gate can throw here too.
    res.status(500).send({ error: 'upload_failed' })
  }

}